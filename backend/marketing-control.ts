import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { AgentError, requireValue } from './config.ts';
import type { AgentConfig } from './config.ts';
import type { Target } from './checkpoint.ts';
import { resolveDatabaseUrl } from './database-target.ts';
import { MAX_V1_OUTPUT_BYTES, sha256, uuid } from './marketing-contract.ts';
import type { Claim, Media, Progress } from './marketing-contract.ts';

export type Inspection = { status: 'absent' | 'lost' | 'succeeded' } | { status: 'active'; claim: Claim };
export interface ControlPlane {
  health(signal?: AbortSignal): Promise<{ queued: number; running: number; observed_at: string }>;
  verifyStorage?(signal?: AbortSignal): Promise<void>;
  claim(requestId: string, signal?: AbortSignal): Promise<Claim | null>;
  inspect(requestId: string, signal?: AbortSignal): Promise<Inspection>;
  heartbeat(claim: Claim, progress: Progress, signal?: AbortSignal): Promise<string>;
  upload(claim: Claim, key: string, file: string, media: Media, signal?: AbortSignal): Promise<void>;
  finalize(claim: Claim, key: string, media: Media, signal?: AbortSignal): Promise<void>;
  fail(claim: Claim, code: string, retryAfter: number | null, signal?: AbortSignal): Promise<void>;
  cleanup(claim: Claim, key: string, signal?: AbortSignal): Promise<void>;
}

export interface StorageObjectStats { size: number; sha256: string }
export interface StorageErrorLogEntry {
  event: 'marketing_storage_error';
  operation: 'verifyBucketAccess' | 'statAndHash' | 'upload' | 'remove';
  status: number | null;
  code: string;
  retryable: boolean;
  detail: string;
}
export interface MarketingStorage {
  verifyBucketAccess?(signal?: AbortSignal): Promise<void>;
  statAndHash(key: string, signal?: AbortSignal): Promise<StorageObjectStats | null>;
  upload(key: string, file: string, signal?: AbortSignal): Promise<void>;
  remove(key: string, signal?: AbortSignal): Promise<void>;
}

export interface PgClientLike {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}

export interface DatabaseMarketingOptions {
  config: AgentConfig;
  target?: Target;
  workerId: string;
  databaseUrl?: string;
  createClient?: (databaseUrl: string, target: Target) => Promise<PgClientLike>;
  storage?: MarketingStorage;
}

const LEASE_TOKEN_RE = /^[A-Za-z0-9_-]{16,256}$/;
const WORKER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const BUCKET = 'marketing-videos';

export function fence(c: Claim) { return { job_id: c.job_id, attempt: c.attempt, lease_token: c.lease_token }; }

function readEnvVar(filePath: string, key: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const match = fs.readFileSync(filePath, 'utf8').match(new RegExp(`^${key}=(.+)$`, 'm'));
  return match ? match[1]!.trim().replace(/^['"]|['"]$/g, '') : undefined;
}

export function resolveMarketingStorageConfig(config: AgentConfig, target: Target): { supabaseUrl: string; secretKey: string } {
  const envFile = path.join(config.importer.checkout, target === 'production' ? '.env.production.local' : '.env.local');
  const rawUrl = process.env.SUPABASE_URL?.trim()
    || process.env.VITE_SUPABASE_URL?.trim()
    || readEnvVar(envFile, 'SUPABASE_URL')
    || readEnvVar(envFile, 'VITE_SUPABASE_URL')
    || (target === 'local' ? 'http://127.0.0.1:54321' : undefined);
  requireValue(rawUrl, 'STORAGE_CREDENTIAL_REQUIRED');
  const parsed = URL.parse(rawUrl);
  requireValue(parsed && !parsed.username && !parsed.password && !parsed.search && !parsed.hash
    && (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname))),
  'STORAGE_CREDENTIAL_REQUIRED');
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim()
    || readEnvVar(envFile, 'SUPABASE_SECRET_KEY');
  requireValue(
    secretKey
      && secretKey.startsWith('sb_secret_')
      && secretKey.length >= 16
      && !/[\s\x00-\x1f]/.test(secretKey),
    'STORAGE_CREDENTIAL_REQUIRED',
  );
  return { supabaseUrl: parsed.href.replace(/\/$/, ''), secretKey };
}

