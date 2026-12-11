import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { JWT } from 'google-auth-library';
import { AgentError, projectRoot, requireValue } from './config.ts';

export const MAX_PULSE_CSV_BYTES = 2 * 1024 * 1024;
const GOOGLE_SHEETS_MIME = 'application/vnd.google-apps.spreadsheet';
const EXCEL_MIMES = new Set([
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel.sheet.macroenabled.12',
  'application/vnd.ms-excel.sheet.binary.macroenabled.12',
]);
const MAX_EXCEL_CELLS = 300_000;

export class PulseReadError extends AgentError {}

export interface PulseDriveFile {
  id: string;
  name: string;
  createdTime: string;
  format: 'google-sheet' | 'excel';
  md5Checksum?: string;
  size?: string;
  version?: string;
}

export interface PulseDrive {
  list(): Promise<PulseDriveFile[]>;
  download(file: PulseDriveFile): Promise<Buffer>;
  moveToProcessed(fileId: string, processedFolderId: string): Promise<void>;
}

interface DriveFolderResponse {
  id?: string;
  mimeType?: string;
  trashed?: boolean;
  driveId?: string;
}

interface DriveListResponse {
  files?: (Omit<PulseDriveFile, 'format'> & { mimeType: string })[];
  nextPageToken?: string;
  incompleteSearch?: boolean;
}

export async function excelToPulseCsv(bytes: Buffer): Promise<Buffer> {
  const { read, utils } = await import('xlsx');
  try {
    const workbook = read(bytes, { type: 'buffer', sheets: 0, cellFormula: false });
    const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ''];
    requireValue(sheet?.['!ref'], 'PULSE_EXCEL_FIRST_SHEET_EMPTY');
    const { s, e } = utils.decode_range(sheet['!ref']);
    requireValue((e.r - s.r + 1) * (e.c - s.c + 1) <= MAX_EXCEL_CELLS, 'PULSE_EXCEL_SHEET_TOO_LARGE');
    const csv = utils.sheet_to_csv(sheet);
    requireValue(Buffer.byteLength(csv) <= MAX_PULSE_CSV_BYTES, 'PULSE_CSV_TOO_LARGE');
    return Buffer.from(csv, 'utf8');
  } catch (error) {
    if (error instanceof AgentError) throw error;
    throw new AgentError('PULSE_EXCEL_INVALID_WORKBOOK');
  }
}

