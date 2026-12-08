import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentError, requireValue } from './config.ts';
import type { AgentConfig } from './config.ts';
import type { Target } from './checkpoint.ts';
import { resolveDatabaseUrl } from './database-target.ts';
import type { PgClientLike } from './marketing-control.ts';
import type { ActiveAutoReviewPolicyRecord, AutoReviewCandidate, AutoReviewDecision } from './skipped-new-auto-review-policy.ts';

export interface AutoReviewRunRecord {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  requested_by: string | null;
  worker_id: string | null;
  filter_version: string | null;
  total_candidates: number;
  processed_count: number;
  deleted_count: number;
  pending_count: number;
  incomplete_count: number;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
}

export interface AutoReviewSubmissionItem {
  review_id: string;
  decision: AutoReviewDecision;
  reason: string;
  matched_keyword: string | null;
  completed: boolean;
}

export interface ApplyResultsSummary {
  processed: number;
  deleted: number;
  pending: number;
  incomplete: number;
}

export interface FetchCandidatesParams {
  filterVersion: string;
  limit: number;
  afterCreatedAt?: string | null;
  afterId?: string | null;
}

export interface ApplyResultsParams {
  runId: string;
  filterVersion: string;
  results: AutoReviewSubmissionItem[];
}

export interface FinishRunParams {
  runId: string;
  workerId: string;
  status: 'completed' | 'failed';
  totalCandidates?: number | null;
  errorMessage?: string | null;
}

export interface SkippedNewAutoReviewControlPlane {
  getActivePolicy(signal?: AbortSignal): Promise<ActiveAutoReviewPolicyRecord>;
  claimRun(workerId: string, filterVersion: string, signal?: AbortSignal): Promise<AutoReviewRunRecord | null>;
  startDirectRun(workerId: string, filterVersion: string, signal?: AbortSignal): Promise<AutoReviewRunRecord>;
  fetchCandidates(params: FetchCandidatesParams, signal?: AbortSignal): Promise<AutoReviewCandidate[]>;
  applyResults(params: ApplyResultsParams, signal?: AbortSignal): Promise<ApplyResultsSummary>;
  finishRun(params: FinishRunParams, signal?: AbortSignal): Promise<AutoReviewRunRecord>;
}

export interface DatabaseSkippedNewAutoReviewOptions {
  config: AgentConfig;
  target?: Target;
  databaseUrl?: string;
  createClient?: (databaseUrl: string, target: Target) => Promise<PgClientLike>;
}

const WORKER_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

