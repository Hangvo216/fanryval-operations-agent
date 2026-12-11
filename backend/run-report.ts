import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { atomicWriteFile } from './checkpoint.ts';
import type { Target } from './checkpoint.ts';
import { AgentError, errorCode, isWithin, projectRoot, requireValue, resolvePhysical, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';

export const agents = {
  fanCard: 'Fan Card Asset Agent',
  quiz: 'Quiz Agent',
  weekly: 'Weekly Sync', movement: 'Moving Master / Skipped New', pulse: 'Pulse Import', marketing: 'Marketing', qa: 'QA Muse Test',
  skippedNewAutoReview: 'Skipped New Auto Review',
};
export type AgentId = keyof typeof agents;
export const targets: Target[] = ['production', 'local', 'local-test'];
export const modes = ['live', 'dry-run', 'test', 'fixture'] as const;
export type RunMode = typeof modes[number];
export type RunStatus = 'queued' | 'running' | 'succeeded' | 'no-op' | 'partial' | 'failed' | 'interrupted' | 'unknown';
export type RunScope = { agent: AgentId; target: Target | 'unverified'; mode: RunMode; trigger: 'cli' | 'watcher' | 'dashboard' | 'unknown' };
type Evidence = Record<string, number | boolean>;
export interface RunReport extends RunScope {
  version: 1;
  agentName: string;
  runId: string;
  sourceRunId: string | null;
  kind: 'run' | 'watcher';
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  status: RunStatus;
  outcome: 'healthy' | 'warning' | 'failed' | 'unknown';
  summary: string;
  errorCount: number | null;
  warningCount: number | null;
  error: { code: string; message: string } | null;
  errorCodes: Record<string, number>;
  errorLog: 'available' | 'empty' | 'unavailable';
  pendingRecovery: boolean | null;
  details: Evidence;
  stage: string | null;
  heartbeatAt: string | null;
  owner: { host: string; pid: number } | null;
  artifacts: { report: boolean };
}

export const safeId = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;
export const newRunId = () => `${String(Date.now()).padStart(13, '0')}-${randomUUID()}`;
export function safeCode(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{2,79}$/.test(value) ? value : null;
}
export function utc(value: unknown): string | null {
  return typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString() : null;
}
export function count(value: unknown): number | null {
  return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
}
export function safeRuntimePath(base: string, ...segments: string[]) {
  const filename = path.join(base, ...segments);
  const resolved = resolvePhysical(filename);
  requireValue(isWithin(base, resolved) && resolved === filename, 'UNSAFE_CONTROL_CENTER_STORAGE');
  return filename;
}
export function reportDirectory(config: AgentConfig, root = projectRoot) {
  return safeRuntimePath(storagePaths(config, root).logDirectory, 'control_center');
}
export function runReport(scope: RunScope, runId: string, kind: RunReport['kind'] = 'run'): RunReport {
  return { version: 1, ...scope, agentName: agents[scope.agent], runId, sourceRunId: null, kind,
    startedAt: null, finishedAt: null, durationMs: null, status: 'unknown', outcome: 'unknown', summary: 'Outcome unavailable',
    errorCount: null, warningCount: null, error: null, errorCodes: {}, errorLog: 'unavailable', pendingRecovery: null,
    details: {}, stage: null, heartbeatAt: null, owner: null, artifacts: { report: false } };
}

function evidence(details: Evidence, source: Record<string, unknown> | undefined, fields: string[]) {
  for (const key of fields) {
    const result = count(source?.[key]);
    if (result !== null) details[key] = result;
  }
}

export function normalizeResult(report: RunReport, result: Record<string, any>) {
  const raw = result.status ?? result.state;
  const sourceId = result.runId ?? result.executionId ?? result.id
    ?? (report.agent === 'quiz' ? result.reportId ?? result.batchId : report.agent === 'fanCard' ? result.batchId : undefined);
  report.sourceRunId = typeof sourceId === 'string' && safeId.test(sourceId) ? sourceId : null;
  const details: Evidence = {};
  let status: RunStatus = 'unknown';
  let summary: string | undefined;
  let code = safeCode(result.errorCode ?? result.failure ?? result.code ?? (report.agent === 'quiz' ? result.error : undefined));
  let pending = false;
  let warnings: number | null = null;
  let errors: number | null = null;
  switch (report.agent) {
    case 'fanCard': {
      evidence(details, result.counts, ['eligible', 'totalBytes']);
      evidence(details, result.remote, ['pending', 'keep', 'reject', 'verified', 'removed', 'total']);
      errors = Array.isArray(result.errors) ? result.errors.length : count(result.checkpoint?.errorCount);
      pending = raw === 'partial' || raw === 'failed' || Boolean(result.checkpoint?.errorCode);
      status = raw === 'failed' ? 'failed' : raw === 'partial' ? 'partial' : raw === 'no-op' ? 'no-op'
        : pending ? 'partial' : 'succeeded';
      if (typeof result.remote?.state === 'string') summary = `${result.remote.state} · ${details.pending} pending · ${details.keep} Keep · ${details.reject} Reject`;
      if (utc(result.retryAt)) summary = 'Temporary objects retained until upload grants expire';
      break;
    }
    case 'quiz': {
      if (raw === 'prepared' && report.mode === 'dry-run') {
        evidence(details, result.counts, ['received', 'ready', 'needsReview', 'excluded', 'suggestedEdits']);
        details.reviewBatch = true;
        status = 'succeeded';
        summary = `${details.received ?? 0} questions prepared for review`;
      } else if (report.mode === 'dry-run') {
        evidence(details, result.counts, ['sourceDocuments', 'productionRecords', 'masterQuestions', 'findings']);
        status = raw === 'reconciled' ? 'succeeded' : 'unknown';
        if (status === 'succeeded') summary = 'Quiz audit completed';
      } else {
        evidence(details, result.counts, ['received', 'inserted', 'skippedDuplicate', 'blocked', 'failed', 'verified']);
        warnings = count(details.blocked);
        errors = count(details.failed);
        pending = Boolean(warnings || errors);
        status = raw === 'completed' ? 'succeeded' : raw === 'no_changes' ? 'no-op'
          : raw === 'partially_completed' ? 'partial' : raw === 'failed' ? 'failed' : 'unknown';
        if (status === 'succeeded' && details.verified !== undefined) summary = `${details.verified} quiz questions verified`;
      }
      break;
    }
    case 'weekly': {
      evidence(details, result, ['totalSteps']);
      for (const key of ['expected', 'actual']) {
        for (const field of ['created', 'updated']) {
          const value = count(result[key]?.[field]);
          if (value !== null) details[`${key}${field === 'created' ? 'Created' : 'Updated'}`] = value;
        }
        const masterCreated = count(result[key]?.createdBySource?.master);
        if (masterCreated !== null) details[`${key}CreatedMaster`] = masterCreated;
        const skippedNewCreated = count(result[key]?.createdBySource?.skipped_new);
        if (skippedNewCreated !== null) details[`${key}CreatedSkippedNew`] = skippedNewCreated;
      }
      if (Array.isArray(result.batches)) details.batchesReported = result.batches.length;
      const week = typeof result.week === 'string' && /^\d{4}-W\d{2}$/.test(result.week) ? result.week : null;
      const isRerun = typeof result.runLabel === 'string' && result.runLabel.includes('__rerun_');
      const weekPrefix = week ? `${isRerun ? `${week} (rerun)` : week} · ` : '';
      status = raw === 'completed' ? result.alreadyCompleted === true ? 'no-op' : 'succeeded'
        : raw === 'discrepancy' ? 'partial' : raw === 'failed' ? 'failed' : 'unknown';
      pending = raw === 'discrepancy';
      if (pending) summary = `${weekPrefix}Weekly Sync readback needs review`;
      else if (weekPrefix && status === 'succeeded') summary = `${weekPrefix}Completed successfully`;
      else if (weekPrefix && status === 'no-op') summary = `${weekPrefix}No changes needed`;
      else if (weekPrefix && status === 'failed') summary = `${weekPrefix}Execution failed`;
      break;
    }
    case 'movement': {
      evidence(details, result.overall, ['pendingDatabaseRecords', 'exportedRecords', 'successfullyMoved', 'failedMovement',
        'missingEverywhere', 'conflictingRecords', 'totalUnresolved', 'totalVerifiedSuccessful', 'recoveredFromBackup',
        'databaseAcknowledgments', 'verifiedSuccessPercentage']);
      for (const [prefix, wf] of [['workflowA', result.workflows?.workflow_a], ['workflowB', result.workflows?.workflow_b]] as const) {
        if (!wf || typeof wf !== 'object') continue;
        for (const [from, to] of [
          ['pendingDatabaseRecords', 'Pending'],
          ['exportedRecords', 'Exported'],
          ['successfullyMoved', 'Moved'],
          ['totalVerifiedSuccessful', 'Verified'],
          ['totalUnresolved', 'Unresolved'],
        ] as const) {
          const val = count(wf[from]);
          if (val !== null) details[`${prefix}${to}`] = val;
        }
      }
      if (result.previousExecutionRecovery?.detected === true) details.resumedPreviousExecution = true;
      warnings = count(result.overall?.totalUnresolved);
      errors = count(result.overall?.failedMovement);
      pending = Boolean(warnings) || raw === 'PARTIALLY_COMPLETED' || raw === 'INTERRUPTED';
      status = raw === 'COMPLETED' ? pending ? 'partial' : 'succeeded' : raw === 'NO_OP' ? 'no-op'
        : raw === 'PARTIALLY_COMPLETED' ? 'partial' : raw === 'INTERRUPTED' ? 'interrupted' : raw === 'FAILED' ? 'failed' : 'unknown';
      if (pending && warnings) {
        summary = `${warnings} unresolved records`;
      } else if (status === 'succeeded' && details.totalVerifiedSuccessful !== undefined && details.exportedRecords !== undefined) {
        summary = `${details.totalVerifiedSuccessful}/${details.exportedRecords} moved & verified`
          + (details.workflowAVerified !== undefined && details.workflowBVerified !== undefined
            ? ` (A: ${details.workflowAVerified}/${details.workflowAExported ?? 0}, B: ${details.workflowBVerified}/${details.workflowBExported ?? 0})`
            : '');
      } else if (status === 'no-op' && result.previousExecutionRecovery?.detected === true && result.previousExecutionRecovery.previousExecutionId) {
        const prevOutcome = result.previousExecutionRecovery.outcome ?? 'COMPLETED';
        summary = `No new changes (resumed ${result.previousExecutionRecovery.previousExecutionId}: ${prevOutcome})`;
      }
      break;
    }
    case 'pulse': {
      evidence(details, result.counts, ['successful', 'skipped', 'failed', 'unresolved', 'ready']);
      const movesPending = Array.isArray(result.moves) ? result.moves.filter(move => move?.status === 'pending').length : null;
      if (movesPending !== null) details.pendingArchiveMoves = movesPending;
      pending = Number(details.unresolved ?? 0) > 0 || Boolean(movesPending);
      warnings = count(details.unresolved) === null ? movesPending : Number(details.unresolved) + (movesPending ?? 0);
      errors = count(details.failed);
      if (code && errors !== null) errors++;
      for (const file of Array.isArray(result.files) ? result.files : []) {
        if (file?.status !== 'failed' && file?.status !== 'unresolved') continue;
        const issue = safeCode(file.code);
        if (issue && Object.keys(report.errorCodes).length < 30) report.errorCodes[issue] = (report.errorCodes[issue] ?? 0) + 1;
      }
      const changed = Number(details.successful ?? 0) + Number(details.ready ?? 0) > 0;
      if (raw === 'completed') status = changed || count(details.successful) === null ? 'succeeded' : 'no-op';
      else if (raw === 'attention-required') status = !details.successful && (code || (errors && !pending)) ? 'failed' : 'partial';
      if (pending) summary = 'Pulse files or archive moves await recovery';
      break;
    }
    case 'marketing':
      evidence(details, result.queueHealth, ['queued', 'running']);
      evidence(details, result, ['progress', 'configuredFilesFound']);
      for (const key of ['workerLockPresent', 'stopRequested']) if (typeof result[key] === 'boolean') details[key] = result[key];
      pending = raw === 'held' || result.pendingRecovery === true || (raw === 'idle' && Number(details.queued ?? 0) > 0);
      status = raw === 'succeeded' || raw === 'preview-ready' ? 'succeeded'
        : raw === 'idle' ? pending ? 'partial' : 'no-op' : raw === 'held' || raw === 'reconciled' ? 'partial'
          : raw === 'failed' ? 'failed' : raw === 'stopped' ? 'interrupted' : 'unknown';
      if (raw === 'reconciled') summary = 'Previous attempt reconciled';
      if (raw === 'preview-ready') summary = 'Local configuration preview completed';
      if (raw === 'idle' && pending) summary = 'Marketing queue has pending jobs';
      break;
    case 'skippedNewAutoReview': {
      evidence(details, result.counts, [
        'fetched', 'processed', 'deleted', 'deletedKeyword', 'deletedShort', 'deletedUnavailable',
        'pending', 'unchangedSkipped', 'incompleteTransient', 'failed',
        'storedDurationUsed', 'durationFallbackUsed', 'availabilityProbes',
      ]);
      warnings = count(result.counts?.incompleteTransient);
      errors = count(result.counts?.failed);
      pending = Boolean(warnings) || result.stoppedEarly === true;
      status = raw === 'completed' ? 'succeeded'
        : raw === 'no-op' ? 'no-op'
          : raw === 'partial' ? 'partial'
            : raw === 'failed' ? 'failed' : 'unknown';
      if (pending && warnings) summary = `${warnings} incomplete/transient skipped-new records`;
      break;
    }
  }
  const summaries: Record<RunStatus, string> = { queued: 'Waiting for process start', running: 'Execution in progress',
    succeeded: 'Completed successfully', 'no-op': 'No changes needed', partial: 'Completed with issues', failed: 'Execution failed',
    interrupted: 'Execution interrupted', unknown: 'Outcome unavailable' };
  report.status = status;
  report.outcome = status === 'failed' || status === 'interrupted' ? 'failed'
    : status === 'partial' || pending ? 'warning' : status === 'succeeded' || status === 'no-op' ? 'healthy' : 'unknown';
  report.summary = summary ?? summaries[status];
  report.details = details;
  report.pendingRecovery = status === 'unknown' ? null : pending;
  report.warningCount = warnings;
  code ??= status === 'failed' || status === 'interrupted' ? 'AGENT_REPORTED_FAILURE' : null;
  report.errorCount = errors ?? (code ? 1 : status === 'succeeded' || status === 'no-op' ? 0 : null);
  report.error = code ? { code, message: report.summary } : null;
  report.errorLog = code || (report.errorCount ?? 0) > 0 || Object.keys(report.errorCodes).length ? 'available'
    : report.errorCount === 0 ? 'empty' : 'unavailable';
  report.artifacts.report = true;
  return report;
}

export function reportMarkdown(r: RunReport) {
  const weeklyBreakdown = r.agent === 'weekly' && (r.details.actualCreatedMaster !== undefined || r.details.expectedCreatedMaster !== undefined) ? [
    '',
    '## Weekly sync breakdown',
    '',
    `- Created: ${r.details.actualCreated ?? 0} / ${r.details.expectedCreated ?? 0} (master: ${r.details.actualCreatedMaster ?? 0} / ${r.details.expectedCreatedMaster ?? 0}, skipped_new: ${r.details.actualCreatedSkippedNew ?? 0} / ${r.details.expectedCreatedSkippedNew ?? 0})`,
    `- Updated: ${r.details.actualUpdated ?? 0} / ${r.details.expectedUpdated ?? 0}`,
  ] : [];
  const movementBreakdown = r.agent === 'movement' && r.details.exportedRecords !== undefined ? [
    '',
    '## Movement breakdown',
    '',
    `- Overall: ${r.details.totalVerifiedSuccessful ?? 0}/${r.details.exportedRecords ?? 0} successfully moved and verified (${r.details.verifiedSuccessPercentage ?? 0}%, ${r.details.totalUnresolved ?? 0} unresolved)`,
    ...(r.details.workflowAExported !== undefined
      ? [`- workflow_a: ${r.details.workflowAVerified ?? 0}/${r.details.workflowAExported} moved and verified (${r.details.workflowAUnresolved ?? 0} unresolved)`]
      : []),
    ...(r.details.workflowBExported !== undefined
      ? [`- workflow_b: ${r.details.workflowBVerified ?? 0}/${r.details.workflowBExported} moved and verified (${r.details.workflowBUnresolved ?? 0} unresolved)`]
      : []),
  ] : [];
  return [`# ${r.agentName}`, '', `Run ${r.runId}`, '', `Target: ${r.target}`, `Mode: ${r.mode}`, `Trigger: ${r.trigger}`,
    `Status: ${r.status}`, `Outcome: ${r.outcome}`, `Started (UTC): ${r.startedAt ?? 'unavailable'}`, `Finished (UTC): ${r.finishedAt ?? 'unavailable'}`,
    `Duration (ms): ${r.durationMs ?? 'unavailable'}`, '', r.summary, '',
    `Errors: ${r.errorCount ?? 'unavailable'}`, `Warnings: ${r.warningCount ?? 'unavailable'}`,
    `Pending recovery: ${r.pendingRecovery ?? 'unknown'}`, ...(r.sourceRunId ? [`Source run: ${r.sourceRunId}`] : []),
    ...weeklyBreakdown,
    ...movementBreakdown,
    '', '## Verification details', '', ...Object.entries(r.details).map(([key, value]) => `- ${key}: ${value}`), ''].join('\n');
}
export function reportErrors(r: RunReport) {
  const issues = Object.entries(r.errorCodes).map(([code, total]) => `${code} (${total})`);
  return [`Run ${r.runId}`, r.error ? `${r.error.code} — ${r.error.message}` : issues.length ? 'Reported issues'
    : r.errorLog === 'available' ? `${r.errorCount} errors reported. Individual diagnostics are unavailable.`
      : r.errorLog === 'empty' ? 'No errors reported.' : 'Error log unavailable for this run.', ...issues, ''].join('\n');
}

export function writeRunReport(directory: string, report: RunReport) {
  requireValue(safeId.test(report.runId), 'INVALID_RUN_ID');
  const dir = safeRuntimePath(directory, report.agent, report.target, report.mode, report.kind, report.runId);
  if (report.finishedAt) {
    atomicWriteFile(safeRuntimePath(dir, 'summary.md'), reportMarkdown(report));
    atomicWriteFile(safeRuntimePath(dir, 'errors.log'), reportErrors(report));
  }
  atomicWriteFile(safeRuntimePath(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
}

export function reconcileTrackedRuns(
  directory: string,
  agent: AgentId,
  target: Target,
  mode: RunMode,
  sourceRunId: string,
  domainReport: Record<string, any>,
) {
  if (!safeId.test(sourceRunId)) return 0;
  const runRoot = safeRuntimePath(directory, agent, target, mode, 'run');
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(runRoot, { withFileTypes: true });
  } catch {
    return 0;
  }
  let updated = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !safeId.test(entry.name)) continue;
    const reportPath = safeRuntimePath(runRoot, entry.name, 'report.json');
    let existing: RunReport;
    try {
      existing = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as RunReport;
    } catch {
      continue;
    }
    if (existing.sourceRunId !== sourceRunId) continue;
    normalizeResult(existing, domainReport);
    finishReport(existing, utc(domainReport.finishedAt) ?? new Date().toISOString());
    existing.heartbeatAt = existing.finishedAt;
    writeRunReport(directory, existing);
    updated++;
  }
  return updated;
}

