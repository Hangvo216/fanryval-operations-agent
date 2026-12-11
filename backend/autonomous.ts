import { randomUUID } from 'node:crypto';
import type { AgentConfig } from './config.ts';
import { AgentError, projectRoot } from './config.ts';
import {
  acquireScopeLock,
  createCheckpointDocument,
  firstIncompleteCheckpoint,
  invalidateCheckpoints,
  loadAndVerifyPlanArtifact,
  loadCheckpointDocument,
  persistCheckpoint,
  savePlanArtifact,
  scopeDirectory,
} from './checkpoint.ts';
import type {
  CheckpointDocument,
  CheckpointEntry,
  CheckpointId,
  Counts,
  ExecutionHistoryEntry,
  FromStep,
  Mode,
  Selection,
} from './checkpoint.ts';
import { isoWeek, localTimestamp } from './week.ts';

export type { Counts, FromStep, Mode, Selection };
export type Execution = { id: string; mode: Mode; target: 'local-test' | 'local' | 'production'; channel?: string; batch?: string; selection?: Selection; runLabel?: string };
export type Summary = Execution & {
  status: 'completed' | 'discrepancy' | 'failed';
  syncExecutionId: string | null; expected: Counts | null; actual: Counts | null;
  totalSteps: number; code: string | null; startedAt: string; finishedAt: string;
  week?: string; resumedFrom?: CheckpointId | null; alreadyCompleted?: boolean;
};

export interface SyncInspection {
  state: 'ready' | 'running' | 'completed' | 'failed' | 'recovery_required';
  executionId?: string | null;
  week?: string | null;
  weeklyStatus?: string | null;
}

/** The owning sync and import implementations supply these operations. */
export interface OperationsPort {
  selectRun?(runLabel?: string): void;
  prepareWeekRerun?(runLabel: string): Promise<unknown>;
  sync(channel?: string, batch?: string): Promise<{ executionId: string; channelSyncFiles?: string[]; syncSourceRoot?: string }>;
  inspectSync?(channel?: string, week?: string, batch?: string): Promise<SyncInspection>;
  syncStatus(executionId: string, channel?: string, channelSyncFiles?: string[], batch?: string, syncSourceRoot?: string): Promise<'complete' | 'running' | 'failed'>;
  prepare(input: { mode: Mode; selection?: Selection; syncExecutionId?: string; channel?: string; batch?: string; channelSyncFiles?: string[]; syncSourceRoot?: string }): Promise<{ expected: Counts; payload: unknown }>;
  finalizeWeeklySync?(): Promise<string>;
  execute(payload: unknown, executionId: string): Promise<void>;
  readback(payload: unknown, executionId: string): Promise<Counts>;
  record(summary: Summary): Promise<void>;
  notify(summary: Summary): Promise<void>;
  isRecoverable(error: unknown): boolean;
  code(error: unknown): string;
}

export interface ExecuteOptions {
  runLabel?: string;
  overwriteWeek?: boolean;
  mode: Mode;
  selection?: Selection;
  target?: Execution['target'];
  productionConfigured?: boolean;
  channel?: string;
  batch?: string;
  config?: AgentConfig;
  root?: string;
  now?: number;
  resume?: boolean;
  from?: FromStep;
  restart?: boolean;
  skipSync?: boolean;
  retryDelayMs?: number;
  onCheckpointStart?: (entry: CheckpointEntry, batch?: string) => void;
  onCheckpointProgress?: (entry: CheckpointEntry, batch?: string) => void;
  onPipelineProgress?: (message: string) => void;
  onSyncComplete?: () => void;
  beforeProcessing?: () => Promise<void>;
}

const nonNegativeInt = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const validCounts = (value: Counts) =>
  nonNegativeInt(value.created) &&
  nonNegativeInt(value.updated) &&
  (!value.createdBySource ||
    (nonNegativeInt(value.createdBySource.master) && nonNegativeInt(value.createdBySource.skipped_new)));
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Retries are limited to steps before mutation or independent readback. */
async function retry<T>(
  operation: () => Promise<T>,
  port: OperationsPort,
  steps: { count: number },
  onAttempt?: () => void,
  baseDelayMs = 250,
): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      steps.count++;
      onAttempt?.();
      return await operation();
    } catch (error) {
      if (n >= 2 || !port.isRecoverable(error)) throw error;
      await pause(baseDelayMs * 2 ** n);
    }
  }
}

