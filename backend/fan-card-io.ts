import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { atomicWriteFile } from './checkpoint.ts';
import type { Target } from './checkpoint.ts';
import { AgentError, isWithin, requireValue, resolvePhysical } from './config.ts';
import type { AgentConfig } from './config.ts';
import { databaseTargetIdentity, resolveDatabaseUrl } from './database-target.ts';
import { fields, hash, parseWire, VERSION } from './fan-card-contract.ts';
import type { UploadItem } from './fan-card-contract.ts';

const exec = promisify(execFile);
const loopback = ['127.0.0.1', 'localhost', '[::1]'];
const maxResponse = 16 * 1024 * 1024;
const headers = { 'content-type': 'image/webp', 'x-upsert': 'false', 'cache-control': 'no-store' };

export function resolveFanCard(config: AgentConfig, target: Target) {
  const selected = config.fanCard?.[target];
  requireValue(selected, 'FAN_CARD_TARGET_NOT_CONFIGURED');
  const workspace = fs.realpathSync(selected.workspace);
  const checkout = fs.realpathSync(selected.mhCheckout);
  const supabase = new URL(selected.supabaseOrigin);
  const review = new URL(selected.reviewOrigin);
  const dbUrl = resolveDatabaseUrl(config, target);
  requireValue(dbUrl, 'FAN_CARD_DATABASE_TARGET_REQUIRED');
  const db = new URL(dbUrl);
  if (target === 'production') {
    const ref = /^db\.([a-z0-9]+)\.supabase\.co$/.exec(db.hostname)?.[1]
      ?? /^postgres\.([a-z0-9]+)$/.exec(db.username)?.[1];
    requireValue(ref && supabase.origin === `https://${ref}.supabase.co` && review.protocol === 'https:'
      && !loopback.includes(review.hostname), 'FAN_CARD_WRONG_TARGET');
  } else {
    // MH's local Supabase stacks pair the API port with the next port for PostgreSQL.
    const other = resolveDatabaseUrl(config, target === 'local-test' ? 'local' : 'local-test');
    requireValue(loopback.includes(supabase.hostname) && loopback.includes(review.hostname)
      && Number(supabase.port) + 1 === Number(db.port) && db.port !== (other && new URL(other).port), 'FAN_CARD_WRONG_TARGET');
  }
  const destination = path.join(checkout, 'public', 'fan-card-assets');
  requireValue(resolvePhysical(destination) === destination && fs.statSync(path.dirname(destination)).isDirectory()
    && !isWithin(workspace, destination) && !isWithin(destination, workspace), 'FAN_CARD_UNSAFE_DESTINATION');
  if (target === 'local-test') {
    const others = [config.importer.checkout, config.fanCard?.local?.mhCheckout, config.fanCard?.production?.mhCheckout,
      config.fanCard?.local?.workspace, config.fanCard?.production?.workspace].filter((value): value is string => Boolean(value));
    requireValue(others.every(value => [workspace, checkout].every(dir => {
      const other = resolvePhysical(value);
      return !isWithin(dir, other) && !isWithin(other, dir);
    })), 'FAN_CARD_TEST_PATH_OVERLAP');
  }
  const yci = fs.realpathSync(config.sync.checkout);
  requireValue(fs.statSync(path.join(yci, 'scripts/fan_card_review_bridge.py'), { throwIfNoEntry: false })?.isFile()
    && fs.statSync(config.sync.executable, { throwIfNoEntry: false })?.isFile(), 'FAN_CARD_YCI_NOT_INSTALLED');
  return { workspace, destination, origin: supabase.origin, reviewUrl: review.origin + '/admin/review-cutout',
    yci, executable: config.sync.executable, args: config.sync.args, dbIdentity: hash(databaseTargetIdentity(dbUrl)) };
}
export type Locations = ReturnType<typeof resolveFanCard>;