export function finishReport(report: RunReport, now = new Date().toISOString()) {
  report.finishedAt = now;
  report.durationMs = report.startedAt ? Math.max(0, Date.parse(now) - Date.parse(report.startedAt)) : null;
}

export function failReport(report: RunReport, value: unknown) {
  const code = safeCode(value) ?? 'LOCAL_OPERATION_FAILED';
  report.status = 'failed';
  report.outcome = 'failed';
  report.summary = report.kind === 'watcher' ? 'Watcher failed to start or stopped with an error' : 'Execution failed before producing a domain report';
  report.error = { code, message: report.summary };
  report.errorCount = 1;
  report.errorLog = 'available';
  finishReport(report);
}

const progress = new AsyncLocalStorage<(stage: string) => void>();
export function reportStage(stage: string) { progress.getStore()?.(stage); }
const dashboardId = process.send && safeId.test(process.env.FANRYVAL_DASHBOARD_RUN_ID ?? '')
  ? process.env.FANRYVAL_DASHBOARD_RUN_ID : undefined;
let dashboardClaimed = false;

export async function trackRun<T extends object>(config: AgentConfig, scope: RunScope, execute: () => Promise<T>,
  kind: RunReport['kind'] = 'run', root = projectRoot): Promise<T> {
  const launchId = dashboardClaimed ? undefined : dashboardId;
  if (launchId) dashboardClaimed = true;
  const report = runReport(launchId ? { ...scope, trigger: 'dashboard' } : scope, launchId ?? newRunId(), kind);
  const directory = reportDirectory(config, root);
  report.owner = { host: os.hostname(), pid: process.pid };
  report.startedAt = new Date().toISOString();
  report.status = launchId ? 'queued' : 'running';
  report.summary = launchId ? 'Process awaiting launch authorization' : kind === 'watcher' ? 'Watcher active' : 'Execution in progress';
  const save = () => { report.heartbeatAt = new Date().toISOString(); writeRunReport(directory, report); };
  save();
  const timer = setInterval(() => { try { save(); } catch { /* Stale heartbeat will be visible to the dashboard. */ } }, 10_000).unref();
  try {
    if (launchId) {
      await waitForDashboard(launchId);
      report.status = 'running';
      report.summary = kind === 'watcher' ? 'Watcher active' : 'Execution in progress';
      save();
      if (process.connected) process.send?.({ event: 'started', runId: launchId }, () => {});
    }
    const result = await progress.run(stage => {
      if (!/^[a-zA-Z0-9 -]{1,48}$/.test(stage)) return;
      report.stage = stage;
      try { save(); } catch { /* Progress recording must be independent of the operation. */ }
    }, execute);
    if (kind === 'run') normalizeResult(report, result);
    else {
      report.status = 'succeeded';
      report.summary = 'Watcher stopped';
      report.artifacts.report = true;
    }
    finishReport(report);
    return result;
  } catch (error) {
    failReport(report, errorCode(error));
    throw error;
  } finally {
    clearInterval(timer);
    try { save(); } catch { process.stderr.write('{"code":"CONTROL_CENTER_REPORT_WRITE_FAILED"}\n'); }
  }
}

function waitForDashboard(runId: string) {
  return new Promise<void>((resolve, reject) => {
    const disconnected = () => {
      process.off('message', receive);
      process.off('disconnect', disconnected);
      reject(new AgentError('DASHBOARD_LAUNCH_CANCELLED'));
    };
    const receive = (message: unknown) => {
      if (message !== runId) return;
      process.off('disconnect', disconnected);
      process.off('message', receive);
      resolve();
    };
    if (!process.connected) { disconnected(); return; }
    process.once('disconnect', disconnected);
    process.on('message', receive);
    process.send?.({ event: 'registered', runId }, error => { if (error) disconnected(); });
  });
}

export type Liveness = 'active' | 'ended' | 'unknown';
export function ownerLiveness(owner: RunReport['owner'], heartbeat: string | null, now: number, freshMs = 45_000): Liveness {
  if (!owner || owner.host !== os.hostname() || !Number.isInteger(owner.pid) || owner.pid <= 0) return 'unknown';
  try { process.kill(owner.pid, 0); } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH' ? 'ended' : 'unknown';
  }
  const updated = heartbeat ? Date.parse(heartbeat) : NaN;
  return updated <= now && now - updated <= freshMs ? 'active' : 'unknown';
}
