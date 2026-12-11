import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeAutonomously } from './autonomous.ts';
import type { ExecuteOptions, OperationsPort, Summary } from './autonomous.ts';
import { acquireScopeLock, atomicWriteFile, firstIncompleteCheckpoint, formatCounts, loadCheckpointDocument, scopeDirectory } from './checkpoint.ts';
import type { Counts } from './checkpoint.ts';
import { projectRoot, requireValue } from './config.ts';
import type { AgentConfig } from './config.ts';
import { isoWeek, localTimestamp } from './week.ts';
import { activeWeekRun, activateWeekRun, newWeekRun } from './week-rerun.ts';

export const BATCHES = Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0'));

export function batchPipelineStatus(config: AgentConfig, target: Summary['target'], root = projectRoot, week = isoWeek(), selectedRun?: string) {
  const runLabel = selectedRun === 'original' ? undefined : selectedRun ?? activeWeekRun(config, target, week, root);
  const paths = scopeDirectory(config, { mode: 'normal', target, week, runLabel }, root);
  const pipelinePath = path.join(paths.dir, 'pipeline.json');
  const latest = fs.existsSync(pipelinePath) ? JSON.parse(fs.readFileSync(pipelinePath, 'utf8')) : null;
  const runPath = path.join(paths.dir, 'run.json');
  const run = fs.existsSync(runPath) ? JSON.parse(fs.readFileSync(runPath, 'utf8')) : null;
  const batches = BATCHES.map(batch => {
    const batchPaths = scopeDirectory(config, { mode: 'normal', target, week, batch, runLabel }, root);
    const checkpoint = loadCheckpointDocument(batchPaths.checkpointPath);
    return { batch, status: checkpoint?.status ?? 'not-started',
      nextCheckpoint: checkpoint ? firstIncompleteCheckpoint(checkpoint) : 'CP-01',
      checkpointPath: batchPaths.checkpointPath, reportPath: batchPaths.reportPath, checkpoint };
  });
  const status = run?.state === 'preparing' ? 'preparing'
    : batches.every(batch => batch.status === 'completed')
    ? latest?.status ?? 'pending-finalization'
    : batches.some(batch => ['failed', 'discrepancy'].includes(batch.status)) ? 'failed'
    : batches.some(batch => batch.status === 'in_progress') ? 'in_progress'
    : batches.every(batch => batch.status === 'not-started') ? 'not-started' : 'incomplete';
  const next = batches.find(batch => batch.nextCheckpoint !== null);
  return { status, week, runLabel: runLabel ?? null, scopeKey: paths.scopeKey, pipelinePath, reportPath: paths.reportPath,
    nextCheckpoint: next?.nextCheckpoint ?? null, nextBatch: next?.batch ?? null, latest, run, batches };
}

