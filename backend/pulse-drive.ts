import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { JWT } from 'google-auth-library';
import { AgentError, projectRoot, requireValue } from './config.ts';

export const MAX_PULSE_CSV_BYTES = 2 * 1024 * 1024;

export class PulseReadError extends AgentError {}

export interface PulseDriveFile {
  id: string;
  name: string;
  createdTime: string;
  md5Checksum: string;
  size: string;
}

export interface PulseDrive {
  list(): Promise<PulseDriveFile[]>;
  download(file: PulseDriveFile): Promise<Buffer>;
}

interface DriveFolderResponse {
  id?: string;
  mimeType?: string;
  trashed?: boolean;
  driveId?: string;
}

interface DriveListResponse {
  files?: (PulseDriveFile & { mimeType: string })[];
  nextPageToken?: string;
  incompleteSearch?: boolean;
}

async function credentials(root: string): Promise<JWT> {
  const localFile = path.join(root, 'secrets', 'pulse-drive-service-account.json');
  const filename = fs.existsSync(localFile) ? localFile : process.env.GOOGLE_APPLICATION_CREDENTIALS;
  requireValue(filename, 'PULSE_DRIVE_AUTH_NOT_CONFIGURED');
  try {
    const key = JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
    requireValue(key.type === 'service_account' && typeof key.client_email === 'string'
      && typeof key.private_key === 'string', 'PULSE_DRIVE_INVALID_CREDENTIALS');
    const { JWT } = await import('google-auth-library');
    return new JWT({ email: key.client_email, key: key.private_key, scopes: ['https://www.googleapis.com/auth/drive.readonly'] });
  } catch {
    throw new AgentError('PULSE_DRIVE_INVALID_CREDENTIALS');
  }
}

export async function pulseDrive(folderId: string | null | undefined, root = projectRoot): Promise<PulseDrive> {
  requireValue(folderId, 'PULSE_DRIVE_FOLDER_NOT_CONFIGURED');
  const auth = await credentials(root);
  const base = 'https://www.googleapis.com/drive/v3/files';

  async function request(url: URL): Promise<Response> {
    let token: string | null | undefined;
    try {
      ({ token } = await auth.getAccessToken());
    } catch (error) {
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      if (!status || status === 429 || status >= 500) throw new PulseReadError('PULSE_DRIVE_AUTH_UNAVAILABLE');
      throw new AgentError('PULSE_DRIVE_AUTH_REJECTED');
    }
    requireValue(token, 'PULSE_DRIVE_AUTH_REJECTED');

    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000), redirect: 'error',
      });
    } catch {
      throw new PulseReadError('PULSE_DRIVE_UNAVAILABLE');
    }
    if (response.ok) return response;
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    if (response.status === 403) {
      const payload = await response.json().catch(() => null) as { error?: { errors?: { reason?: string }[] } } | null;
      const errors = payload?.error?.errors;
      if (Array.isArray(errors) && errors.some(item =>
        ['rateLimitExceeded', 'userRateLimitExceeded'].includes(item.reason ?? ''))) {
        throw new PulseReadError('PULSE_DRIVE_RATE_LIMIT');
      }
    } else {
      await response.body?.cancel();
    }
    if (retryable) throw new PulseReadError('PULSE_DRIVE_UNAVAILABLE');
    throw new AgentError(`PULSE_DRIVE_HTTP_${response.status}`);
  }

  return {
    async list() {
      const folderUrl = new URL(`${base}/${encodeURIComponent(folderId)}?fields=id,mimeType,trashed,driveId&supportsAllDrives=true`);
      const folderResponse = await request(folderUrl);
      const folder = await folderResponse.json().catch(() => null) as DriveFolderResponse | null;
      requireValue(folder?.id === folderId && !folder.trashed && folder.mimeType === 'application/vnd.google-apps.folder',
        'PULSE_DRIVE_INVALID_FOLDER');
      const files = new Map<string, PulseDriveFile>();
      const seenPages = new Set<string>();
      let pageToken: string | undefined;
      do {
        const url = new URL(base);
        url.search = new URLSearchParams({
          q: `'${folderId}' in parents and trashed = false`, pageSize: '100',
          fields: 'nextPageToken,incompleteSearch,files(id,name,createdTime,mimeType,md5Checksum,size)',
          supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {}),
          ...(folder.driveId ? { corpora: 'drive', driveId: folder.driveId } : {}),
        }).toString();
        const response = await request(url);
        const page = await response.json().catch(() => null) as DriveListResponse | null;
        requireValue(Array.isArray(page?.files) && !page.incompleteSearch, 'PULSE_DRIVE_LIST_INCOMPLETE');
        for (const file of page.files) {
          if (typeof file?.name !== 'string' || !/\.csv$/i.test(file.name)
            || typeof file.mimeType !== 'string' || file.mimeType.startsWith('application/vnd.google-apps.')) continue;
          requireValue(typeof file.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(file.id)
            && typeof file.createdTime === 'string' && Number.isFinite(Date.parse(file.createdTime)), 'PULSE_DRIVE_INVALID_FILE');
          files.set(file.id, file);
        }
        pageToken = page.nextPageToken;
        if (pageToken !== undefined) {
          requireValue(typeof pageToken === 'string' && !seenPages.has(pageToken), 'PULSE_DRIVE_LIST_INCOMPLETE');
          seenPages.add(pageToken);
        }
      } while (pageToken);
      return [...files.values()];
    },
    async download(file) {
      const size = Number(file.size);
      requireValue(typeof file.size === 'string' && /^\d+$/.test(file.size)
        && /^[a-f0-9]{32}$/i.test(file.md5Checksum), 'PULSE_DRIVE_MISSING_CHECKSUM');
      requireValue(Number.isSafeInteger(size) && size <= MAX_PULSE_CSV_BYTES, 'PULSE_CSV_TOO_LARGE');
      const url = new URL(`${base}/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`);
      const response = await request(url);
      requireValue(response.body, 'PULSE_DRIVE_EMPTY_RESPONSE');
      const reader = response.body.getReader();
      const parts: Buffer[] = [];
      let count = 0;
      try {
        for (;;) {
          const result = await reader.read().catch(() => { throw new PulseReadError('PULSE_DRIVE_DOWNLOAD_INTERRUPTED'); });
          if (result.done) break;
          count += result.value.byteLength;
          if (count > MAX_PULSE_CSV_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new AgentError('PULSE_CSV_TOO_LARGE');
          }
          parts.push(Buffer.from(result.value));
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = Buffer.concat(parts, count);
      const hash = createHash('md5').update(bytes).digest('hex');
      requireValue(count === size && hash === file.md5Checksum.toLowerCase(), 'PULSE_DRIVE_FILE_CHANGED');
      return bytes;
    },
  };
}

export async function checkPulseDriveAccess(folderId: string | null | undefined) {
  const drive = await pulseDrive(folderId);
  const files = await drive.list();
  const samples = files.filter(file => file.name === 'pulse-drive-smoke.csv');
  if (samples.length !== 1) {
    return { status: 'folder-readable', csvCount: files.length, sampleCount: samples.length, sample: 'pulse-drive-smoke.csv' };
  }
  const bytes = await drive.download(samples[0]!);
  return { status: 'verified', csvCount: files.length, sample: 'pulse-drive-smoke.csv', downloadedBytes: bytes.length };
}