function encodeObjectPath(key: string): string {
  return key.split('/').map(segment => encodeURIComponent(segment)).join('/');
}

function sanitizeErrorDetail(raw: string): string {
  return raw
    .replace(/sb_secret_[A-Za-z0-9_-]+/g, '[redacted-key]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-jwt]')
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, 200);
}

async function readSanitizedResponseDetail(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return response.statusText || 'empty response';
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const parts = [parsed.error, parsed.message, parsed.statusCode]
        .filter(v => typeof v === 'string' || typeof v === 'number')
        .map(String);
      if (parts.length > 0) return sanitizeErrorDetail(parts.join(': '));
    } catch {
      // Fall through to plain-text sanitization.
    }
    return sanitizeErrorDetail(text);
  } catch {
    return response.statusText || 'unreadable response';
  }
}

function classifyStorageStatus(
  operation: StorageErrorLogEntry['operation'],
  status: number,
  detail: string,
): { code: string; retryable: boolean } {
  if (status === 401 || status === 403) return { code: 'WORKER_UNAUTHORIZED', retryable: false };
  if (operation === 'verifyBucketAccess' && (status === 400 || status === 404)) {
    return { code: 'STORAGE_BUCKET_UNAVAILABLE', retryable: false };
  }
  if (operation === 'upload' && (status === 400 || status === 404) && /bucket/i.test(detail)) {
    return { code: 'STORAGE_BUCKET_UNAVAILABLE', retryable: false };
  }
  if (status === 408 || status === 429 || status >= 500 || status === 409) {
    return { code: 'CONNECTIVITY', retryable: true };
  }
  return { code: 'CONNECTIVITY', retryable: true };
}

