import fs from 'node:fs';
import path from 'node:path';
import type { Target } from './checkpoint.ts';
import { projectRoot, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';
import { getPulseStatus, pulseScope } from './pulse-agent.ts';
import { weeklyCalendar } from './scheduling.ts';
import { agents, count, finishReport, modes, normalizeResult, ownerLiveness, reportDirectory, runReport, safeCode, safeId, safeRuntimePath, targets, utc } from './run-report.ts';
import type { AgentId, RunMode, RunReport } from './run-report.ts';
import { uuid } from './quiz-management-model.ts';

export function entries(dir: string) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}

export function readJson(dir: string, name: string): Record<string, any> | null {
  const file = safeRuntimePath(dir, name);
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 24 * 1024 * 1024) return null;
    const data = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export function readNewRun(dir: string, agent: AgentId, target: Target, mode: RunMode, kind: RunReport['kind'], id: string) {
  const raw = readJson(safeRuntimePath(dir, agent, target, mode, kind, id), 'report.json');
  if (!raw || raw.version !== 1 || raw.agent !== agent || raw.runId !== id || raw.target !== target
    || raw.mode !== mode || raw.kind !== kind
    || !['queued', 'running', 'succeeded', 'no-op', 'partial', 'failed', 'interrupted', 'unknown'].includes(raw.status)
    || !raw.artifacts || !raw.details || !raw.errorCodes) return null;
  return raw as RunReport;
}

function legacyReport(agent: AgentId, target: Target, raw: Record<string, any>, forcedId?: string) {
  if (raw.target !== target) return null;
  const mode: RunMode | null = agent === 'weekly' ? raw.mode === 'normal' ? 'live' : raw.mode === 'test' ? 'test' : null
    : raw.dryRun === true ? 'dry-run' : raw.dryRun === false ? 'live' : null;
  const id = forcedId ?? raw.id ?? raw.executionId ?? raw.runId;
  if (!mode || typeof id !== 'string' || !safeId.test(id)) return null;
  const report = normalizeResult(runReport({ agent, target, mode, trigger: 'unknown' }, id), raw);
  report.startedAt = utc(raw.startedAt);
  const end = utc(raw.finishedAt);
  if (end) finishReport(report, end);
  return report;
}

function qaReport(record: Record<string, any>, raw: Record<string, any> | null): RunReport | null {
  const id = record.run_id;
  if (typeof id !== 'string' || !safeId.test(id)) return null;
  if (raw && (raw.schema_version !== 1 || raw.run_id !== id)) raw = null;
  const report = runReport({ agent: 'qa', target: 'local', mode: 'live', trigger: 'unknown' }, id);
  report.startedAt = utc(record.started_at);
  const finished = utc(record.finished_at ?? raw?.finished_at);
  if (finished) finishReport(report, finished);
  const status = record.status;
  report.status = status === 'completed' ? 'succeeded' : status === 'partial' || status === 'blocked' ? 'partial'
    : status === 'failed' || status === 'reconciliation_required' ? 'failed' : status === 'in_progress' ? 'running' : 'unknown';
  report.outcome = report.status === 'succeeded' ? 'healthy' : report.status === 'partial' ? 'warning'
    : report.status === 'failed' ? 'failed' : 'unknown';
  report.summary = status === 'completed' ? 'QA investigation completed' : status === 'partial' ? 'QA investigation needs review'
    : status === 'blocked' ? 'QA investigation blocked' : status === 'reconciliation_required' ? 'QA workspace reconciliation required'
      : status === 'failed' ? 'QA investigation failed' : status === 'in_progress' ? 'QA investigation in progress' : 'Outcome unavailable';
  report.pendingRecovery = status === 'reconciliation_required';
  report.sourceRunId = typeof record.source_run_id === 'string' && safeId.test(record.source_run_id) ? record.source_run_id : null;
  const observed = (key: string, value: unknown) => { const n = count(value); if (n !== null) report.details[key] = n; };
  observed('cases', raw?.cases?.length);
  observed('deferredItems', raw?.deferred_items?.length);
  observed('unprocessedCases', raw?.unprocessed_case_ids?.length);
  observed('providerErrors', raw?.provider_errors?.length);
  const deferred = count(raw?.deferred_items?.length);
  if (deferred && report.status === 'partial') report.summary = `${deferred} QA cases deferred for review`;
  report.warningCount = deferred;
  const providerErrors = count(raw?.provider_errors?.length);
  report.errorCount = report.status === 'failed' ? Math.max(1, providerErrors ?? 0)
    : providerErrors ?? (report.status === 'succeeded' ? 0 : null);
  for (const error of Array.isArray(raw?.provider_errors) ? raw.provider_errors : []) {
    const code = safeCode(error?.code);
    if (code) report.errorCodes[code] = (report.errorCodes[code] ?? 0) + 1;
  }
  if (report.status === 'failed') report.error = { code: status === 'reconciliation_required' ? 'QA_RECONCILIATION_REQUIRED' : 'QA_RUN_FAILED', message: report.summary };
  report.errorLog = report.error || Object.keys(report.errorCodes).length ? 'available' : report.errorCount === 0 ? 'empty' : 'unavailable';
  report.artifacts.report = raw !== null;
  return report;
}