function mapPgError(error: unknown, signal?: AbortSignal): never {
  if (error instanceof AgentError) throw error;
  if (signal?.aborted) throw new AgentError('RUN_ABORTED');
  const err = error as { code?: string; message?: string } | null;
  const msg = err?.message ?? '';
  if (err?.code === '23505' && msg.includes('idx_skipped_new_auto_review_runs_single_active')) {
    throw new AgentError('AUTO_REVIEW_RUN_ALREADY_ACTIVE');
  }
  if (err?.code === '42501' || msg.includes('Not authorized')) throw new AgentError('WORKER_UNAUTHORIZED');
  if (err?.code === '22023') throw new AgentError('INVALID_INPUT');
  if (err?.code === 'P0002' && msg.includes('policy')) throw new AgentError('AUTO_REVIEW_POLICY_NOT_FOUND');
  if (err?.code === 'P0002') throw new AgentError('RUN_NOT_FOUND');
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

export class DatabaseSkippedNewAutoReviewControl implements SkippedNewAutoReviewControlPlane {
  readonly target: Target;
  readonly databaseUrl: string;
  private readonly createClient: (databaseUrl: string, target: Target) => Promise<PgClientLike>;

  constructor(options: DatabaseSkippedNewAutoReviewOptions) {
    const target = options.target ?? 'local';
    const databaseUrl = options.databaseUrl ?? resolveDatabaseUrl(options.config, target);
    requireValue(databaseUrl, target === 'production' ? 'PRODUCTION_TARGET_NOT_CONFIGURED' : 'DATABASE_TARGET_NOT_CONFIGURED');
    this.target = target;
    this.databaseUrl = databaseUrl;
    this.createClient = options.createClient ?? ((url, t) => defaultCreateClient(options.config, url, t));
  }

  private async withServiceRole<T>(
    fn: (client: PgClientLike) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) throw new AgentError('RUN_ABORTED');
    let client: PgClientLike | null = null;
    try {
      client = await this.createClient(this.databaseUrl, this.target);
      await client.connect();
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE service_role');
      await client.query(`SELECT set_config('request.jwt.claim.role', 'service_role', true)`);
      const value = await fn(client);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      return mapPgError(error, signal);
    } finally {
      if (client) await client.end().catch(() => {});
    }
  }

  async getActivePolicy(signal?: AbortSignal): Promise<ActiveAutoReviewPolicyRecord> {
    return this.withServiceRole(async client => {
      const res = await client.query(
        'SELECT public.service_get_active_skipped_new_auto_review_policy() AS result',
      );
      const value = res.rows[0]?.result;
      requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'INVALID_AUTO_REVIEW_POLICY');
      return value as ActiveAutoReviewPolicyRecord;
    }, signal);
  }

  async claimRun(workerId: string, filterVersion: string, signal?: AbortSignal): Promise<AutoReviewRunRecord | null> {
    requireValue(WORKER_ID_RE.test(workerId), 'INVALID_WORKER_ID');
    return this.withServiceRole(async client => {
      const res = await client.query(
        'SELECT public.service_claim_skipped_new_auto_review_run($1::text, $2::text) AS result',
        [workerId, filterVersion],
      );
      const value = res.rows[0]?.result;
      if (value === null || value === undefined) return null;
      requireValue(typeof value === 'object' && !Array.isArray(value), 'PROTOCOL_ERROR');
      return value as AutoReviewRunRecord;
    }, signal);
  }

  async startDirectRun(workerId: string, filterVersion: string, signal?: AbortSignal): Promise<AutoReviewRunRecord> {
    requireValue(WORKER_ID_RE.test(workerId), 'INVALID_WORKER_ID');
    return this.withServiceRole(async client => {
      const res = await client.query(
        'SELECT public.service_start_skipped_new_auto_review_run($1::text, $2::text) AS result',
        [workerId, filterVersion],
      );
      const value = res.rows[0]?.result;
      requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'PROTOCOL_ERROR');
      return value as AutoReviewRunRecord;
    }, signal);
  }

  async fetchCandidates(params: FetchCandidatesParams, signal?: AbortSignal): Promise<AutoReviewCandidate[]> {
    return this.withServiceRole(async client => {
      const res = await client.query(
        `SELECT review_id, youtube_id, video_url, video_title, duration_seconds, review_status, prior_filter_version, created_at::text AS created_at
         FROM public.service_fetch_skipped_new_auto_review_candidates($1::text, $2::integer, $3::timestamptz, $4::uuid)`,
        [params.filterVersion, params.limit, params.afterCreatedAt ?? null, params.afterId ?? null],
      );
      return res.rows.map(row => ({
        review_id: String(row.review_id),
        youtube_id: String(row.youtube_id),
        video_url: String(row.video_url),
        video_title: String(row.video_title ?? ''),
        duration_seconds: row.duration_seconds === null || row.duration_seconds === undefined ? null : Number(row.duration_seconds),
        review_status: String(row.review_status ?? 'pending'),
        prior_filter_version: row.prior_filter_version === null || row.prior_filter_version === undefined ? null : String(row.prior_filter_version),
        created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      }));
    }, signal);
  }

  async applyResults(params: ApplyResultsParams, signal?: AbortSignal): Promise<ApplyResultsSummary> {
    return this.withServiceRole(async client => {
      const res = await client.query(
        'SELECT public.service_apply_skipped_new_auto_review_results($1::uuid, $2::text, $3::jsonb) AS result',
        [params.runId, params.filterVersion, JSON.stringify(params.results)],
      );
      const value = res.rows[0]?.result as Record<string, unknown> | null | undefined;
      requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'PROTOCOL_ERROR');
      return {
        processed: Number(value.processed ?? 0),
        deleted: Number(value.deleted ?? 0),
        pending: Number(value.pending ?? 0),
        incomplete: Number(value.incomplete ?? 0),
      };
    }, signal);
  }

  async finishRun(params: FinishRunParams, signal?: AbortSignal): Promise<AutoReviewRunRecord> {
    return this.withServiceRole(async client => {
      const res = await client.query(
        'SELECT public.service_finish_skipped_new_auto_review_run($1::uuid, $2::text, $3::text, $4::integer, $5::text) AS result',
        [
          params.runId,
          params.workerId,
          params.status,
          params.totalCandidates ?? null,
          params.errorMessage ?? null,
        ],
      );
      const value = res.rows[0]?.result;
      requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'PROTOCOL_ERROR');
      return value as AutoReviewRunRecord;
    }, signal);
  }
}