export class SupabaseMarketingStorage implements MarketingStorage {
  private readonly config: AgentConfig;
  private readonly target: Target;
  private readonly logError: (entry: StorageErrorLogEntry) => void;
  constructor(config: AgentConfig, target: Target, logError?: (entry: StorageErrorLogEntry) => void) {
    this.config = config;
    this.target = target;
    this.logError = logError ?? (entry => console.error(JSON.stringify(entry)));
  }
  private resolve() { return resolveMarketingStorageConfig(this.config, this.target); }
  private failHttp(operation: StorageErrorLogEntry['operation'], status: number, detail: string): never {
    const { code, retryable } = classifyStorageStatus(operation, status, detail);
    this.logError({ event: 'marketing_storage_error', operation, status, code, retryable, detail });
    throw new AgentError(code);
  }
  private failNetwork(operation: StorageErrorLogEntry['operation'], error: unknown, signal?: AbortSignal): never {
    if (error instanceof AgentError) throw error;
    const code = signal?.aborted ? 'LEASE_LOST' : 'CONNECTIVITY';
    const detail = sanitizeErrorDetail(error instanceof Error ? error.message : String(error ?? 'network error'));
    this.logError({ event: 'marketing_storage_error', operation, status: null, code, retryable: code === 'CONNECTIVITY', detail });
    throw new AgentError(code);
  }
  async verifyBucketAccess(signal?: AbortSignal): Promise<void> {
    const { supabaseUrl, secretKey } = this.resolve();
    const combined = AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
    let response: Response;
    try {
      response = await fetch(`${supabaseUrl}/storage/v1/bucket/${BUCKET}`, {
        method: 'GET',
        redirect: 'error',
        headers: { apikey: secretKey },
        signal: combined,
      });
    } catch (e) {
      this.failNetwork('verifyBucketAccess', e, signal);
    }
    if (!response.ok) {
      const detail = await readSanitizedResponseDetail(response);
      this.failHttp('verifyBucketAccess', response.status, detail);
    }
    let body: Record<string, unknown>;
    try {
      body = await response.json() as Record<string, unknown>;
    } catch {
      this.logError({
        event: 'marketing_storage_error',
        operation: 'verifyBucketAccess',
        status: response.status,
        code: 'STORAGE_BUCKET_UNAVAILABLE',
        retryable: false,
        detail: 'invalid bucket metadata response',
      });
      throw new AgentError('STORAGE_BUCKET_UNAVAILABLE');
    }
    if (body.public !== false || (body.id !== BUCKET && body.name !== BUCKET)) {
      this.logError({
        event: 'marketing_storage_error',
        operation: 'verifyBucketAccess',
        status: response.status,
        code: 'STORAGE_BUCKET_UNAVAILABLE',
        retryable: false,
        detail: 'marketing-videos bucket must exist and be private',
      });
      throw new AgentError('STORAGE_BUCKET_UNAVAILABLE');
    }
  }
  async statAndHash(key: string, signal?: AbortSignal): Promise<StorageObjectStats | null> {
    const { supabaseUrl, secretKey } = this.resolve();
    const combined = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
    let response: Response;
    try {
      response = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${encodeObjectPath(key)}`, {
        method: 'GET',
        redirect: 'error',
        headers: { apikey: secretKey },
        signal: combined,
      });
    } catch (e) { this.failNetwork('statAndHash', e, signal); }
    if (response.status === 400 || response.status === 404) { await response.body?.cancel(); return null; }
    if (!response.ok || !response.body) {
      const detail = await readSanitizedResponseDetail(response);
      this.failHttp('statAndHash', response.status, detail);
    }
    const hash = createHash('sha256');
    const reader = response.body.getReader();
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_V1_OUTPUT_BYTES) { await reader.cancel(); throw new AgentError('MEDIA_INVALID'); }
        hash.update(value);
      }
    } catch (e) {
      if (e instanceof AgentError) throw e;
      this.failNetwork('statAndHash', e, signal);
    }
    return { size, sha256: hash.digest('hex') };
  }
  async upload(key: string, file: string, signal?: AbortSignal): Promise<void> {
    const { supabaseUrl, secretKey } = this.resolve();
    const stream = fs.createReadStream(file);
    try {
      const response = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}/${encodeObjectPath(key)}`, {
        method: 'POST',
        redirect: 'error',
        headers: {
          apikey: secretKey,
          'content-type': 'video/mp4',
          'x-upsert': 'false',
        },
        body: Readable.toWeb(stream) as ReadableStream,
        duplex: 'half',
        signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]),
      } as RequestInit);
      if (!response.ok) {
        const detail = await readSanitizedResponseDetail(response);
        this.failHttp('upload', response.status, detail);
      }
      await response.body?.cancel();
    } catch (e) {
      this.failNetwork('upload', e, signal);
    } finally {
      stream.destroy();
    }
  }
  async remove(key: string, signal?: AbortSignal): Promise<void> {
    const { supabaseUrl, secretKey } = this.resolve();
    try {
      const response = await fetch(`${supabaseUrl}/storage/v1/object/${BUCKET}`, {
        method: 'DELETE',
        redirect: 'error',
        headers: {
          apikey: secretKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ prefixes: [key] }),
        signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
      });
      if (!response.ok && response.status !== 404) {
        const detail = await readSanitizedResponseDetail(response);
        this.failHttp('remove', response.status, detail);
      }
      await response.body?.cancel();
    } catch (e) {
      this.failNetwork('remove', e, signal);
    }
  }
}

function validateFence(c: Claim) {
  requireValue(typeof c.job_id === 'string' && uuid.test(c.job_id), 'INVALID_INPUT');
  requireValue(Number.isInteger(c.attempt) && c.attempt >= 1 && c.attempt <= 3, 'INVALID_INPUT');
  requireValue(typeof c.lease_token === 'string' && LEASE_TOKEN_RE.test(c.lease_token), 'INVALID_INPUT');
}

function validateMedia(m: Media) {
  requireValue(
    m.width === 1080
    && m.height === 1920
    && typeof m.fps === 'number' && Math.abs(m.fps - 30) < 0.001
    && typeof m.duration_seconds === 'number' && Math.abs(m.duration_seconds - 22) <= 0.1
    && Number.isSafeInteger(m.file_size) && m.file_size > 0 && m.file_size <= MAX_V1_OUTPUT_BYTES
    && typeof m.sha256 === 'string' && sha256.test(m.sha256),
    'MEDIA_INVALID',
  );
}