export async function runBridge(locations: Locations, operation: string, args: string[], logPrefix: string) {
  const env = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LOCALAPPDATA']
    .filter(name => process.env[name]).map(name => [name, process.env[name]]));
  let stdout = '', stderr = '', failed = false;
  try {
    ({ stdout, stderr } = await exec(locations.executable, [...locations.args, '-m', 'scripts.fan_card_review_bridge',
      operation, '--workspace', locations.workspace, ...args], { cwd: locations.yci, windowsHide: true, shell: false,
      timeout: 600_000, maxBuffer: maxResponse, encoding: 'utf8', env: { ...env, PYTHONIOENCODING: 'utf-8' } }));
  } catch (error) {
    const result = error as { stdout?: string; stderr?: string };
    stdout = result.stdout ?? '';
    stderr = result.stderr ?? '';
    failed = true;
  }
  atomicWriteFile(logPrefix + '.stdout.json', stdout);
  atomicWriteFile(logPrefix + '.stderr.log', stderr);
  requireValue(!failed, 'FAN_CARD_YCI_FAILED');
  const data = parseWire(stdout);
  requireValue(data?.contract_version === VERSION && data.operation === operation
    && data.status === (args.includes('--dry-run') ? 'dry_run' : 'completed')
    && !data.errors?.length && !data.conflicts?.length, 'FAN_CARD_YCI_RECEIPT');
  return data;
}

export function containedFile(root: string, relative: string) {
  requireValue(typeof relative === 'string' && relative.split('/').every(segment =>
    segment && segment !== '.' && segment !== '..' && !/[\u0000-\u001f:\\]/.test(segment)), 'FAN_CARD_UNSAFE_PATH');
  const file = path.join(root, ...relative.split('/'));
  requireValue(isWithin(root, file) && resolvePhysical(file) === file && fs.statSync(file).isFile(), 'FAN_CARD_UNSAFE_PATH');
  return file;
}

export function verifiedBytes(root: string, relative: string, item: UploadItem) {
  const file = containedFile(root, relative);
  const fd = fs.openSync(file, 'r');
  try {
    requireValue(fs.fstatSync(fd).size === item.byte_size, 'FAN_CARD_BYTES_CHANGED');
    const bytes = Buffer.alloc(item.byte_size + 1);
    const size = fs.readSync(fd, bytes);
    const exact = bytes.subarray(0, size);
    requireValue(size === item.byte_size && exact.toString('ascii', 0, 4) === 'RIFF'
      && exact.toString('ascii', 8, 12) === 'WEBP' && hash(exact) === item.content_sha256, 'FAN_CARD_BYTES_CHANGED');
    return exact;
  } finally { fs.closeSync(fd); }
}

class WorkerError extends AgentError {
  readonly retryable: boolean;
  constructor(code: string, retryable = false) {
    super(code);
    this.retryable = retryable;
  }
}

const BUCKET = 'fan-card-cutout-review';

