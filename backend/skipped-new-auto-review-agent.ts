import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { acquireScopeLock, atomicWriteFile } from './checkpoint.ts';
import type { Target } from './checkpoint.ts';
import { AgentError, errorCode, isWithin, projectRoot, requireValue, resolvePhysical, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';
import { reportStage } from './run-report.ts';
import { localTimestamp } from './week.ts';
import {
  classifyDurationSeconds,
  compileAutoReviewPolicy,
  matchesBlockedKeyword,
  normalizeStoredDurationSeconds,
} from './skipped-new-auto-review-policy.ts';
import type {
  AutoReviewCandidate,
  AutoReviewDecision,
  AvailabilityProbeResult,
  ClassificationOutcome,
} from './skipped-new-auto-review-policy.ts';
import { databaseTargetIdentity } from './database-target.ts';
import { DatabaseSkippedNewAutoReviewControl } from './skipped-new-auto-review-control.ts';
import type {
  AutoReviewSubmissionItem,
  SkippedNewAutoReviewControlPlane,
} from './skipped-new-auto-review-control.ts';

export const DEFAULT_AUTO_REVIEW_LIMIT = 500;
export const MAX_AUTO_REVIEW_LIMIT = 5000;
export const DEFAULT_FETCH_PAGE_SIZE = 100;
export const DEFAULT_APPLY_BATCH_SIZE = 100;
export const DEFAULT_MAX_CONSECUTIVE_ERRORS = 3;
export const DEFAULT_RETRY_DELAYS_MS = [60_000, 300_000] as const;
export const DEFAULT_MAX_ATTEMPTS = 3;

export interface SkippedNewAutoReviewCounts {
  fetched: number;
  processed: number;
  deleted: number;
  deletedKeyword: number;
  deletedShort: number;
  deletedUnavailable: number;
  pending: number;
  unchangedSkipped: number;
  incompleteTransient: number;
  failed: number;
  storedDurationUsed: number;
  durationFallbackUsed: number;
  availabilityProbes: number;
  probeAttempts: number;
}

export interface PersistedApplyCounts {
  submitted: number;
  processed: number;
  deleted: number;
  pending: number;
  incomplete: number;
  unapplied: number;
  failedBatches: number;
  reconciled: boolean;
}

export interface SkippedNewAutoReviewResultItem {
  reviewId: string;
  youtubeId: string;
  videoTitle: string;
  decision: AutoReviewDecision;
  reason: string;
  matchedKeyword: string | null;
  completed: boolean;
  durationSeconds: number | null;
  durationSource: 'stored' | 'fallback' | 'none';
  availabilityProbed: boolean;
}

export interface SkippedNewAutoReviewReport {
  executionId: string;
  runId: string | null;
  target: Target;
  targetIdentity: string | null;
  dryRun: boolean;
  policyVersion: string;
  status: 'completed' | 'no-op' | 'partial' | 'failed';
  startedAt: string;
  finishedAt: string;
  stoppedEarly: boolean;
  errorCode: string | null;
  counts: SkippedNewAutoReviewCounts;
  persisted: PersistedApplyCounts | null;
  results: SkippedNewAutoReviewResultItem[];
}

export interface ProbeVideoRequest {
  youtubeId: string;
  needDuration: boolean;
}

export type ProbeVideoFn = (request: ProbeVideoRequest) => Promise<AvailabilityProbeResult>;

export interface SkippedNewAutoReviewLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface SkippedNewAutoReviewOptions {
  config: AgentConfig;
  target?: Target;
  root?: string;
  dryRun?: boolean;
  claimOnly?: boolean;
  limit?: number;
  pageSize?: number;
  applyBatchSize?: number;
  maxConsecutiveErrors?: number;
  maxAttempts?: number;
  retryDelaysMs?: readonly number[];
  skipAvailabilityCheck?: boolean;
  workerId?: string;
  policyVersion?: string | null;
  cookies?: string | null;
  cookiesFromBrowser?: string | null;
  control?: SkippedNewAutoReviewControlPlane;
  probeVideo?: ProbeVideoFn;
  sleep?: (ms: number) => Promise<void>;
  logger?: SkippedNewAutoReviewLogger;
  signal?: AbortSignal;
}

function agentPaths(config: AgentConfig, root = projectRoot) {
  const p = storagePaths(config, root);
  const state = resolvePhysical(path.join(p.stateDirectory, 'skipped_new_auto_review_agent'));
  const logs = resolvePhysical(path.join(p.logDirectory, 'skipped_new_auto_review_agent'));
  requireValue(isWithin(p.stateDirectory, state) && isWithin(p.logDirectory, logs), 'UNSAFE_STORAGE_PATH');
  return {
    state,
    logs,
    lock: path.join(state, 'run.lock'),
    status: path.join(state, 'status.json'),
  };
}

function defaultLogger(): SkippedNewAutoReviewLogger {
  return {
    info: (message: string) => process.stderr.write(`[${localTimestamp()}] [skipped-new-auto-review] ${message}\n`),
    warn: (message: string) => process.stderr.write(`[${localTimestamp()}] [skipped-new-auto-review] WARN ${message}\n`),
    error: (message: string) => process.stderr.write(`[${localTimestamp()}] [skipped-new-auto-review] ERROR ${message}\n`),
  };
}

export function getSkippedNewAutoReviewStatus(config: AgentConfig, root = projectRoot) {
  const paths = agentPaths(config, root);
  if (!fs.existsSync(paths.status)) {
    return { status: 'not-started', policyVersion: null, lastRun: null };
  }
  const raw = JSON.parse(fs.readFileSync(paths.status, 'utf8'));
  return { status: raw.status ?? 'unknown', policyVersion: raw.policyVersion ?? null, lastRun: raw };
}

export async function executeSkippedNewAutoReview(
  options: SkippedNewAutoReviewOptions,
): Promise<SkippedNewAutoReviewReport> {
  const target: Target = options.target ?? 'local';
  const dryRun = options.dryRun === true;
  const claimOnly = options.claimOnly === true;
  let policyVersion = 'unknown';
  const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? DEFAULT_AUTO_REVIEW_LIMIT)), MAX_AUTO_REVIEW_LIMIT);
  const pageSize = Math.min(Math.max(1, Math.trunc(options.pageSize ?? DEFAULT_FETCH_PAGE_SIZE)), 500);
  const applyBatchSize = Math.min(Math.max(1, Math.trunc(options.applyBatchSize ?? DEFAULT_APPLY_BATCH_SIZE)), 500);
  const workerId = options.workerId ?? `ag-skipped-new-${os.hostname().replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 48)}`;
  const logger = options.logger ?? defaultLogger();
  const paths = agentPaths(options.config, options.root);

  const executionId = `snar-${Date.now()}-${randomUUID().slice(0, 8)}`;
  const startedAt = new Date().toISOString();

  const counts: SkippedNewAutoReviewCounts = {
    fetched: 0,
    processed: 0,
    deleted: 0,
    deletedKeyword: 0,
    deletedShort: 0,
    deletedUnavailable: 0,
    pending: 0,
    unchangedSkipped: 0,
    incompleteTransient: 0,
    failed: 0,
    storedDurationUsed: 0,
    durationFallbackUsed: 0,
    availabilityProbes: 0,
    probeAttempts: 0,
  };

  const results: SkippedNewAutoReviewResultItem[] = [];
  let runId: string | null = null;
  let stoppedEarly = false;
  let persisted: PersistedApplyCounts | null = null;

  fs.mkdirSync(paths.state, { recursive: true });
  fs.mkdirSync(paths.logs, { recursive: true });

  const scopeLock = acquireScopeLock(paths.lock, executionId);
  const lockHeartbeat = setInterval(() => { scopeLock.heartbeat(); }, 10_000).unref();

  const control: SkippedNewAutoReviewControlPlane =
    options.control ?? new DatabaseSkippedNewAutoReviewControl({ config: options.config, target });
  const targetIdentity = control instanceof DatabaseSkippedNewAutoReviewControl
    ? databaseTargetIdentity(control.databaseUrl)
    : null;

  const writeStatusSnapshot = (
    status: string,
    extra: { finishedAt?: string; errorCode?: string | null } = {},
  ) => {
    atomicWriteFile(paths.status, `${JSON.stringify({
      executionId,
      runId,
      target,
      targetIdentity,
      dryRun,
      policyVersion,
      status,
      startedAt,
      finishedAt: extra.finishedAt ?? null,
      stoppedEarly,
      errorCode: extra.errorCode ?? null,
      counts,
      persisted,
    }, null, 2)}\n`);
  };

  const writeReportArtifact = (report: SkippedNewAutoReviewReport) => {
    const summaryPath = path.join(paths.logs, `${executionId}.json`);
    atomicWriteFile(summaryPath, `${JSON.stringify(report, null, 2)}\n`);
    writeStatusSnapshot(report.status, {
      finishedAt: report.finishedAt,
      errorCode: report.errorCode,
    });
  };

  try {
    reportStage('loading centralized policy');
    const rawPolicyRecord = await control.getActivePolicy(options.signal);
    const compiledPolicy = compileAutoReviewPolicy(rawPolicyRecord);
    policyVersion = compiledPolicy.version;
    writeStatusSnapshot('running');

    reportStage('starting');
    logger.info(`Starting execution=${executionId} target=${target}${targetIdentity ? ` db=${targetIdentity}` : ''} mode=${dryRun ? 'dry-run' : 'live'} policyVersion=${policyVersion} limit=${limit}`);

    if (!dryRun) {
      reportStage('claiming run');
      const claimed = await control.claimRun(workerId, policyVersion, options.signal);
      if (claimed) {
        runId = claimed.id;
        logger.info(`Claimed queued MH run=${runId}`);
      } else if (claimOnly) {
        const finishedAt = new Date().toISOString();
        const report: SkippedNewAutoReviewReport = {
          executionId,
          runId: null,
          target,
          targetIdentity,
          dryRun,
          policyVersion,
          status: 'no-op',
          startedAt,
          finishedAt,
          stoppedEarly: false,
          errorCode: null,
          counts,
          persisted: null,
          results,
        };
        writeReportArtifact(report);
        logger.info(`No queued MH run found (claim-only); exiting no-op.`);
        return report;
      } else {
        const started = await control.startDirectRun(workerId, policyVersion, options.signal);
        runId = started.id;
        logger.info(`Started direct MH run=${runId}`);
      }
    }

    reportStage('fetching candidates');
    const candidates: AutoReviewCandidate[] = [];
    const seenCandidateIds = new Set<string>();
    let afterCreatedAt: string | null = null;
    let afterId: string | null = null;

    while (candidates.length < limit) {
      const remaining = limit - candidates.length;
      const chunkLimit = Math.min(pageSize, remaining);
      const page = await control.fetchCandidates(
        { filterVersion: policyVersion, limit: chunkLimit, afterCreatedAt, afterId },
        options.signal,
      );
      if (page.length === 0) break;
      for (const row of page) {
        if (seenCandidateIds.has(row.review_id)) continue;
        seenCandidateIds.add(row.review_id);
        candidates.push(row);
      }
      const last = page[page.length - 1]!;
      afterCreatedAt = last.created_at;
      afterId = last.review_id;
      if (page.length < chunkLimit) break;
    }

    counts.fetched = candidates.length;
    logger.info(`Fetched ${counts.fetched} candidate(s)`);

    if (candidates.length === 0) {
      if (!dryRun && runId) {
        await control.finishRun({
          runId,
          workerId,
          status: 'completed',
          totalCandidates: 0,
          errorMessage: null,
        }, options.signal);
      }
      const finishedAt = new Date().toISOString();
      const report: SkippedNewAutoReviewReport = {
        executionId,
        runId,
        target,
        targetIdentity,
        dryRun,
        policyVersion,
        status: 'no-op',
        startedAt,
        finishedAt,
        stoppedEarly: false,
        errorCode: null,
        counts,
        persisted: dryRun ? null : {
          submitted: 0,
          processed: 0,
          deleted: 0,
          pending: 0,
          incomplete: 0,
          unapplied: 0,
          failedBatches: 0,
          reconciled: true,
        },
        results,
      };
      writeReportArtifact(report);
      logger.info(`Completed execution=${executionId} with 0 eligible candidates.`);
      return report;
    }

    reportStage('classifying candidates');
    writeStatusSnapshot('running');
    const submissions: AutoReviewSubmissionItem[] = [];
    let consecutiveTransientErrors = 0;

    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i]!;
      if (i === 0 || (i + 1) % 5 === 0 || i + 1 === candidates.length) {
        reportStage(`classifying ${i + 1} of ${candidates.length}`);
        writeStatusSnapshot('running');
      }

      // Defensive version gating in case a candidate already completed under this version
      if (candidate.prior_filter_version === policyVersion) {
        counts.unchangedSkipped += 1;
        continue;
      }

      if (stoppedEarly) {
        counts.processed += 1;
        counts.incompleteTransient += 1;
        results.push({
          reviewId: candidate.review_id,
          youtubeId: candidate.youtube_id,
          videoTitle: candidate.video_title,
          decision: 'pending',
          reason: compiledPolicy.reasonCodes.rate_limit_stopped,
          matchedKeyword: null,
          completed: false,
          durationSeconds: normalizeStoredDurationSeconds(candidate.duration_seconds),
          durationSource: 'none',
          availabilityProbed: false,
        });
        submissions.push({
          review_id: candidate.review_id,
          decision: 'pending',
          reason: compiledPolicy.reasonCodes.rate_limit_stopped,
          matched_keyword: null,
          completed: false,
        });
        continue;
      }

      // 1. Blocked title keyword check (precedence over duration/availability)
      const matchedKeyword = matchesBlockedKeyword(candidate.video_title, compiledPolicy);
      if (matchedKeyword) {
        const storedDuration = normalizeStoredDurationSeconds(candidate.duration_seconds);
        const reason = `${compiledPolicy.reasonCodes.blocked_keyword_prefix}${matchedKeyword}`;
        counts.processed += 1;
        counts.deleted += 1;
        counts.deletedKeyword += 1;
        results.push({
          reviewId: candidate.review_id,
          youtubeId: candidate.youtube_id,
          videoTitle: candidate.video_title,
          decision: 'delete',
          reason,
          matchedKeyword,
          completed: true,
          durationSeconds: storedDuration,
          durationSource: storedDuration !== null ? 'stored' : 'none',
          availabilityProbed: false,
        });
        submissions.push({
          review_id: candidate.review_id,
          decision: 'delete',
          reason,
          matched_keyword: matchedKeyword,
          completed: true,
        });
        logger.info(`[DELETE:keyword=${matchedKeyword}] ${candidate.youtube_id} — ${candidate.video_title}`);
        continue;
      }

      // 2. Stored duration check
      const storedDuration = normalizeStoredDurationSeconds(candidate.duration_seconds);
      let outcome: ClassificationOutcome;

      if (storedDuration !== null) {
        counts.storedDurationUsed += 1;
        const classified = classifyDurationSeconds(storedDuration, candidate.video_title, compiledPolicy);
        outcome = {
          ...classified,
          matchedKeyword: null,
          durationSeconds: storedDuration,
          durationSource: 'stored',
          availabilityProbed: false,
        };
      } else {
        // Duration is missing/invalid; keep pending without checking short duration
        outcome = {
          decision: 'pending',
          reason: compiledPolicy.reasonCodes.passed,
          matchedKeyword: null,
          completed: true,
          durationSeconds: null,
          durationSource: 'none',
          availabilityProbed: false,
          sessionRateLimited: false,
        };
      }

      counts.processed += 1;
      if (outcome.completed && outcome.decision === 'delete') {
        counts.deleted += 1;
        if (outcome.reason === 'short_duration') {
          counts.deletedShort += 1;
          logger.info(`[DELETE:duration=${outcome.durationSeconds}s] ${candidate.youtube_id} — ${candidate.video_title}`);
        } else if (outcome.reason === 'unavailable') {
          counts.deletedUnavailable += 1;
          logger.info(`[DELETE:unavailable] ${candidate.youtube_id} — ${candidate.video_title}`);
        }
        consecutiveTransientErrors = 0;
      } else if (outcome.completed && outcome.decision === 'pending') {
        counts.pending += 1;
        consecutiveTransientErrors = 0;
      } else {
        counts.incompleteTransient += 1;
        consecutiveTransientErrors += 1;
        logger.warn(`[INCOMPLETE:${outcome.reason}] ${candidate.youtube_id} — ${candidate.video_title}`);
      }

      results.push({
        reviewId: candidate.review_id,
        youtubeId: candidate.youtube_id,
        videoTitle: candidate.video_title,
        decision: outcome.decision,
        reason: outcome.reason,
        matchedKeyword: outcome.matchedKeyword,
        completed: outcome.completed,
        durationSeconds: outcome.durationSeconds,
        durationSource: outcome.durationSource,
        availabilityProbed: outcome.availabilityProbed,
      });

      submissions.push({
        review_id: candidate.review_id,
        decision: outcome.decision,
        reason: outcome.reason,
        matched_keyword: outcome.matchedKeyword,
        completed: outcome.completed,
      });

      if (outcome.sessionRateLimited) {
        stoppedEarly = true;
        logger.warn('YouTube session rate-limit detected; stopping probes early.');
      }
    }

    let batchErrorCode: string | null = null;
    if (!dryRun && runId) {
      persisted = {
        submitted: 0,
        processed: 0,
        deleted: 0,
        pending: 0,
        incomplete: 0,
        unapplied: 0,
        failedBatches: 0,
        reconciled: true,
      };
      reportStage('submitting decisions');
      for (let i = 0; i < submissions.length; i += applyBatchSize) {
        const batch = submissions.slice(i, i + applyBatchSize);
        persisted.submitted += batch.length;
        try {
          const applied = await control.applyResults(
            { runId, filterVersion: policyVersion, results: batch },
            options.signal,
          );
          persisted.processed += applied.processed;
          persisted.deleted += applied.deleted;
          persisted.pending += applied.pending;
          persisted.incomplete += applied.incomplete;
          persisted.unapplied += Math.max(0, batch.length - applied.processed);
        } catch (err) {
          persisted.failedBatches += 1;
          persisted.unapplied += batch.length;
          counts.failed += batch.length;
          batchErrorCode = errorCode(err);
          logger.error(`Batch apply failed for run=${runId} batchSize=${batch.length} code=${batchErrorCode}`);
        }
      }

      persisted.reconciled =
        persisted.failedBatches === 0
        && persisted.unapplied === 0
        && persisted.deleted === counts.deleted
        && persisted.pending === counts.pending
        && persisted.incomplete === counts.incompleteTransient;

      reportStage('finishing run');
      const finishStatus: 'completed' | 'failed' = persisted.failedBatches > 0 ? 'failed' : 'completed';
      const finishErrorMessage = persisted.failedBatches > 0
        ? `Persistence failed for ${persisted.failedBatches} batch(es): ${batchErrorCode ?? 'APPLY_RESULTS_FAILED'}`
        : !persisted.reconciled
          ? `Reconciliation mismatch: ${persisted.unapplied} unapplied of ${persisted.submitted} submitted`
          : stoppedEarly
            ? 'Stopped early due to transient/rate-limit errors'
            : null;
      await control.finishRun(
        {
          runId,
          workerId,
          status: finishStatus,
          totalCandidates: counts.fetched,
          errorMessage: finishErrorMessage,
        },
        options.signal,
      );
    }

    const finishedAt = new Date().toISOString();
    const status: SkippedNewAutoReviewReport['status'] =
      persisted && persisted.failedBatches > 0
        ? 'failed'
        : counts.incompleteTransient > 0 || stoppedEarly || (persisted !== null && !persisted.reconciled)
          ? 'partial'
          : 'completed';

    const report: SkippedNewAutoReviewReport = {
      executionId,
      runId,
      target,
      targetIdentity,
      dryRun,
      policyVersion,
      status,
      startedAt,
      finishedAt,
      stoppedEarly,
      errorCode: batchErrorCode,
      counts,
      persisted,
      results,
    };

    writeReportArtifact(report);
    logger.info(
      `Finished execution=${executionId} status=${status} classified(processed=${counts.processed},deleted=${counts.deleted},pending=${counts.pending},incomplete=${counts.incompleteTransient}) persisted(${persisted ? `processed=${persisted.processed},deleted=${persisted.deleted},pending=${persisted.pending},incomplete=${persisted.incomplete},unapplied=${persisted.unapplied},reconciled=${persisted.reconciled}` : 'dry-run'}) probes(candidates=${counts.availabilityProbes},attempts=${counts.probeAttempts})`,
    );
    return report;
  } catch (error) {
    const code = errorCode(error);
    counts.failed += 1;
    logger.error(`Failed execution=${executionId} code=${code}`);

    if (!dryRun && runId) {
      await control.finishRun({
        runId,
        workerId,
        status: 'failed',
        totalCandidates: counts.fetched,
        errorMessage: code,
      }).catch(() => {});
    }

    const finishedAt = new Date().toISOString();
    const report: SkippedNewAutoReviewReport = {
      executionId,
      runId,
      target,
      targetIdentity,
      dryRun,
      policyVersion,
      status: 'failed',
      startedAt,
      finishedAt,
      stoppedEarly,
      errorCode: code,
      counts,
      persisted,
      results,
    };
    writeReportArtifact(report);
    if (error instanceof AgentError) throw error;
    throw new AgentError(code);
  } finally {
    clearInterval(lockHeartbeat);
    scopeLock.release();
  }
}