function mapPgError(error: unknown, signal?: AbortSignal): never {
  if (error instanceof AgentError) throw error;
  if (signal?.aborted) throw new AgentError('LEASE_LOST');
  const err = error as { code?: string; message?: string } | null;
  const msg = err?.message ?? '';
  if (err?.code === 'P0409' || msg.includes('LEASE_LOST')) throw new AgentError('LEASE_LOST');
  if (err?.code === '42501' || msg.includes('Not authorized')) throw new AgentError('WORKER_UNAUTHORIZED');
  if (err?.code === '22023') throw new AgentError('INVALID_INPUT');
  throw new AgentError('CONNECTIVITY');
}

async function defaultCreateClient(config: AgentConfig, databaseUrl: string, target: Target): Promise<PgClientLike> {
  const pgMod = await import(pathToFileURL(path.join(config.importer.checkout, 'node_modules/pg/esm/index.mjs')).href);
  const Client = (pgMod.default ?? pgMod).Client;
  return new Client({
    connectionString: databaseUrl,
    ...(target === 'production' ? { ssl: { rejectUnauthorized: false } } : {}),
    connectionTimeoutMillis: 10_000,
  });
}

// Database-backed worker control plane reusing the existing SECURITY DEFINER
// marketing_worker_* RPCs under SET LOCAL ROLE service_role.
export class DatabaseMarketingControl implements ControlPlane {
  readonly workerId: string;
  readonly target: Target;
  readonly databaseUrl: string;
  private readonly createClient: (databaseUrl: string, target: Target) => Promise<PgClientLike>;
  private readonly storage: MarketingStorage;

  constructor(options: DatabaseMarketingOptions) {
    requireValue(WORKER_ID_RE.test(options.workerId), 'INVALID_WORKER_ID');
    const target = options.target ?? 'local';
    const databaseUrl = options.databaseUrl ?? resolveDatabaseUrl(options.config, target);
    requireValue(databaseUrl, target === 'production' ? 'PRODUCTION_TARGET_NOT_CONFIGURED' : 'DATABASE_TARGET_NOT_CONFIGURED');
    this.workerId = options.workerId;
    this.target = target;
    this.databaseUrl = databaseUrl;
    this.createClient = options.createClient ?? ((url, t) => defaultCreateClient(options.config, url, t));
    this.storage = options.storage ?? new SupabaseMarketingStorage(options.config, target);
  }