export async function executeAutonomously(input: ExecuteOptions, port: OperationsPort): Promise<Summary> {
  const target = input.target ?? (input.mode === 'test' ? 'local-test' : 'local');
  if (target === 'production' && input.productionConfigured !== true) throw new Error('PRODUCTION_TARGET_NOT_CONFIGURED');
  const hasFiles = (value?: string | string[]) => Array.isArray(value) ? value.length > 0 : Boolean(value);
  if (input.mode === 'test' && !hasFiles(input.selection?.master) && !hasFiles(input.selection?.skipped)) throw new Error('TEST_FILES_REQUIRED');
  if (input.mode === 'test' && input.channel) throw new Error('CHANNEL_NOT_ALLOWED_IN_TEST');
  if (input.mode === 'test' && input.skipSync) throw new Error('SKIP_SYNC_ONLY_IN_NORMAL_MODE');
  if (input.mode === 'normal' && input.selection) throw new Error('NORMAL_SELECTION_FORBIDDEN');

  const execution: Execution = {
    id: randomUUID(),
    ...(input.runLabel ? { runLabel: input.runLabel } : {}),
    mode: input.mode,
    target,
    ...(input.channel ? { channel: input.channel } : {}),
    ...(input.batch ? { batch: input.batch } : {}),
    ...(input.selection ? { selection: input.selection } : {}),
  };
  const startedAt = localTimestamp();
  const week = isoWeek(input.now !== undefined ? new Date(input.now) : new Date());
  const baseDelayMs = input.retryDelayMs ?? 250;

  const paths = input.config
    ? scopeDirectory(input.config, { mode: input.mode, target, channel: input.channel, batch: input.batch, selection: input.selection, week, runLabel: input.runLabel }, input.root ?? projectRoot)
    : null;
  const lock = paths ? acquireScopeLock(paths.lockPath, execution.id) : null;

  try {
    let doc: CheckpointDocument;
    let existed = false;
    if (paths) {
      const loaded = loadCheckpointDocument(paths.checkpointPath);
      existed = loaded !== null;
      doc = loaded ?? createCheckpointDocument({ mode: input.mode, target, channel: input.channel, batch: input.batch, selection: input.selection, week, runLabel: input.runLabel }, paths.week, paths.scopeKey);
    } else {
      doc = createCheckpointDocument({ mode: input.mode, target, channel: input.channel, batch: input.batch, selection: input.selection, week }, week, 'memory');
    }

    if (input.restart) invalidateCheckpoints(doc, 'restart');
    else if (input.from) invalidateCheckpoints(doc, input.from);

    if (input.mode === 'normal' && input.skipSync) {
      for (const id of ['CP-01', 'CP-02'] as const) {
        if (doc.checkpoints[id].status !== 'completed') {
          doc.checkpoints[id].status = 'skipped';
          doc.checkpoints[id].error = null;
          doc.checkpoints[id].detail = 'Bypassed via --skip-sync';
          input.onCheckpointProgress?.({ ...doc.checkpoints[id] });
        }
      }
    }

    if (paths && !input.restart && !input.from && firstIncompleteCheckpoint(doc) === null) {
      return {
        ...execution,
        status: 'completed',
        syncExecutionId: doc.syncExecutionId,
        expected: doc.expected,
        actual: doc.actual,
        totalSteps: 0,
        code: null,
        startedAt,
        finishedAt: startedAt,
        week: doc.week,
        resumedFrom: null,
        alreadyCompleted: true,
      };
    }

    let planPayload: unknown = undefined;
    let hasPlanPayload = false;
    if (paths && doc.checkpoints['CP-03'].status === 'completed') {
      const verified = loadAndVerifyPlanArtifact(doc.artifacts.plan);
      if (verified.valid) {
        planPayload = verified.payload;
        hasPlanPayload = true;
      } else {
        invalidateCheckpoints(doc, 'prepare');
      }
    }

    const resumedFrom = firstIncompleteCheckpoint(doc);
    const action: ExecutionHistoryEntry['action'] = input.restart ? 'restart' : input.from ? 'from' : existed ? 'resume' : 'run';
    doc.lastExecutionId = execution.id;
    doc.status = 'in_progress';
    const historyEntry: ExecutionHistoryEntry = {
      executionId: execution.id,
      action,
      status: 'in_progress',
      code: null,
      startedAt,
      finishedAt: null,
      resumedFrom,
    };
    doc.history = [...doc.history.slice(-49), historyEntry];
    const save = () => {
      lock?.heartbeat();
      if (paths) persistCheckpoint(paths, doc);
    };
    save();

    const steps = { count: 0 };
    let syncExecutionId: string | null = doc.syncExecutionId;
    let channelSyncFiles: string[] | undefined = doc.channelSyncFiles ?? undefined;
    let syncSourceRoot = doc.syncSourceRoot;
    let expected: Counts | null = doc.expected;
    let actual: Counts | null = doc.actual;
    let status: Summary['status'] = 'failed';
    let code: string | null = null;
    let activeCheckpoint: CheckpointId | null = null;

    const beginCp = (id: CheckpointId) => {
      activeCheckpoint = id;
      const cp = doc.checkpoints[id];
      cp.status = 'in_progress';
      cp.startedAt = localTimestamp();
      cp.finishedAt = null;
      cp.durationMs = null;
      cp.error = null;
      save();
      input.onCheckpointStart?.({ ...cp });
      return Date.now();
    };

    const completeCp = (id: CheckpointId, startedMs: number, opts?: { reconciled?: boolean; detail?: string | null }) => {
      const cp = doc.checkpoints[id];
      cp.status = 'completed';
      cp.finishedAt = localTimestamp();
      cp.durationMs = Math.max(0, Date.now() - startedMs);
      if (opts?.reconciled !== undefined) cp.reconciled = opts.reconciled;
      if (opts?.detail !== undefined) cp.detail = opts.detail;
      cp.error = null;
      activeCheckpoint = null;
      save();
      input.onCheckpointProgress?.({ ...cp });
    };

    const failActiveCp = (errCode: string) => {
      if (!activeCheckpoint) return;
      const cp = doc.checkpoints[activeCheckpoint];
      cp.status = 'failed';
      cp.finishedAt = localTimestamp();
      cp.error = errCode;
      activeCheckpoint = null;
      input.onCheckpointProgress?.({ ...cp });
    };

    try {
      if (input.mode === 'normal') {
        if (!['completed', 'skipped'].includes(doc.checkpoints['CP-01'].status)) {
          const prevStatus = doc.checkpoints['CP-01'].status;
          const t0 = beginCp('CP-01');
          doc.checkpoints['CP-01'].attempts++;
          let adopted = false;
          if (port.inspectSync) {
            const inspection = await retry(
              () => port.inspectSync!(input.channel, doc.week, input.batch),
              port,
              steps,
              undefined,
              baseDelayMs,
            );
            if (inspection.state === 'recovery_required') {
              throw new AgentError('SUPERVISOR_RECOVERY_REQUIRED');
            }
            if ((inspection.state === 'running' || (inspection.state === 'completed' && prevStatus === 'in_progress')) && inspection.executionId) {
              syncExecutionId = inspection.executionId;
              doc.syncExecutionId = syncExecutionId;
              adopted = true;
              completeCp('CP-01', t0, { reconciled: true, detail: `Adopted ${inspection.state} sync ${syncExecutionId}` });
            }
          }
          if (!adopted) {
            steps.count++;
            const launched = await port.sync(input.channel, input.batch);
            syncExecutionId = launched.executionId;
            doc.syncExecutionId = syncExecutionId;
            syncSourceRoot = launched.syncSourceRoot;
            doc.syncSourceRoot = syncSourceRoot;
            if (launched.channelSyncFiles) {
              channelSyncFiles = launched.channelSyncFiles;
              doc.channelSyncFiles = channelSyncFiles;
            }
            completeCp('CP-01', t0, { detail: `Dispatched ${syncExecutionId}` });
          }
        }

        input.onSyncComplete?.();
        await input.beforeProcessing?.();

        if (!['completed', 'skipped'].includes(doc.checkpoints['CP-02'].status)) {
          const t0 = beginCp('CP-02');
          const state = await retry(
            () => port.syncStatus(syncExecutionId!, input.channel, channelSyncFiles, input.batch, syncSourceRoot),
            port,
            steps,
            () => { doc.checkpoints['CP-02'].attempts++; },
            baseDelayMs,
          );
          if (state !== 'complete') throw new Error(state === 'running' ? 'SYNC_STILL_RUNNING' : 'SYNC_FAILED');
          completeCp('CP-02', t0, { detail: `Verified sync ${syncExecutionId}` });
        }
      }

      if (doc.checkpoints['CP-03'].status !== 'completed') {
        const t0 = beginCp('CP-03');
        const prepared = await retry(
          () => port.prepare({
            mode: input.mode,
            selection: input.selection,
            syncExecutionId: syncExecutionId ?? undefined,
            channel: input.channel,
            batch: input.batch,
            channelSyncFiles,
            syncSourceRoot,
          }),
          port,
          steps,
          () => { doc.checkpoints['CP-03'].attempts++; },
          baseDelayMs,
        );
        if (!validCounts(prepared.expected)) throw new Error('INVALID_EXPECTED_COUNTS');
        expected = prepared.expected;
        planPayload = prepared.payload;
        hasPlanPayload = true;
        doc.expected = expected;
        if (paths) {
          doc.artifacts.plan = savePlanArtifact(paths.planPath, planPayload);
        }
        completeCp('CP-03', t0, { detail: `Prepared created=${expected.created}, updated=${expected.updated}` });
      }

      if (doc.checkpoints['CP-04'].status !== 'completed') {
        const prevStatus = doc.checkpoints['CP-04'].status;
        const wasUncertain = prevStatus === 'in_progress' || prevStatus === 'failed';
        const t0 = beginCp('CP-04');
        doc.checkpoints['CP-04'].attempts++;
        let reconciledCommit = false;
        if (wasUncertain && hasPlanPayload) {
          try {
            const probe = await port.readback(planPayload, execution.id);
            if (validCounts(probe) && expected && probe.created === expected.created && probe.updated === expected.updated) {
              reconciledCommit = true;
              actual = probe;
              doc.actual = actual;
            }
          } catch {
            // Prior import did not commit; safe to execute.
          }
        }
        if (!reconciledCommit) {
          steps.count++;
          await port.execute(planPayload, execution.id);
        }
        doc.committedImports.push({
          executionId: execution.id,
          committedAt: localTimestamp(),
          expected,
          reconciled: reconciledCommit,
        });
        completeCp('CP-04', t0, {
          reconciled: reconciledCommit,
          detail: reconciledCommit ? 'Reconciled prior committed import via readback' : 'Database import committed',
        });
      }

      if (doc.checkpoints['CP-05'].status !== 'completed') {
        const t0 = beginCp('CP-05');
        actual = await retry(
          () => port.readback(planPayload, execution.id),
          port,
          steps,
          () => { doc.checkpoints['CP-05'].attempts++; },
          baseDelayMs,
        );
        if (!validCounts(actual)) throw new Error('INVALID_ACTUAL_COUNTS');
        doc.actual = actual;
        if (expected && actual.created === expected.created && actual.updated === expected.updated) {
          status = 'completed';
          completeCp('CP-05', t0, { detail: `Matched created=${actual.created}, updated=${actual.updated}` });
        } else {
          status = 'discrepancy';
          code = 'IMPORT_COUNT_DISCREPANCY';
          doc.checkpoints['CP-05'].status = 'failed';
          doc.checkpoints['CP-05'].finishedAt = localTimestamp();
          doc.checkpoints['CP-05'].error = code;
          activeCheckpoint = null;
          input.onCheckpointProgress?.({ ...doc.checkpoints['CP-05'] });
        }
      } else {
        status = 'completed';
      }
    } catch (error) {
      code = port.code(error);
      if (code === 'READBACK_MISMATCH') status = 'discrepancy';
      failActiveCp(code);
    }

    const finishedAt = localTimestamp();
    const summary: Summary = {
      ...execution,
      status,
      syncExecutionId,
      expected,
      actual,
      totalSteps: steps.count,
      code,
      startedAt,
      finishedAt,
      week: doc.week,
      resumedFrom,
      alreadyCompleted: false,
    };

    if (status === 'completed') {
      const t0 = beginCp('CP-06');
      doc.checkpoints['CP-06'].attempts++;
      await port.record(summary);
      doc.status = 'completed';
      historyEntry.status = 'completed';
      historyEntry.finishedAt = finishedAt;
      completeCp('CP-06', t0, { detail: 'Summary recorded and report finalized' });
    } else {
      doc.status = status;
      historyEntry.status = status;
      historyEntry.code = code;
      historyEntry.finishedAt = finishedAt;
      save();
      await port.record(summary);
      await port.notify(summary);
    }

    return summary;
  } finally {
    lock?.release();
  }
}