function readEnvVar(filePath: string, key: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const match = fs.readFileSync(filePath, 'utf8').match(new RegExp(`^${key}=(.+)$`, 'm'));
  return match ? match[1]!.trim().replace(/^['"]|['"]$/g, '') : undefined;
}

function resolveSupabaseSecretKey(config: AgentConfig, target: Target): string {
  const suffix = target.toUpperCase().replace('-', '_');
  let key = process.env[`CUTOUT_REVIEW_SECRET_KEY_${suffix}`]?.trim()
    || process.env.SUPABASE_SECRET_KEY?.trim();
  if (!key && target !== 'local-test') {
    const envFile = target === 'production' ? '.env.production.local' : '.env.local';
    key = readEnvVar(path.join(config.importer.checkout, envFile), 'SUPABASE_SECRET_KEY');
  }
  requireValue(key, 'FAN_CARD_SECRET_KEY_REQUIRED');
  if (!/^sb_secret_[\w-]+$/.test(key)) {
    let role: unknown;
    try { role = JSON.parse(Buffer.from(key.split('.')[1]!, 'base64url').toString()).role; } catch { /* invalid token */ }
    requireValue(role === 'service_role', 'FAN_CARD_SECRET_KEY_REQUIRED');
  }
  return key;
}

function webpDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 25 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = bytes.toString('ascii', 12, 16);
  const size = bytes.readUInt32LE(16);
  if (size > bytes.length - 20) return null;
  if (chunk === 'VP8X' && size === 10) {
    const u24 = (offset: number) => bytes.readUInt16LE(offset) + bytes[offset + 2]! * 65536;
    return { width: 1 + u24(24), height: 1 + u24(27) };
  }
  if (chunk === 'VP8L' && size >= 5 && bytes[20] === 0x2f) {
    const packed = bytes.readUInt32LE(21);
    return { width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff) };
  }
  if (chunk === 'VP8 ' && size >= 10 && !(bytes[20]! & 1)
    && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

function isStorageMissing(status: number, bodyText: string): boolean {
  if (status === 404) return true;
  if (status === 400) {
    try {
      const parsed = JSON.parse(bodyText);
      return Number(parsed?.statusCode) === 404 || parsed?.error === 'not_found';
    } catch { return false; }
  }
  return false;
}

export class CutoutWorker {
  private readonly secretKey: string;
  private readonly workerId: string;
  readonly origin: string;
  constructor(origin: string, config: AgentConfig, target: Target) {
    this.origin = origin;
    this.secretKey = resolveSupabaseSecretKey(config, target);
    const workerId = process.env.CUTOUT_REVIEW_WORKER_ID?.trim() || 'ag-fan-card-worker';
    requireValue(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(workerId), 'FAN_CARD_WORKER_ID_INVALID');
    this.workerId = workerId;
  }
  private authHeaders() {
    return { apikey: this.secretKey, Authorization: `Bearer ${this.secretKey}` };
  }
  async checkRoute() {
    let response: Response;
    try {
      response = await fetch(`${this.origin}/rest/v1/rpc/review_cutout_worker`,
        { method: 'OPTIONS', redirect: 'error', headers: this.authHeaders(), signal: AbortSignal.timeout(10_000) });
    } catch { throw new WorkerError('FAN_CARD_CONNECTIVITY'); }
    await response.body?.cancel();
    requireValue(response.ok, 'FAN_CARD_WORKER_ROUTE_UNAVAILABLE');
  }
  private async rpc(operation: string, body: Record<string, unknown>): Promise<any> {
    let response: Response;
    let raw: string;
    try {
      response = await fetch(`${this.origin}/rest/v1/rpc/review_cutout_worker`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
        headers: { ...this.authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_worker_id: this.workerId, p_action: operation, p_body: body }),
      });
      raw = await response.text();
    } catch { throw new WorkerError('FAN_CARD_CONNECTIVITY', true); }
    requireValue(Buffer.byteLength(raw) <= maxResponse, 'FAN_CARD_RESPONSE_TOO_LARGE');
    let payload: any;
    try { payload = parseWire(raw); } catch (error) {
      if (response.status >= 500) throw new WorkerError('FAN_CARD_UNAVAILABLE', true);
      throw error;
    }
    if (!response.ok) {
      const code = typeof payload?.code === 'string' ? payload.code : '';
      if (code === '42501') throw new WorkerError('FAN_CARD_FORBIDDEN');
      if (code === '23505') throw new WorkerError('FAN_CARD_DUPLICATE_ACTIVE_ITEM');
      if (code === 'PT409') throw new WorkerError('FAN_CARD_CONFLICT');
      if (code === '22023' || code === '22P02') throw new WorkerError('FAN_CARD_INVALID_REQUEST');
      throw new WorkerError(response.status >= 500 || response.status === 429 ? 'FAN_CARD_UNAVAILABLE' : 'FAN_CARD_HTTP_ERROR',
        response.status >= 500 || response.status === 429);
    }
    return payload;
  }
  private async objectInfo(objectKey: string): Promise<boolean> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.origin}/storage/v1/object/info/${BUCKET}/${objectKey}`, {
        method: 'GET', redirect: 'error', headers: this.authHeaders(), signal: AbortSignal.timeout(30_000),
      });
      text = await response.text();
    } catch { throw new WorkerError('FAN_CARD_CONNECTIVITY', true); }
    if (isStorageMissing(response.status, text)) return false;
    if (response.ok) return true;
    throw new WorkerError('FAN_CARD_UNAVAILABLE', response.status >= 500 || response.status === 429);
  }
  private async deleteExactObject(objectKey: string): Promise<void> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.origin}/storage/v1/object/${BUCKET}`, {
        method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { ...this.authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: [objectKey] }),
      });
      text = await response.text();
    } catch { throw new WorkerError('FAN_CARD_DELETE_RETRY', true); }
    if (!response.ok && !isStorageMissing(response.status, text)) {
      throw new WorkerError('FAN_CARD_DELETE_RETRY', true);
    }
    if (await this.objectInfo(objectKey)) {
      throw new WorkerError('FAN_CARD_DELETE_RETRY', true);
    }
  }
  async call(action: string, body: Record<string, unknown>) {
    let data: any;
    if (action === 'create') {
      data = await this.rpc('create', { batch_id: body.batch_id, manifest: body });
    } else if (action === 'register-inspection') {
      data = await this.rpc('register_inspection', body);
    } else if (action === 'record-import') {
      data = await this.rpc('record_import', body);
    } else if (action === 'record-publish') {
      data = await this.rpc('record_publish', body);
    } else if (action === 'repair-upload') {
      const repair = await this.rpc('repair_claim', body);
      if (repair.status !== 'delete') {
        data = repair;
      } else {
        await this.deleteExactObject(repair.object_key);
        data = await this.rpc('repair_finish', body);
      }
    } else if (action === 'cleanup') {
      let progress = await this.rpc('cleanup_plan', body);
      const planned = progress.items as Array<{ asset_id: string; content_sha256: string; object_key: string }>;
      let removed = 0;
      for (const item of planned) {
        await this.deleteExactObject(item.object_key);
        progress = await this.rpc('cleanup_mark', { ...body, asset_id: item.asset_id, content_sha256: item.content_sha256 });
        removed++;
      }
      data = { state: progress.state, retry_at: progress.retry_at ?? null, removed };
    } else if (['status', 'activate', 'seal', 'journal'].includes(action)) {
      data = await this.rpc(action, body);
    } else {
      throw new WorkerError('FAN_CARD_NOT_FOUND');
    }
    requireValue(data && typeof data === 'object', 'FAN_CARD_WORKER_PROTOCOL');
    const raw = JSON.stringify({ contract_version: VERSION, data });
    return { data, raw };
  }
  async upload(batch: { batch_id: string; manifest_sha256: string }, item: UploadItem, bytes: () => Buffer) {
    const identity = { ...batch, asset_id: item.asset_id, content_sha256: item.content_sha256 };
    const key = `${batch.batch_id}/${item.asset_id}/${item.content_sha256}.webp`;
    for (let attempt = 0; ; attempt++) {
      try {
        const described = await this.rpc('describe_upload', identity);
        requireValue(described.object_key === key, 'FAN_CARD_UPLOAD_OBJECT');
        if (described.verified) return { ...identity, object_key: key, status: 'verified' };
        const exists = await this.objectInfo(key);
        let outcome: number | undefined;
        if (!exists) {
          const grant = await this.rpc('grant_upload', identity);
          requireValue(grant.object_key === key, 'FAN_CARD_UPLOAD_OBJECT');
          if (grant.verified) return { ...identity, object_key: key, status: 'verified' };
          const content = bytes();
          try {
            const put = await fetch(`${this.origin}/storage/v1/object/${BUCKET}/${key}`, {
              method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120_000),
              headers: { ...this.authHeaders(), ...headers }, body: content,
            });
            outcome = put.status;
            await put.body?.cancel();
          } catch { /* Verify the exact key after an ambiguous upload. */ }
        }
        let downloaded: Response;
        try {
          downloaded = await fetch(`${this.origin}/storage/v1/object/${BUCKET}/${key}`, {
            method: 'GET', redirect: 'error', headers: this.authHeaders(), signal: AbortSignal.timeout(30_000),
          });
        } catch { throw new WorkerError('FAN_CARD_CONNECTIVITY', true); }
        if (downloaded.status === 404) {
          await downloaded.body?.cancel();
          const retryable = outcome === undefined || outcome < 300 || outcome === 409 || outcome === 429 || outcome >= 500;
          throw new WorkerError('FAN_CARD_UPLOAD_MISSING', retryable);
        }
        if (!downloaded.ok) {
          await downloaded.body?.cancel();
          throw new WorkerError('FAN_CARD_UNAVAILABLE', downloaded.status >= 500 || downloaded.status === 429);
        }
        const stored = Buffer.from(await downloaded.arrayBuffer());
        const contentType = downloaded.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
        if (contentType !== 'image/webp' || stored.length !== item.byte_size
          || stored.toString('ascii', 0, 4) !== 'RIFF' || stored.toString('ascii', 8, 12) !== 'WEBP'
          || hash(stored) !== item.content_sha256) {
          throw new WorkerError('FAN_CARD_OBJECT_MISMATCH');
        }
        const dimensions = webpDimensions(stored);
        await this.rpc('mark_verified', {
          ...identity, repair_id: described.repair_id ?? null,
          image_width: dimensions?.width ?? null, image_height: dimensions?.height ?? null,
        });
        return { ...identity, object_key: key, status: 'verified' };
      } catch (error) {
        if (!(error instanceof WorkerError) || !error.retryable || attempt >= 2) throw error;
        await pause(500 * 2 ** attempt);
      }
    }
  }
}