async function readDownload(response: Response): Promise<Buffer> {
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
        throw new AgentError('PULSE_DRIVE_DOWNLOAD_TOO_LARGE');
      }
      parts.push(Buffer.from(result.value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(parts, count);
}

export async function driveServiceAccountJwt(root: string, writable: boolean): Promise<JWT> {
  const localFile = path.join(root, 'secrets', 'pulse-drive-service-account.json');
  const filename = fs.existsSync(localFile) ? localFile : process.env.GOOGLE_APPLICATION_CREDENTIALS;
  requireValue(filename, 'PULSE_DRIVE_AUTH_NOT_CONFIGURED');
  try {
    const key = JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
    requireValue(key.type === 'service_account' && typeof key.client_email === 'string'
      && typeof key.private_key === 'string', 'PULSE_DRIVE_INVALID_CREDENTIALS');
    const { JWT } = await import('google-auth-library');
    return new JWT({ email: key.client_email, key: key.private_key,
      scopes: [writable ? 'https://www.googleapis.com/auth/drive' : 'https://www.googleapis.com/auth/drive.readonly'] });
  } catch {
    throw new AgentError('PULSE_DRIVE_INVALID_CREDENTIALS');
  }
}

export async function pulseDrive(folderId: string | null | undefined, root = projectRoot, processedFolderId?: string): Promise<PulseDrive> {
  requireValue(folderId, 'PULSE_DRIVE_FOLDER_NOT_CONFIGURED');
  requireValue(!processedFolderId || processedFolderId !== folderId, 'INVALID_PROCESSED_FOLDER_ID');
  const auth = await driveServiceAccountJwt(root, Boolean(processedFolderId));
  const base = 'https://www.googleapis.com/drive/v3/files';

  async function request(url: URL, method = 'GET'): Promise<Response> {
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
        method,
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
    async moveToProcessed(fileId, destination) {
      requireValue(destination === processedFolderId && destination !== folderId, 'PULSE_PROCESSED_FOLDER_NOT_CONFIGURED');
      const folderResponse = await request(new URL(`${base}/${encodeURIComponent(destination)}?fields=id,mimeType,trashed&supportsAllDrives=true`));
      const folder = await folderResponse.json().catch(() => null) as DriveFolderResponse | null;
      requireValue(folder?.id === destination && !folder.trashed && folder.mimeType === 'application/vnd.google-apps.folder',
        'PULSE_DRIVE_INVALID_PROCESSED_FOLDER');
      const fileUrl = `${base}/${encodeURIComponent(fileId)}`;
      const metadata = await request(new URL(`${fileUrl}?fields=parents,trashed&supportsAllDrives=true`));
      const current = await metadata.json().catch(() => null) as { parents?: string[]; trashed?: boolean } | null;
      requireValue(current && !current.trashed && Array.isArray(current.parents), 'PULSE_DRIVE_INVALID_FILE');
      // A timed-out PATCH may already have moved the file. Check parents before retrying.
      if (current.parents.includes(destination) && !current.parents.includes(folderId)) return;
      requireValue(current.parents.includes(folderId), 'PULSE_DRIVE_SOURCE_PARENT_CHANGED');
      const url = new URL(fileUrl);
      url.search = new URLSearchParams({ addParents: destination, removeParents: folderId,
        fields: 'id,parents', supportsAllDrives: 'true' }).toString();
      const response = await request(url, 'PATCH');
      const moved = await response.json().catch(() => null) as { id?: string; parents?: string[] } | null;
      requireValue(moved?.id === fileId && Array.isArray(moved.parents)
        && moved.parents.includes(destination) && !moved.parents.includes(folderId), 'PULSE_DRIVE_MOVE_UNCONFIRMED');
    },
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
          fields: 'nextPageToken,incompleteSearch,files(id,name,createdTime,mimeType,md5Checksum,size,version)',
          supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', ...(pageToken ? { pageToken } : {}),
          ...(folder.driveId ? { corpora: 'drive', driveId: folder.driveId } : {}),
        }).toString();
        const response = await request(url);
        const page = await response.json().catch(() => null) as DriveListResponse | null;
        requireValue(Array.isArray(page?.files) && !page.incompleteSearch, 'PULSE_DRIVE_LIST_INCOMPLETE');
        for (const file of page.files) {
          if (typeof file?.name !== 'string' || typeof file.mimeType !== 'string') continue;
          const isExcel = EXCEL_MIMES.has(file.mimeType.toLowerCase())
            || (!file.mimeType.startsWith('application/vnd.google-apps.') && /\.(xlsx|xls|xlsm|xlsb)$/i.test(file.name));
          const format = file.mimeType === GOOGLE_SHEETS_MIME ? 'google-sheet' : isExcel ? 'excel' : null;
          if (!format) continue;
          requireValue(typeof file.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(file.id)
            && typeof file.createdTime === 'string' && Number.isFinite(Date.parse(file.createdTime)), 'PULSE_DRIVE_INVALID_FILE');
          files.set(file.id, { ...file, format });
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
      const fileUrl = `${base}/${encodeURIComponent(file.id)}`;
      if (file.format === 'google-sheet') {
        requireValue(file.version, 'PULSE_DRIVE_MISSING_VERSION');
        const bytes = await readDownload(await request(new URL(`${fileUrl}/export?mimeType=text%2Fcsv`)));
        const metadata = await request(new URL(`${fileUrl}?fields=version&supportsAllDrives=true`));
        const current = await metadata.json().catch(() => null) as { version?: string } | null;
        requireValue(current?.version === file.version, 'PULSE_DRIVE_FILE_CHANGED');
        return bytes;
      }
      const size = Number(file.size);
      requireValue(typeof file.size === 'string' && /^\d+$/.test(file.size)
        && typeof file.md5Checksum === 'string' && /^[a-f0-9]{32}$/i.test(file.md5Checksum), 'PULSE_DRIVE_MISSING_CHECKSUM');
      requireValue(Number.isSafeInteger(size) && size <= MAX_PULSE_CSV_BYTES, 'PULSE_DRIVE_DOWNLOAD_TOO_LARGE');
      const bytes = await readDownload(await request(new URL(`${fileUrl}?alt=media&supportsAllDrives=true`)));
      const hash = createHash('md5').update(bytes).digest('hex');
      requireValue(bytes.length === size && hash === file.md5Checksum.toLowerCase(), 'PULSE_DRIVE_FILE_CHANGED');
      return excelToPulseCsv(bytes);
    },
  };
}

export async function checkPulseDriveAccess(folderId: string | null | undefined) {
  const drive = await pulseDrive(folderId);
  const files = await drive.list();
  const [sample] = files.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  if (!sample) return { status: 'folder-readable', spreadsheetCount: 0 };
  const bytes = await drive.download(sample);
  return { status: 'verified', spreadsheetCount: files.length, sample: sample.name, csvBytes: bytes.length };
}
