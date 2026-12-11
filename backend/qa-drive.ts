import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AgentError, isWithin, projectRoot, requireValue, resolvePhysical } from './config.ts';
import { driveServiceAccountJwt, PulseReadError } from './pulse-drive.ts';
import type { StagedFileProvenance } from './qa-types.ts';

const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface QaDriveItem {
  id: string;
  name: string;
  mimeType: string;
  createdTime?: string;
  modifiedTime?: string;
  size?: string;
  md5Checksum?: string;
}

export interface QaDriveClient {
  getFolder(folderId: string): Promise<{ id: string; name: string; driveId?: string }>;
  listChildren(folderId: string, driveId?: string): Promise<QaDriveItem[]>;
  downloadFile(file: QaDriveItem, maxBytes: number): Promise<Buffer>;
}

export interface DiscoveredMuseRun {
  folder: QaDriveItem;
  children: QaDriveItem[];
  completionSignal: string;
  completedAtMs: number;
}

async function readBoundedStream(response: Response, maxBytes: number): Promise<Buffer> {
  requireValue(response.body, 'QA_DRIVE_EMPTY_RESPONSE');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read().catch(() => { throw new PulseReadError('QA_DRIVE_DOWNLOAD_INTERRUPTED'); });
      if (next.done) break;
      total += next.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AgentError('QA_DRIVE_FILE_TOO_LARGE');
      }
      chunks.push(Buffer.from(next.value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function createQaDriveClient(root = projectRoot): Promise<QaDriveClient> {
  // Read-only scope only; reuses existing Pulse service-account credentials.
  const auth = await driveServiceAccountJwt(root, false);
  const base = 'https://www.googleapis.com/drive/v3/files';

  async function request(url: URL): Promise<Response> {
    let token: string | null | undefined;
    try {
      ({ token } = await auth.getAccessToken());
    } catch (error) {
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      if (!status || status === 429 || status >= 500) throw new PulseReadError('QA_DRIVE_AUTH_UNAVAILABLE');
      throw new AgentError('QA_DRIVE_AUTH_REJECTED');
    }
    requireValue(token, 'QA_DRIVE_AUTH_REJECTED');
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(25_000),
        redirect: 'error',
      });
    } catch {
      throw new PulseReadError('QA_DRIVE_UNAVAILABLE');
    }
    if (response.ok) return response;
    const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
    await response.body?.cancel().catch(() => undefined);
    if (retryable) throw new PulseReadError('QA_DRIVE_UNAVAILABLE');
    throw new AgentError(`QA_DRIVE_HTTP_${response.status}`);
  }

  return {
    async getFolder(folderId: string) {
      requireValue(DRIVE_ID_PATTERN.test(folderId), 'INVALID_QA_DRIVE_FOLDER_ID');
      const url = new URL(`${base}/${encodeURIComponent(folderId)}?fields=id,name,mimeType,trashed,driveId&supportsAllDrives=true`);
      const res = await request(url);
      const data = await res.json().catch(() => null) as {
        id?: string; name?: string; mimeType?: string; trashed?: boolean; driveId?: string;
      } | null;
      requireValue(
        data?.id === folderId && !data.trashed && data.mimeType === DRIVE_FOLDER_MIME && typeof data.name === 'string',
        'QA_DRIVE_INVALID_FOLDER',
      );
      return { id: data.id, name: data.name, ...(data.driveId ? { driveId: data.driveId } : {}) };
    },

    async listChildren(folderId: string, driveId?: string): Promise<QaDriveItem[]> {
      requireValue(DRIVE_ID_PATTERN.test(folderId), 'INVALID_QA_DRIVE_FOLDER_ID');
      const items = new Map<string, QaDriveItem>();
      const seenPages = new Set<string>();
      let pageToken: string | undefined;
      do {
        const url = new URL(base);
        url.search = new URLSearchParams({
          q: `'${folderId}' in parents and trashed = false`,
          pageSize: '100',
          fields: 'nextPageToken,incompleteSearch,files(id,name,mimeType,createdTime,modifiedTime,size,md5Checksum)',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
          ...(pageToken ? { pageToken } : {}),
          ...(driveId ? { corpora: 'drive', driveId } : {}),
        }).toString();
        const res = await request(url);
        const page = await res.json().catch(() => null) as {
          files?: QaDriveItem[]; nextPageToken?: string; incompleteSearch?: boolean;
        } | null;
        requireValue(Array.isArray(page?.files) && !page.incompleteSearch, 'QA_DRIVE_LIST_INCOMPLETE');
        for (const item of page.files) {
          if (!item || typeof item.id !== 'string' || !DRIVE_ID_PATTERN.test(item.id)
            || typeof item.name !== 'string' || typeof item.mimeType !== 'string') {
            continue;
          }
          items.set(item.id, item);
        }
        pageToken = page.nextPageToken;
        if (pageToken !== undefined) {
          requireValue(typeof pageToken === 'string' && !seenPages.has(pageToken), 'QA_DRIVE_LIST_INCOMPLETE');
          seenPages.add(pageToken);
        }
      } while (pageToken);
      return [...items.values()];
    },

    async downloadFile(file: QaDriveItem, maxBytes: number): Promise<Buffer> {
      requireValue(DRIVE_ID_PATTERN.test(file.id), 'QA_DRIVE_INVALID_FILE');
      if (file.size !== undefined) {
        const declared = Number(file.size);
        requireValue(Number.isSafeInteger(declared) && declared >= 0 && declared <= maxBytes, 'QA_DRIVE_FILE_TOO_LARGE');
      }
      const url = new URL(`${base}/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`);
      const bytes = await readBoundedStream(await request(url), maxBytes);
      if (file.md5Checksum && /^[a-f0-9]{32}$/i.test(file.md5Checksum)) {
        const digest = createHash('md5').update(bytes).digest('hex');
        requireValue(digest === file.md5Checksum.toLowerCase(), 'QA_DRIVE_CHECKSUM_MISMATCH');
      }
      return bytes;
    },
  };
}