export function nativeLock(dir: string, name: string, now = Date.now()) {
  const file = safeRuntimePath(dir, name);
  if (!fs.existsSync(file)) return null;
  const lock = readJson(dir, name);
  const heartbeatAt = utc(lock?.updatedAt ?? lock?.acquiredAt);
  return { liveness: ownerLiveness(lock ? { pid: lock.pid, host: lock.host } : null, heartbeatAt, now),
    startedAt: utc(lock?.acquiredAt), heartbeatAt, runId: typeof lock?.runId === 'string' && safeId.test(lock.runId) ? lock.runId : null };
}

function hasActiveTrackedRun(dir: string, agent: AgentId, target: Target, now: number) {
  for (const mode of modes) {
    for (const kind of ['run', 'watcher'] as const) {
      const names = entries(safeRuntimePath(dir, agent, target, mode, kind)).filter(e => e.isDirectory() && safeId.test(e.name))
        .map(e => e.name).sort().reverse().slice(0, 5);
      for (const id of names) {
        const report = readNewRun(dir, agent, target, mode, kind, id);
        if (report && report.status === 'running' && ownerLiveness(report.owner, report.heartbeatAt, now) === 'active') return true;
      }
    }
  }
  return false;
}

function sources(config: AgentConfig, agent: AgentId, target: Target, root: string, now: number) {
  const { stateDirectory, logDirectory } = storagePaths(config, root);
  const reports: RunReport[] = [];
  const locks: NonNullable<ReturnType<typeof nativeLock>>[] = [];
  let pending = false;
  let ambiguousOwner = false;
  const add = (raw: Record<string, any> | null) => {
    const report = raw && legacyReport(agent, target, raw);
    if (report && report.status !== 'unknown') reports.push(report);
  };
  const addLock = (dir: string, name: string) => {
    const lock = nativeLock(dir, name, now);
    if (lock) locks.push(lock);
    return lock;
  };
  if (agent === 'weekly') {
    const weekly = safeRuntimePath(stateDirectory, 'weekly_sync_agent');
    const childRuns = new Set<string>();
    for (const entry of entries(weekly).filter(e => e.isDirectory())) {
      const week = safeRuntimePath(weekly, entry.name);
      for (const folder of entries(week).filter(e => e.isDirectory() && (e.name.startsWith(`normal__${target}__`) || e.name.startsWith(`test__${target}__`)))) {
        const dir = safeRuntimePath(week, folder.name);
        const lock = addLock(dir, 'lock.json');
        const pipeline = readJson(dir, 'pipeline.json');
        add(pipeline);
        if (Array.isArray(pipeline?.batches)) {
          for (const batch of pipeline.batches) if (typeof batch?.id === 'string') childRuns.add(batch.id);
        }
        if (pipeline?.status === 'in_progress' && lock?.liveness === 'ended') {
          const interrupted = legacyReport(agent, target, pipeline);
          if (interrupted) reports.push(interruptedReport(interrupted));
        }
      }
    }
    for (const file of entries(logDirectory).filter(e => e.isFile() && /^autonomous_(normal|test)_.+\.json$/.test(e.name))) {
      const raw = readJson(logDirectory, file.name);
      // Per-batch logs belong in the weekly drill-down, not top-level weekly run history.
      if (raw && !raw.batch && !childRuns.has(raw.id)) add(raw);
    }
    ambiguousOwner = fs.existsSync(path.join(config.sync.checkout, 'weekly_sync_state', 'weekly_sync.lock'));
  } else if (agent === 'movement') {
    const state = safeRuntimePath(stateDirectory, 'moving_master_skipped_new_agent');
    const executions = safeRuntimePath(state, 'executions');
    const scopedExecutions = new Set<string>();
    for (const e of entries(executions).filter(e => e.isDirectory() && safeId.test(e.name))) {
      const dir = safeRuntimePath(executions, e.name);
      const cp = readJson(dir, 'checkpoint.json');
      if (cp?.target !== target) continue;
      if (cp.dryRun === false) scopedExecutions.add(e.name);
      const lock = addLock(dir, 'execution.lock.json');
      const report = readJson(dir, 'verification_report.json');
      add(report);
      if (cp.overallStatus === 'RUNNING' && lock?.liveness === 'ended') {
        const interrupted = legacyReport(agent, target, cp, `${e.name.slice(0, 114)}-interrupted`);
        if (interrupted) reports.push(interruptedReport(interrupted));
      }
    }
    for (const file of entries(logDirectory).filter(e => e.isFile() && /^moving_master_skipped_new_.+\.json$/.test(e.name))) {
      add(readJson(logDirectory, file.name));
    }
    const ledger = readJson(state, 'unresolved_records.json');
    pending = Array.isArray(ledger?.entries) && ledger.entries.some(entry => scopedExecutions.has(entry?.executionId));
    const global = nativeLock(state, 'agent.lock.json', now);
    ambiguousOwner = Boolean(global && global.liveness !== 'ended' && !locks.some(lock => lock.liveness === 'active'));
  } else if (agent === 'pulse') {
    let scope: ReturnType<typeof pulseScope> | undefined;
    try { scope = pulseScope(config, target, root); }
    catch { /* Historical target folders still carry explicit target evidence. */ }
    const pulseLogs = safeRuntimePath(logDirectory, 'pulse_import_agent');
    const pulseState = safeRuntimePath(stateDirectory, 'pulse_import_agent');
    const isTarget = (name: string) => new RegExp(`^${target}-[a-f0-9]{16}$`).test(name);
    for (const dir of entries(pulseLogs).filter(e => e.isDirectory() && isTarget(e.name))) {
      const folder = safeRuntimePath(pulseLogs, dir.name);
      for (const file of entries(folder).filter(e => e.isFile() && e.name.endsWith('.json'))) add(readJson(folder, file.name));
    }
    for (const dir of entries(pulseState).filter(e => e.isDirectory() && isTarget(e.name))) {
      const lock = addLock(safeRuntimePath(pulseState, dir.name), 'run.lock.json');
      if (lock?.liveness !== 'ended' || !lock.runId || reports.some(report => report.runId === lock.runId)) continue;
      const events = safeRuntimePath(pulseLogs, dir.name, `${lock.runId}.jsonl`);
      try {
        const fd = fs.openSync(events, 'r');
        let first: string;
        try {
          const buffer = Buffer.alloc(4096);
          first = buffer.subarray(0, fs.readSync(fd, buffer)).toString('utf8').split('\n', 1)[0]!;
        } finally { fs.closeSync(fd); }
        const event = JSON.parse(first);
        if (event.event !== 'run-started' || event.target !== target || event.runId !== lock.runId || typeof event.dryRun !== 'boolean') continue;
        const report = runReport({ agent, target, mode: event.dryRun ? 'dry-run' : 'live', trigger: 'unknown' }, lock.runId);
        report.startedAt = utc(event.at);
        reports.push(interruptedReport(report));
      } catch (error) { if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    if (scope) {
      const status = getPulseStatus(config, target, root);
      pending = status.pending.length > 0 || status.pendingMoves.length > 0;
    }
  } else if (agent === 'quiz') {
    const state = safeRuntimePath(stateDirectory, 'quiz_management_agent', target);
    const history = safeRuntimePath(state, 'history');
    const batches = entries(history).filter(entry => entry.isDirectory() && uuid.test(entry.name));
    const importIds = new Set(batches.map(entry => entry.name));
    for (const { name: id } of batches) {
      const raw = readJson(safeRuntimePath(history, id), 'final.json');
      if (!raw) {
        pending = true;
        continue;
      }
      if (raw.batchId !== id || raw.target !== target || raw.schemaVersion !== 1) continue;
      const report = normalizeResult(runReport({ agent, target, mode: 'live', trigger: 'unknown' }, id), raw);
      report.startedAt = utc(raw.startAt);
      const end = utc(raw.endAt);
      if (end) finishReport(report, end);
      reports.push(report);
    }
    const auditDir = safeRuntimePath(state, 'reports');
    for (const entry of entries(auditDir)) {
      const id = entry.name.slice(0, -5);
      if (!entry.isFile() || !entry.name.endsWith('.json') || !uuid.test(id) || importIds.has(id)) continue;
      const raw = readJson(auditDir, entry.name);
      const end = utc(raw?.reconciledAt);
      if (raw?.id !== id || raw.target !== target || raw.schemaVersion !== 1 || !end) continue;
      const report = normalizeResult(runReport({ agent, target, mode: 'dry-run', trigger: 'unknown' }, id),
        { state: 'reconciled', counts: raw.counts });
      finishReport(report, end);
      reports.push(report);
    }
    addLock(state, 'run.lock.json');
  } else if (agent === 'marketing') {
    const state = safeRuntimePath(stateDirectory, 'marketing_agent');
    // The journal may contain a lease token and private data. Only its presence is observed.
    pending = fs.existsSync(safeRuntimePath(state, 'journal.json'));
    ambiguousOwner = fs.existsSync(safeRuntimePath(state, 'worker.lock'));
  } else if (agent === 'qa' && target === 'local') {
    const state = safeRuntimePath(stateDirectory, 'qa_agent');
    const logs = safeRuntimePath(logDirectory, 'qa_agent');
    const ledger = readJson(state, 'ledger.json');
    const runs = Array.isArray(ledger?.runs) ? ledger.runs : [];
    for (const record of runs) {
      if (typeof record?.run_id !== 'string' || !safeId.test(record.run_id)) continue;
      const report = qaReport(record, readJson(logs, `${record.run_id}.json`));
      if (report) reports.push(report);
    }
    const lock = addLock(state, 'run.lock.json');
    for (const unfinished of reports.filter(report => report.status === 'running')) {
      if (!lock || lock.runId !== unfinished.runId || lock.liveness === 'ended') reports.push(interruptedReport(unfinished));
    }
    pending = runs.some(record => record?.status === 'reconciliation_required');
  } else if (agent === 'skippedNewAutoReview') {
    const state = safeRuntimePath(stateDirectory, 'skipped_new_auto_review_agent');
    const lock = nativeLock(state, 'run.lock', now);
    if (lock && lock.liveness !== 'ended') {
      if (lock.liveness === 'unknown') {
        ambiguousOwner = true;
      } else {
        const status = readJson(state, 'status.json');
        const dir = reportDirectory(config, root);
        if (status?.target === target || hasActiveTrackedRun(dir, agent, target, now)) locks.push(lock);
        else {
          const ownedElsewhere = targets.some(t => t !== target && (status?.target === t || hasActiveTrackedRun(dir, agent, t, now)));
          if (!ownedElsewhere) ambiguousOwner = true;
        }
      }
    }
  }
  return { reports, locks, pending, ambiguousOwner };
}

function interruptedReport(report: RunReport): RunReport {
  return { ...report, status: 'interrupted', outcome: 'failed', summary: 'Execution owner exited before reporting a result', pendingRecovery: true,
    error: { code: 'EXECUTION_INTERRUPTED', message: 'Execution owner exited before reporting a result' }, errorCount: 1, errorLog: 'available' };
}

const runTime = (report: RunReport) => report.finishedAt ?? report.startedAt ?? '';

function observedReport(report: RunReport, now: number) {
  return ['queued', 'running'].includes(report.status) && ownerLiveness(report.owner, report.heartbeatAt, now) === 'ended'
    ? interruptedReport(report) : report;
}

function reconcileStaleTracked(tracked: RunReport, legacy: RunReport): RunReport {
  return {
    ...tracked,
    finishedAt: legacy.finishedAt,
    durationMs: legacy.durationMs,
    status: legacy.status,
    outcome: legacy.outcome,
    summary: legacy.summary,
    errorCount: legacy.errorCount,
    warningCount: legacy.warningCount,
    error: legacy.error,
    errorCodes: legacy.errorCodes,
    errorLog: legacy.errorLog,
    pendingRecovery: legacy.pendingRecovery,
    details: legacy.details,
    artifacts: legacy.artifacts,
  };
}

function enrichWeeklyTracked(tracked: RunReport, legacy: RunReport): RunReport {
  const needsSummary = !/^\d{4}-W\d{2}/.test(tracked.summary) && /^\d{4}-W\d{2}/.test(legacy.summary);
  const needsDetails = tracked.details.actualCreatedMaster === undefined && legacy.details.actualCreatedMaster !== undefined;
  if (!needsSummary && !needsDetails) return tracked;
  return {
    ...tracked,
    ...(needsSummary ? { summary: legacy.summary } : {}),
    details: { ...legacy.details, ...tracked.details },
  };
}

export function agentHistory(config: AgentConfig, agent: AgentId, target: Target, root = projectRoot, now = Date.now(),
  selection: { mode?: RunMode; limit?: number } = {}) {
  const dir = reportDirectory(config, root);
  const tracked: RunReport[] = [];
  for (const mode of selection.mode ? [selection.mode] : modes) {
    for (const kind of ['run', 'watcher'] as const) {
      const names = entries(safeRuntimePath(dir, agent, target, mode, kind)).filter(e => e.isDirectory() && safeId.test(e.name))
        .map(e => e.name).sort().reverse().slice(0, selection.limit ?? 25);
      for (const id of names) {
        const report = readNewRun(dir, agent, target, mode, kind, id);
        if (report) tracked.push(report);
      }
    }
  }
  const legacy = sources(config, agent, target, root, now);
  const unique = new Map<string, RunReport>();
  for (const report of legacy.reports) unique.set(`${report.mode}/${report.runId}`, report);
  for (const report of tracked) {
    let observed = observedReport(report, now);
    if (report.sourceRunId) {
      const legacyKey = `${report.mode}/${report.sourceRunId}`;
      const legacyReport = unique.get(legacyKey);
      if (agent === 'movement' && legacyReport && runTime(legacyReport) > runTime(observed)) {
        observed = reconcileStaleTracked(observed, legacyReport);
      } else if (agent === 'weekly' && legacyReport) {
        observed = enrichWeeklyTracked(observed, legacyReport);
      }
      if (agent === 'movement' || report.status !== 'no-op') unique.delete(legacyKey);
    }
    unique.set(`${observed.mode}/${observed.runId}`, observed);
  }
  return { ...legacy, tracked, reports: [...unique.values()].sort((a, b) => runTime(b).localeCompare(runTime(a))) };
}

export function findReport(config: AgentConfig, agent: AgentId, target: Target, mode: RunMode, id: string, root = projectRoot, now = Date.now()) {
  const dir = reportDirectory(config, root);
  const tracked = readNewRun(dir, agent, target, mode, 'run', id) ?? readNewRun(dir, agent, target, mode, 'watcher', id);
  if (tracked) {
    const observed = observedReport(tracked, now);
    if (observed.sourceRunId && (agent === 'movement' || agent === 'weekly')) {
      const legacy = sources(config, agent, target, root, now).reports.find(r => r.mode === mode && r.runId === observed.sourceRunId);
      if (agent === 'movement' && legacy && runTime(legacy) > runTime(observed)) return reconcileStaleTracked(observed, legacy);
      if (agent === 'weekly' && legacy) return enrichWeeklyTracked(observed, legacy);
    }
    return observed;
  }
  return sources(config, agent, target, root, now).reports.find(r => r.mode === mode && r.runId === id);
}

export function supportsTarget(agent: AgentId, target: Target) {
  return agent !== 'qa' || target === 'local';
}

function overdueFor(config: AgentConfig, agent: AgentId, runs: RunReport[], now: number) {
  // A calendar or interval can be configured without assigning it to a target.
  // The foreground watcher is the existing source of that target assignment.
  const watchers = runs.filter(r => r.kind === 'watcher' && r.mode === 'live' && r.startedAt);
  if (!watchers.length) return null;
  const firstWatch = Math.min(...watchers.map(r => Date.parse(r.startedAt!)));
  const lastAttempt = Math.max(firstWatch, ...runs.filter(r => r.kind === 'run' && r.mode === 'live' && r.startedAt)
    .map(r => Date.parse(r.startedAt!)));
  if (agent === 'weekly' && config.scheduling.enabled) {
    const slot = weeklyCalendar(config.scheduling, now)?.previous;
    const due = slot?.at ? Date.parse(slot.at) : NaN;
    if (due >= firstWatch && due > lastAttempt && now >= due + 60_000) return slot!.at;
  }
  const pulse = config.pulseImport?.scheduling;
  if (agent === 'pulse' && pulse?.enabled) {
    const interval = pulse.intervalSeconds * 1_000;
    if (now >= lastAttempt + 2 * interval) return new Date(lastAttempt + interval).toISOString();
  }
  return null;
}

type Health = 'failed' | 'warning' | 'overdue' | 'unknown' | 'healthy';
export function summarizeAgent(config: AgentConfig, agent: AgentId, target: Target, root = projectRoot, now = Date.now()) {
  const base = { agent, name: agents[agent], supported: supportsTarget(agent, target) };
  const unavailable = { ...base, health: 'unknown' as Health, state: 'unknown', watcher: false, current: null,
    latest: null, overdue: null, pendingRecovery: false, executionIssue: null, issue: 'Run history or runtime state is inaccessible' };
  if (!base.supported) return { ...unavailable, issue: agent === 'qa' ? 'QA runs in a local workspace; select Local' : 'Target is unsupported' };
  try {
    const data = agentHistory(config, agent, target, root, now);
    const latest = data.reports.find(r => r.kind === 'run' && (r.mode === 'live' || agent === 'quiz' || agent === 'fanCard')
      && !['queued', 'running'].includes(r.status)) ?? null;
    const active = data.tracked.filter(r => r.status === 'running' && ownerLiveness(r.owner, r.heartbeatAt, now) === 'active');
    const activeRun = active.find(r => r.kind === 'run');
    const native = data.locks.find(lock => lock.liveness === 'active');
    const uncertain = data.ambiguousOwner || data.locks.some(lock => lock.liveness === 'unknown')
      || data.tracked.some(r => r.status === 'running' && ownerLiveness(r.owner, r.heartbeatAt, now) === 'unknown');
    const current = activeRun ? { runId: activeRun.runId, startedAt: activeRun.startedAt, stage: activeRun.stage, mode: activeRun.mode }
      : native ? { runId: null, startedAt: native.startedAt, stage: null, mode: null } : null;
    const overdue = overdueFor(config, agent, data.reports, now);
    const pendingRecovery = (!current && data.pending) || latest?.pendingRecovery === true;
    const health: Health = latest?.outcome === 'failed' ? 'failed' : overdue ? 'overdue'
      : pendingRecovery ? 'warning' : latest?.outcome ?? 'unknown';
    return { ...base, health, state: current ? 'running' : uncertain ? 'unknown' : 'not-running',
      watcher: active.some(r => r.kind === 'watcher'), current, latest, overdue, pendingRecovery,
      executionIssue: !current && uncertain ? 'Process ownership or heartbeat unverified' : null, issue: null };
  } catch { return unavailable; }
}

export function buildControlCenterSnapshot(config: AgentConfig, target: Target, root = projectRoot, now = Date.now()) {
  const order: Record<Health, number> = { failed: 0, warning: 1, overdue: 1, unknown: 2, healthy: 3 };
  const rows = (Object.keys(agents) as AgentId[])
    .filter(agent => supportsTarget(agent, target))
    .map(agent => summarizeAgent(config, agent, target, root, now))
    .sort((a, b) => order[a.health] - order[b.health]);
  const totals = { total: rows.length, healthy: 0, warning: 0, failed: 0, unknown: 0, running: 0 };
  for (const row of rows) {
    totals[row.health === 'overdue' ? 'warning' : row.health]++;
    if (row.state === 'running') totals.running++;
  }
  const fanCardTarget = config.fanCard?.[target];
  return { target, refreshedAt: new Date(now).toISOString(), totals, agents: rows,
    ...(fanCardTarget ? { fanCardReviewUrl: fanCardTarget.reviewOrigin + '/admin/review-cutout' } : {}) };
}