/** One sequential sync worker, with a promise chain as the processing queue. */
export async function executeBatchPipeline(input: ExecuteOptions & { config: AgentConfig }, port: OperationsPort): Promise<Summary & { batches?: Summary[] }> {
  requireValue(input.mode === 'normal' && !input.channel, 'BATCH_PIPELINE_NORMAL_ONLY');
  requireValue(!input.batch || BATCHES.includes(input.batch), 'INVALID_BATCH');
  requireValue(!input.overwriteWeek || (!input.batch && !input.channel && !input.resume && !input.restart && !input.from && !input.skipSync && !input.runLabel), 'CONFLICTING_OVERWRITE_OPTIONS');
  const now = input.now ?? Date.now();
  const week = isoWeek(new Date(now));
  const target = input.target ?? 'local';
  requireValue(target !== 'production' || input.productionConfigured === true, 'PRODUCTION_TARGET_NOT_CONFIGURED');
  const root = input.root ?? projectRoot;
  const canonicalPaths = scopeDirectory(input.config, { mode: 'normal', target, week }, root);
  let runLabel = input.runLabel === 'original' ? undefined : input.runLabel ?? activeWeekRun(input.config, target, week, root);
  // A pre-refactor week retains its exact saved plan and commit history. New
  // weeks use batch scopes; no migration or replay of an old import is needed.
  if (!input.overwriteWeek && !runLabel && !input.batch && loadCheckpointDocument(canonicalPaths.checkpointPath)) return executeAutonomously({ ...input, runLabel: undefined }, port);

  const id = randomUUID();
  const lock = acquireScopeLock(canonicalPaths.lockPath, id);
  const heartbeat = setInterval(() => lock.heartbeat(), 15_000).unref();
  try {
    if (input.overwriteWeek) {
      requireValue(port.prepareWeekRerun && port.selectRun, 'SOURCE_RERUN_UNSUPPORTED');
      const current = batchPipelineStatus(input.config, target, root, week);
      const previousPaths = scopeDirectory(input.config, { mode: 'normal', target, week, runLabel: current.runLabel ?? undefined }, root);
      const previousRunPath = path.join(previousPaths.dir, 'run.json');
      requireValue(!fs.existsSync(previousRunPath) || JSON.parse(fs.readFileSync(previousRunPath, 'utf8')).state === 'ready', 'PREVIOUS_RUN_PREPARATION_PENDING');
      const legacy = loadCheckpointDocument(previousPaths.checkpointPath);
      requireValue(!legacy || !['in_progress', 'discrepancy'].includes(legacy.status)
        && !['in_progress', 'failed'].includes(legacy.checkpoints['CP-04'].status), 'PREVIOUS_RUN_UNSETTLED');
      requireValue(current.batches.every(batch => !batch.checkpoint ||
        (!['in_progress', 'discrepancy'].includes(batch.status)
          && !['in_progress', 'failed'].includes(batch.checkpoint.checkpoints['CP-04'].status))), 'PREVIOUS_RUN_UNSETTLED');
      runLabel = newWeekRun(week, now);
      const fresh = scopeDirectory(input.config, { mode: 'normal', target, week, runLabel }, root);
      requireValue(!fs.existsSync(fresh.dir), 'RUN_ALREADY_EXISTS');
      atomicWriteFile(path.join(fresh.dir, 'run.json'), `${JSON.stringify({ week, target, runLabel, state: 'preparing' })}\n`);
      activateWeekRun(input.config, target, week, runLabel, root);
    }
    port.selectRun?.(runLabel);
    const paths = scopeDirectory(input.config, { mode: 'normal', target, week, runLabel }, root);
    if (runLabel) {
      const runPath = path.join(paths.dir, 'run.json');
      requireValue(fs.existsSync(runPath), 'RUN_METADATA_MISSING');
      const run = JSON.parse(fs.readFileSync(runPath, 'utf8'));
      requireValue(run.week === week && run.target === target && run.runLabel === runLabel, 'INVALID_RUN_METADATA');
      if (run.state === 'preparing') {
        requireValue(port.prepareWeekRerun, 'SOURCE_RERUN_UNSUPPORTED');
        input.onPipelineProgress?.(`Preparing fresh source state for ${runLabel}`);
        const source = await port.prepareWeekRerun(runLabel);
        atomicWriteFile(runPath, `${JSON.stringify({ ...run, state: 'ready', source })}\n`);
      } else requireValue(run.state === 'ready', 'INVALID_RUN_METADATA');
    }
    input = { ...input, runLabel, overwriteWeek: false };
    if (input.batch) return await executeAutonomously({ ...input, now,
      onCheckpointStart: entry => input.onCheckpointStart?.(entry, input.batch),
      onCheckpointProgress: entry => input.onCheckpointProgress?.(entry, input.batch) }, port);

    const pipelinePath = path.join(paths.dir, 'pipeline.json');
    if (!input.restart && !input.from && fs.existsSync(pipelinePath)) {
      const previous = JSON.parse(fs.readFileSync(pipelinePath, 'utf8'));
      if (previous.status === 'completed' && batchPipelineStatus(input.config, target, root, week, runLabel ?? 'original')
        .batches.every(batch => batch.status === 'completed')) return { ...previous, alreadyCompleted: true, totalSteps: 0 };
    }
    const startedAt = localTimestamp();
    const results: Summary[] = [];
    const sum = (field: 'expected' | 'actual'): Counts | null => {
      if (!results.every(result => result[field])) return null;
      const created = results.reduce((total, result) => total + result[field]!.created, 0);
      const updated = results.reduce((total, result) => total + result[field]!.updated, 0);
      if (results.every(result => result[field]!.createdBySource)) {
        const master = results.reduce((total, result) => total + result[field]!.createdBySource!.master, 0);
        const skipped_new = results.reduce((total, result) => total + result[field]!.createdBySource!.skipped_new, 0);
        return { created, updated, createdBySource: { master, skipped_new } };
      }
      return { created, updated };
    };
    const save = (status: string, code: string | null = null, syncExecutionId: string | null = null) => {
      const expected = results.length === BATCHES.length ? sum('expected') : null;
      const actual = results.length === BATCHES.length ? sum('actual') : null;
      const report = { id, mode: 'normal' as const, target, week, ...(runLabel ? { runLabel } : {}), status, code, syncExecutionId,
        startedAt, finishedAt: status === 'in_progress' ? null : localTimestamp(),
        expected,
        actual,
        totalSteps: results.reduce((total, result) => total + result.totalSteps, 0),
        batches: [...results].sort((a, b) => a.batch!.localeCompare(b.batch!)) };
      atomicWriteFile(pipelinePath, `${JSON.stringify(report, null, 2)}\n`);
      const current = batchPipelineStatus(input.config, target, root, week, runLabel ?? 'original');
      atomicWriteFile(paths.reportPath, [`# Weekly batch pipeline (${week})`, '', `Status: ${status}`,
        ...(runLabel ? [`Run: ${runLabel}`] : []),
        ...(expected ? [`Expected: ${formatCounts(expected)}`] : []),
        ...(actual ? [`Actual: ${formatCounts(actual)}`] : []),
        ...(code ? [`Error: ${code}`] : []), '', '| Batch | Status | Next checkpoint |', '| --- | --- | --- |',
        ...current.batches.map(batch => `| ${batch.batch} | ${batch.status} | ${batch.nextCheckpoint ?? 'complete'} |`),
        '', `Summary: ${pipelinePath}`, ''].join('\n'));
      return report;
    };
    save('in_progress');
    let processingWorker = Promise.resolve();
    const jobs: Promise<Summary>[] = [];
    // The producer waits only for CP-01, not for the previous batch's import.
    // Each consumer waits for the processing tail before entering CP-02.
    for (const batch of BATCHES) {
      const previousProcessing = processingWorker;
      let synced!: () => void;
      const syncComplete = new Promise<void>(resolve => { synced = resolve; });
      const job = executeAutonomously({ ...input, now, batch,
        onSyncComplete: synced, beforeProcessing: () => previousProcessing,
        onCheckpointStart: entry => {
          input.onCheckpointStart?.(entry, batch);
          save('in_progress');
        },
        onCheckpointProgress: entry => {
          input.onCheckpointProgress?.(entry, batch);
          save('in_progress');
        },
      }, port).catch(async error => {
        const failed: Summary = { id: randomUUID(), mode: 'normal', target, batch, week, ...(runLabel ? { runLabel } : {}), status: 'failed',
          code: port.code(error), syncExecutionId: null, expected: null, actual: null, totalSteps: 0,
          startedAt, finishedAt: localTimestamp() };
        await port.record(failed);
        await port.notify(failed);
        return failed;
      }).then(summary => { results.push(summary); save('in_progress'); return summary; });
      jobs.push(job);
      processingWorker = Promise.all([previousProcessing, job]).then(() => undefined);
      // Failed or already complete batches may finish without a sync callback.
      await Promise.race([syncComplete, job]);
    }
    await Promise.all(jobs);
    let status: Summary['status'] = results.some(result => result.status === 'failed') ? 'failed'
      : results.some(result => result.status === 'discrepancy') ? 'discrepancy' : 'completed';
    let code: string | null = results.find(result => result.code)?.code ?? null;
    let syncExecutionId: string | null = null;
    // Global completion evidence and the weekly summary run after both workers
    // drain. An individual batch never claims a complete weekly manifest.
    if (status === 'completed' && !input.skipSync && port.finalizeWeeklySync) {
      input.onPipelineProgress?.('Finalizing the full-week sync manifest');
      try {
        syncExecutionId = await port.finalizeWeeklySync();
        input.onPipelineProgress?.('Full-week sync manifest verified');
      }
      catch (error) { status = 'failed'; code = port.code(error); }
    }
    const summary = save(status, code, syncExecutionId) as Summary & { batches: Summary[] };
    await port.record(summary);
    if (status !== 'completed') await port.notify(summary);
    return summary;
  } finally {
    clearInterval(heartbeat);
    lock.release();
  }
}