export function sanitizeStagedFileName(rawName: string): string {
  const cleaned = rawName
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  requireValue(cleaned.length > 0 && cleaned !== '.' && cleaned !== '..', 'QA_UNSAFE_FILE_NAME');
  return cleaned.slice(0, 180);
}

export function writeStagedFile(
  baseDir: string,
  relativePath: string,
  bytes: Buffer,
  file: QaDriveItem,
): StagedFileProvenance {
  const physicalBase = resolvePhysical(baseDir);
  const segments = relativePath.split('/').filter(Boolean).map(sanitizeStagedFileName);
  requireValue(segments.length > 0, 'QA_UNSAFE_STAGED_PATH');
  const targetPath = resolvePhysical(path.join(physicalBase, ...segments));
  requireValue(isWithin(physicalBase, targetPath) && targetPath !== physicalBase, 'QA_PATH_TRAVERSAL');
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, bytes, { mode: 0o600 });
  return {
    driveFileId: file.id,
    name: file.name,
    relativePath: segments.join('/'),
    mimeType: file.mimeType,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    sizeBytes: bytes.length,
    ...(file.modifiedTime ? { modifiedTime: file.modifiedTime } : {}),
  };
}

export async function selectLatestCompletedMuseRun(
  drive: QaDriveClient,
  parentFolderId: string,
  completionMarkerFile: string | null,
  maxReportBytes: number,
): Promise<{ selected: DiscoveredMuseRun; skippedIncomplete: { folderId: string; name: string; reason: string }[] }> {
  const parent = await drive.getFolder(parentFolderId);
  const topChildren = await drive.listChildren(parent.id, parent.driveId);
  const candidateFolders = topChildren.filter(item => item.mimeType === DRIVE_FOLDER_MIME);
  const completed: DiscoveredMuseRun[] = [];
  const skippedIncomplete: { folderId: string; name: string; reason: string }[] = [];

  for (const folder of candidateFolders) {
    const children = await drive.listChildren(folder.id, parent.driveId);
    const marker = completionMarkerFile
      ? children.find(child => child.name.toLowerCase() === completionMarkerFile.toLowerCase())
      : children.find(child => /\.(json|csv|md)$/i.test(child.name) && child.mimeType !== DRIVE_FOLDER_MIME);

    if (!marker) {
      skippedIncomplete.push({
        folderId: folder.id,
        name: folder.name,
        reason: completionMarkerFile
          ? `Missing completion marker file '${completionMarkerFile}'.`
          : 'No supported report file (.json or .csv) found.',
      });
      continue;
    }

    let completedAtMs = Date.parse(marker.modifiedTime ?? marker.createdTime ?? folder.modifiedTime ?? '') || 0;
    let signal = `marker:${marker.name}`;

    if (marker.name.toLowerCase().endsWith('.json')) {
      const bytes = await drive.downloadFile(marker, maxReportBytes);
      let parsed: Record<string, unknown> | null = null;
      try {
        const raw = JSON.parse(bytes.toString('utf8'));
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsed = raw as Record<string, unknown>;
      } catch {
        skippedIncomplete.push({ folderId: folder.id, name: folder.name, reason: `Malformed JSON in '${marker.name}'.` });
        continue;
      }
      const status = typeof parsed?.status === 'string' ? parsed.status.toLowerCase() : null;
      if (status && ['in_progress', 'running', 'pending', 'incomplete', 'aborted'].includes(status)) {
        skippedIncomplete.push({ folderId: folder.id, name: folder.name, reason: `Report status is '${status}'.` });
        continue;
      }
      const completedAt = typeof parsed?.completed_at === 'string'
        ? parsed.completed_at
        : typeof parsed?.finished_at === 'string'
          ? parsed.finished_at
          : null;
      if (completedAt && Number.isFinite(Date.parse(completedAt))) {
        completedAtMs = Date.parse(completedAt);
        signal = `metadata:${marker.name}:completed_at=${completedAt}`;
      }
    }

    completed.push({ folder, children, completionSignal: signal, completedAtMs });
  }

  requireValue(completed.length > 0, 'QA_NO_COMPLETED_RUN_FOUND');
  completed.sort((a, b) => b.completedAtMs - a.completedAtMs || b.folder.name.localeCompare(a.folder.name, 'en'));
  if (completed.length > 1 && completed[0]!.completedAtMs === completed[1]!.completedAtMs
    && completed[0]!.folder.name === completed[1]!.folder.name) {
    throw new AgentError('QA_DRIVE_AMBIGUOUS_LATEST_RUN');
  }
  return { selected: completed[0]!, skippedIncomplete };
}