  private async rpc(sql: string, params: unknown[], signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw new AgentError('LEASE_LOST');
    let client: PgClientLike | null = null;
    try {
      client = await this.createClient(this.databaseUrl, this.target);
      await client.connect();
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE service_role');
      await client.query(`SELECT set_config('request.jwt.claim.role', 'service_role', true)`);
      const res = await client.query(sql, params);
      await client.query('COMMIT');
      const value = res.rows[0]?.result;
      requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'PROTOCOL_ERROR');
      return value as Record<string, unknown>;
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      return mapPgError(error, signal);
    } finally {
      if (client) await client.end().catch(() => {});
    }
  }

  async health(signal?: AbortSignal) {
    const r = await this.rpc('SELECT public.marketing_worker_health($1) AS result', [this.workerId], signal);
    requireValue(Number.isSafeInteger(r.queued) && Number(r.queued) >= 0
      && Number.isSafeInteger(r.running) && Number(r.running) >= 0
      && typeof r.observed_at === 'string' && Number.isFinite(Date.parse(r.observed_at)), 'PROTOCOL_ERROR');
    return { queued: Number(r.queued), running: Number(r.running), observed_at: r.observed_at as string };
  }

  async verifyStorage(signal?: AbortSignal) {
    await this.storage.verifyBucketAccess?.(signal);
  }

  async claim(requestId: string, signal?: AbortSignal) {
    requireValue(typeof requestId === 'string' && uuid.test(requestId), 'INVALID_INPUT');
    const r = await this.rpc(
      'SELECT public.marketing_worker_claim($1, $2::uuid, $3, $4) AS result',
      [this.workerId, requestId, 3, 60],
      signal,
    );
    requireValue(Object.hasOwn(r, 'claim'), 'PROTOCOL_ERROR');
    return (r.claim as Claim | null) ?? null;
  }

  async inspect(requestId: string, signal?: AbortSignal): Promise<Inspection> {
    requireValue(typeof requestId === 'string' && uuid.test(requestId), 'INVALID_INPUT');
    const r = await this.rpc(
      'SELECT public.marketing_worker_inspect($1, $2::uuid) AS result',
      [this.workerId, requestId],
      signal,
    );
    requireValue(['active', 'absent', 'lost', 'succeeded'].includes(String(r.status)), 'PROTOCOL_ERROR');
    return r.status === 'active'
      ? { status: 'active', claim: r.claim as Claim }
      : { status: r.status as 'absent' | 'lost' | 'succeeded' };
  }

  async heartbeat(c: Claim, progress: Progress, signal?: AbortSignal) {
    validateFence(c);
    requireValue(typeof progress.stage === 'string' && progress.stage.trim().length > 0 && progress.stage.length <= 64, 'INVALID_INPUT');
    requireValue(Number.isInteger(progress.progress) && progress.progress >= 0 && progress.progress <= 100, 'INVALID_INPUT');
    const r = await this.rpc(
      'SELECT public.marketing_worker_heartbeat($1, $2::uuid, $3, $4, $5, $6, $7) AS result',
      [this.workerId, c.job_id, c.attempt, c.lease_token, progress.stage.trim(), progress.progress, 60],
      signal,
    );
    requireValue(typeof r.lease_expires_at === 'string' && Number.isFinite(Date.parse(r.lease_expires_at)), 'PROTOCOL_ERROR');
    return r.lease_expires_at as string;
  }

  async upload(c: Claim, key: string, file: string, media: Media, signal?: AbortSignal) {
    validateFence(c);
    validateMedia(media);
    requireValue(typeof key === 'string' && key.length > 0 && fs.statSync(file).size === media.file_size, 'MEDIA_INVALID');
    const grant = await this.rpc(
      'SELECT public.marketing_worker_authorize_upload($1, $2::uuid, $3, $4, $5, $6::jsonb) AS result',
      [this.workerId, c.job_id, c.attempt, c.lease_token, key, JSON.stringify(media)],
      signal,
    );
    const authorizedKey = String(grant.object_key ?? '');
    requireValue(authorizedKey === key, 'PROTOCOL_ERROR');
    const existing = await this.storage.statAndHash(authorizedKey, signal);
    if (existing) {
      if (existing.size === media.file_size && existing.sha256 === media.sha256) return;
      throw new AgentError('PROTOCOL_ERROR');
    }
    await this.storage.upload(authorizedKey, file, signal);
  }

  async finalize(c: Claim, key: string, media: Media, signal?: AbortSignal) {
    validateFence(c);
    validateMedia(media);
    requireValue(typeof key === 'string' && key.length > 0, 'INVALID_INPUT');
    const stored = await this.storage.statAndHash(key, signal);
    requireValue(stored !== null && stored.size === media.file_size && stored.sha256 === media.sha256, 'MEDIA_INVALID');
    const r = await this.rpc(
      'SELECT public.marketing_worker_finalize($1, $2::uuid, $3, $4, $5, $6::jsonb, $7, $8) AS result',
      [this.workerId, c.job_id, c.attempt, c.lease_token, key, JSON.stringify(media), stored.size, stored.sha256],
      signal,
    );
    requireValue(r.status === 'succeeded' && r.object_key === key, 'PROTOCOL_ERROR');
  }

  async fail(c: Claim, code: string, retryAfter: number | null, signal?: AbortSignal) {
    validateFence(c);
    const r = await this.rpc(
      'SELECT public.marketing_worker_fail($1, $2::uuid, $3, $4, $5, $6, $7) AS result',
      [this.workerId, c.job_id, c.attempt, c.lease_token, code, code, retryAfter],
      signal,
    );
    requireValue(r.status === (retryAfter === null ? 'failed' : 'queued'), 'PROTOCOL_ERROR');
  }

  async cleanup(c: Claim, key: string, signal?: AbortSignal) {
    validateFence(c);
    requireValue(typeof key === 'string' && key.length > 0, 'INVALID_INPUT');
    const r = await this.rpc(
      'SELECT public.marketing_worker_cleanup($1, $2::uuid, $3, $4, $5) AS result',
      [this.workerId, c.job_id, c.attempt, c.lease_token, key],
      signal,
    );
    requireValue(r.status === 'deleted' || r.status === 'retained', 'PROTOCOL_ERROR');
    if (r.status === 'deleted') {
      await this.storage.remove(key, signal);
    }
  }
}
