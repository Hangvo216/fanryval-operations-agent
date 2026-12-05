import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeAutonomously } from './autonomous.ts';
import type { ExecuteOptions, OperationsPort, Summary } from './autonomous.ts';
import { acquireScopeLock, atomicWriteFile, firstIncompleteCheckpoint, loadCheckpointDocument, scopeDirectory } from './checkpoint.ts';
import type { Counts } from './checkpoint.ts';
import { projectRoot, requireValue } from './config.ts';
import type { AgentConfig } from './config.ts';
import { isoWeek } from './week.ts';

export const BATCHES = Array.from({ length: 20 }, (_, i) => String(i + 1).padStart(2, '0'));

export function batchPipelineStatus(config: AgentConfig, target: Summary['target'], root = projectRoot, week = isoWeek()) {
  const paths = scopeDirectory(config, { mode: 'normal', target, week }, root);
  const pipelinePath = path.join(paths.dir, 'pipeline.json');
  const latest = fs.existsSync(pipelinePath) ? JSON.parse(fs.readFileSync(pipelinePath, 'utf8')) : null;
  const batches = BATCHES.map(batch => {
    const batchPaths = scopeDirectory(config, { mode: 'normal', target, week, batch }, root);
    const checkpoint = loadCheckpointDocument(batchPaths.checkpointPath);
    return { batch, status: checkpoint?.status ?? 'not-started',
      nextCheckpoint: checkpoint ? firstIncompleteCheckpoint(checkpoint) : 'CP-01',
      checkpointPath: batchPaths.checkpointPath, reportPath: batchPaths.reportPath, checkpoint };
  });
  const status = batches.every(batch => batch.status === 'completed')
    ? latest?.status ?? 'pending-finalization'
    : batches.some(batch => ['failed', 'discrepancy'].includes(batch.status)) ? 'failed'
    : batches.some(batch => batch.status === 'in_progress') ? 'in_progress'
    : batches.every(batch => batch.status === 'not-started') ? 'not-started' : 'incomplete';
  const next = batches.find(batch => batch.nextCheckpoint !== null);
  return { status, week, scopeKey: paths.scopeKey, pipelinePath, reportPath: paths.reportPath,
    nextCheckpoint: next?.nextCheckpoint ?? null, nextBatch: next?.batch ?? null, latest, batches };
}

/** One sequential sync worker, with a promise chain as the processing queue. */
export async function executeBatchPipeline(input: ExecuteOptions & { config: AgentConfig }, port: OperationsPort): Promise<Summary & { batches?: Summary[] }> {
  requireValue(input.mode === 'normal' && !input.channel, 'BATCH_PIPELINE_NORMAL_ONLY');
  requireValue(!input.batch || BATCHES.includes(input.batch), 'INVALID_BATCH');
  const now = input.now ?? Date.now();
  const week = isoWeek(new Date(now));
  const target = input.target ?? 'local';
  const root = input.root ?? projectRoot;
  const paths = scopeDirectory(input.config, { mode: 'normal', target, week }, root);
  // A pre-refactor week retains its exact saved plan and commit history. New
  // weeks use batch scopes; no migration or replay of an old import is needed.
  if (!input.batch && loadCheckpointDocument(paths.checkpointPath)) return executeAutonomously(input, port);

  const id = randomUUID();
  const lock = acquireScopeLock(paths.lockPath, id);
  const heartbeat = setInterval(() => lock.heartbeat(), 15_000).unref();
  try {
    if (input.batch) return await executeAutonomously({ ...input, now,
      onCheckpointStart: entry => input.onCheckpointStart?.(entry, input.batch),
      onCheckpointProgress: entry => input.onCheckpointProgress?.(entry, input.batch) }, port);

    const pipelinePath = path.join(paths.dir, 'pipeline.json');
    if (!input.restart && !input.from && fs.existsSync(pipelinePath)) {
      const previous = JSON.parse(fs.readFileSync(pipelinePath, 'utf8'));
      if (previous.status === 'completed' && batchPipelineStatus(input.config, target, root, week)
        .batches.every(batch => batch.status === 'completed')) return { ...previous, alreadyCompleted: true, totalSteps: 0 };
    }
    const startedAt = new Date().toISOString();
    const results: Summary[] = [];
    const sum = (field: 'expected' | 'actual'): Counts | null => results.every(result => result[field])
      ? results.reduce((total, result) => ({ created: total.created + result[field]!.created,
        updated: total.updated + result[field]!.updated }), { created: 0, updated: 0 }) : null;
    const save = (status: string, code: string | null = null, syncExecutionId: string | null = null) => {
      const report = { id, mode: 'normal' as const, target, week, status, code, syncExecutionId,
        startedAt, finishedAt: status === 'in_progress' ? null : new Date().toISOString(),
        expected: results.length === BATCHES.length ? sum('expected') : null,
        actual: results.length === BATCHES.length ? sum('actual') : null,
        totalSteps: results.reduce((total, result) => total + result.totalSteps, 0),
        batches: [...results].sort((a, b) => a.batch!.localeCompare(b.batch!)) };
      atomicWriteFile(pipelinePath, `${JSON.stringify(report, null, 2)}\n`);
      const current = batchPipelineStatus(input.config, target, root, week);
      atomicWriteFile(paths.reportPath, [`# Weekly batch pipeline (${week})`, '', `Status: ${status}`,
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
        const failed: Summary = { id: randomUUID(), mode: 'normal', target, batch, week, status: 'failed',
          code: port.code(error), syncExecutionId: null, expected: null, actual: null, totalSteps: 0,
          startedAt, finishedAt: new Date().toISOString() };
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
