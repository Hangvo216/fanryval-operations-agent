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

const codes = new Set(['FORBIDDEN', 'CONFLICT', 'DUPLICATE_ACTIVE_ITEM', 'UPLOAD_CONFLICT', 'UPLOAD_MISSING',
  'OBJECT_MISMATCH', 'INVALID_REQUEST', 'DELETE_RETRY', 'UNAVAILABLE', 'NOT_FOUND', 'BODY_TOO_LARGE']);

export class CutoutWorker {
  private readonly token: string;
  private readonly apiKey: string | undefined;
  readonly origin: string;
  constructor(origin: string, target: Target) {
    this.origin = origin;
    const suffix = target.toUpperCase().replace('-', '_');
    const token = process.env[`CUTOUT_REVIEW_WORKER_TOKEN_${suffix}`];
    this.apiKey = process.env[`CUTOUT_REVIEW_PUBLISHABLE_KEY_${suffix}`];
    requireValue(token && /^fcr_[\w-]{43,128}$/.test(token), 'FAN_CARD_WORKER_TOKEN_REQUIRED');
    this.token = token;
    if (this.apiKey && !/^sb_publishable_[\w-]+$/.test(this.apiKey)) {
      let role: unknown;
      try { role = JSON.parse(Buffer.from(this.apiKey.split('.')[1]!, 'base64url').toString()).role; } catch { /* invalid token */ }
      requireValue(role === 'anon', 'FAN_CARD_PUBLIC_KEY_REQUIRED');
    }
  }
  async checkRoute() {
    let response: Response;
    try {
      response = await fetch(`${this.origin}/functions/v1/review-cutout/v1/status`,
        { method: 'OPTIONS', redirect: 'error', signal: AbortSignal.timeout(10_000) });
    } catch { throw new WorkerError('FAN_CARD_CONNECTIVITY'); }
    await response.body?.cancel();
    requireValue(response.ok && response.headers.get('access-control-allow-headers')?.toLowerCase()
      .includes('x-cutout-review-contract'), 'FAN_CARD_WORKER_ROUTE_UNAVAILABLE');
  }
  async call(action: string, body: object) {
    let response: Response;
    let raw: string;
    try {
      response = await fetch(`${this.origin}/functions/v1/review-cutout/v1/${action}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000), body: JSON.stringify(body),
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json',
          'X-Cutout-Review-Contract': VERSION, ...(this.apiKey ? { apikey: this.apiKey } : {}) },
      });
      raw = await response.text();
    } catch { throw new WorkerError('FAN_CARD_CONNECTIVITY', true); }
    requireValue(Buffer.byteLength(raw) <= maxResponse, 'FAN_CARD_RESPONSE_TOO_LARGE');
    let payload: any;
    try { payload = parseWire(raw); } catch (error) {
      if (response.status >= 500) throw new WorkerError('FAN_CARD_UNAVAILABLE', true);
      throw error;
    }
    if (!response.ok) throw new WorkerError(codes.has(payload?.code) ? `FAN_CARD_${payload.code}` : 'FAN_CARD_HTTP_ERROR',
      response.status >= 500 || response.status === 429 || payload?.code === 'UPLOAD_CONFLICT');
    const envelope = fields(payload, 'contract_version data');
    requireValue(envelope.contract_version === VERSION && envelope.data && typeof envelope.data === 'object', 'FAN_CARD_WORKER_PROTOCOL');
    return { data: envelope.data as any, raw };
  }
  async upload(batch: { batch_id: string; manifest_sha256: string }, item: UploadItem, bytes: () => Buffer) {
    const identity = { ...batch, asset_id: item.asset_id, content_sha256: item.content_sha256 };
    const key = `${batch.batch_id}/${item.asset_id}/${item.content_sha256}.webp`;
    for (let attempt = 0; ; attempt++) {
      try {
        const { data } = await this.call('authorize-upload', identity);
        requireValue(data.object_key === key, 'FAN_CARD_UPLOAD_OBJECT');
        if (data.status === 'verified') return { ...identity, object_key: key, status: 'verified' };
        requireValue(data.status === 'upload_granted' && data.upload_method === 'PUT' && data.max_bytes === item.byte_size,
          'FAN_CARD_UPLOAD_GRANT');
        const url = typeof data.upload_url === 'string' && URL.parse(data.upload_url);
        requireValue(url && url.origin === this.origin && !url.username && !url.password && !url.hash
          && url.pathname === `/storage/v1/object/upload/sign/fan-card-cutout-review/${key}` && url.searchParams.has('token'),
        'FAN_CARD_UPLOAD_GRANT');
        const issued = fields(data.upload_headers, 'content-type x-upsert cache-control');
        requireValue(Object.entries(headers).every(([name, value]) => issued[name] === value), 'FAN_CARD_UPLOAD_HEADERS');
        const content = bytes();
        let outcome: number | undefined;
        try {
          const put = await fetch(url, { method: 'PUT', redirect: 'error', headers, body: content,
            signal: AbortSignal.timeout(120_000) });
          outcome = put.status;
          await put.body?.cancel();
        } catch { /* Verify the exact key after an ambiguous PUT. */ }
        try {
          const { data: checked } = await this.call('verify-upload', identity);
          requireValue(checked.status === 'verified' && checked.object_key === key, 'FAN_CARD_UPLOAD_OBJECT');
          return { ...identity, object_key: key, status: 'verified' };
        } catch (error) {
          if (error instanceof WorkerError && error.message === 'FAN_CARD_UPLOAD_MISSING'
            && (outcome === undefined || outcome < 300 || outcome === 409 || outcome === 429 || outcome >= 500)) {
            throw new WorkerError('FAN_CARD_UPLOAD_MISSING', true);
          }
          throw error;
        }
      } catch (error) {
        if (!(error instanceof WorkerError) || !error.retryable || attempt >= 2) throw error;
        await pause(500 * 2 ** attempt);
      }
    }
  }
}
