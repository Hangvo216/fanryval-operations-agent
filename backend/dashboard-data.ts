import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig } from './config.ts';
import { projectRoot, storagePaths } from './config.ts';
import type {
  CheckpointDocument,
  CheckpointId,
  Counts,
  Mode,
  Target,
} from './checkpoint.ts';
import { CHECKPOINT_IDS } from './checkpoint.ts';
import { isoWeek, localTimestamp, weekPattern } from './week.ts';
import { safeCode } from './run-report.ts';
export { buildControlCenterSnapshot } from './control-center-data.ts';

export type DashboardOutcome = 'pass' | 'failed' | 'error';

export interface DashboardFilter {
  mode?: Mode | 'all';
  target?: Target | 'all';
  week?: string;
}

export interface DashboardRunItem {
  runLabel?: string;
  id: string;
  week: string;
  mode: Mode;
  target: Target;
  channel: string | null;
  rawStatus: string;
  outcome: DashboardOutcome;
  totalSteps: number;
  code: string | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  expected: Counts | null;
  actual: Counts | null;
  fileName: string;
}

export interface DashboardCheckpointEntry {
  id: CheckpointId;
  name: string;
  status: string;
  outcome: DashboardOutcome | 'pending';
  attempts: number;
  durationMs: number | null;
  error: string | null;
  detail: string | null;
}

export interface DashboardCheckpointSummary {
  runLabel?: string;
  batch: string | null;
  scopeKey: string;
  week: string;
  mode: Mode;
  target: Target;
  channel: string | null;
  status: string;
  updatedAt: string;
  checkpoints: DashboardCheckpointEntry[];
}

export interface DashboardWeekSummary {
  week: string;
  totalRuns: number;
  totalSteps: number;
  passRuns: number;
  failedRuns: number;
  errorRuns: number;
  passSteps: number;
  failedSteps: number;
  errorSteps: number;
  passRate: number;
  errorCodes: Array<{ code: string; count: number }>;
  runs: DashboardRunItem[];
  checkpoints: DashboardCheckpointSummary[];
}

export interface DashboardSnapshot {
  generatedAt: string;
  filters: {
    mode: Mode | 'all';
    target: Target | 'all';
    week: string | null;
  };
  totals: {
    weeks: number;
    totalRuns: number;
    totalSteps: number;
    passRuns: number;
    failedRuns: number;
    errorRuns: number;
    passSteps: number;
    failedSteps: number;
    errorSteps: number;
    passRate: number;
  };
  availableWeeks: string[];
  weeks: DashboardWeekSummary[];
}

/**
 * Classifies a run status and optional error code into pass, failed, or error.
 */
export function classifyRunOutcome(status: string, code: string | null): DashboardOutcome {
  if (status === 'completed') return 'pass';
  if (typeof code === 'string' && code.trim().length > 0) return 'error';
  return 'failed';
}

function classifyCheckpointOutcome(status: string, error: string | null): DashboardOutcome | 'pending' {
  if (status === 'completed' || status === 'skipped') return 'pass';
  if (status === 'failed') {
    return typeof error === 'string' && error.trim().length > 0 ? 'error' : 'failed';
  }
  return 'pending';
}

function deriveIsoWeek(rawWeek: unknown, startedAt: string): string {
  if (typeof rawWeek === 'string' && weekPattern.test(rawWeek)) return rawWeek;
  const parsed = new Date(startedAt);
  if (!Number.isNaN(parsed.getTime())) return isoWeek(parsed);
  return 'unknown';
}

function computeDurationMs(startedAt: string, finishedAt: string | null): number | null {
  if (!finishedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, end - start);
}

function safeReadJson(filePath: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function readRunLogs(logDirectory: string): DashboardRunItem[] {
  if (!fs.existsSync(logDirectory)) return [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(logDirectory, { withFileTypes: true });
  } catch {
    return [];
  }

  const runs: DashboardRunItem[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/^autonomous_(normal|test)_.+\.json$/.test(entry.name)) continue;
    const data = safeReadJson(path.join(logDirectory, entry.name));
    if (!data) continue;

    const mode: Mode = data.mode === 'test' ? 'test' : data.mode === 'normal' ? 'normal' : 'normal';
    const target: Target = data.target === 'production' || data.target === 'local' || data.target === 'local-test'
      ? data.target
      : 'local';
    const rawStatus = typeof data.status === 'string' ? data.status : 'failed';
    const code = safeCode(data.code);
    const startedAt = typeof data.startedAt === 'string' ? data.startedAt : localTimestamp(0);
    const finishedAt = typeof data.finishedAt === 'string' ? data.finishedAt : null;
    const totalSteps = typeof data.totalSteps === 'number' && Number.isFinite(data.totalSteps) && data.totalSteps >= 0
      ? Math.trunc(data.totalSteps)
      : 0;

    runs.push({
      ...(typeof data.runLabel === 'string' ? { runLabel: data.runLabel } : {}),
      id: typeof data.id === 'string' ? data.id : entry.name.replace(/\.json$/, ''),
      week: deriveIsoWeek(data.week, startedAt),
      mode,
      target,
      channel: typeof data.channel === 'string' && data.channel.length > 0 ? data.channel : null,
      rawStatus,
      outcome: classifyRunOutcome(rawStatus, code),
      totalSteps,
      code,
      startedAt,
      finishedAt,
      durationMs: computeDurationMs(startedAt, finishedAt),
      expected: isCounts(data.expected) ? data.expected : null,
      actual: isCounts(data.actual) ? data.actual : null,
      fileName: entry.name,
    });
  }

  runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  return runs;
}

function isCounts(value: unknown): value is Counts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.created === 'number' && typeof candidate.updated === 'number';
}

function readCheckpoints(stateDirectory: string): DashboardCheckpointSummary[] {
  const agentDir = path.join(stateDirectory, 'weekly_sync_agent');
  if (!fs.existsSync(agentDir)) return [];

  const summaries: DashboardCheckpointSummary[] = [];
  let weekDirs: fs.Dirent[];
  try {
    weekDirs = fs.readdirSync(agentDir, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const weekDir of weekDirs) {
    if (!weekDir.isDirectory()) continue;
    const weekPath = path.join(agentDir, weekDir.name);
    let scopeDirs: fs.Dirent[];
    try {
      scopeDirs = fs.readdirSync(weekPath, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const scopeDir of scopeDirs) {
      if (!scopeDir.isDirectory()) continue;
      const cpPath = path.join(weekPath, scopeDir.name, 'checkpoint.json');
      if (!fs.existsSync(cpPath)) continue;
      const doc = safeReadJson(cpPath) as unknown as CheckpointDocument | null;
      if (!doc || typeof doc !== 'object' || !doc.checkpoints) continue;

      const checkpoints: DashboardCheckpointEntry[] = CHECKPOINT_IDS.map(id => {
        const entry = doc.checkpoints[id];
        return {
          id,
          name: entry?.name ?? id,
          status: entry?.status ?? 'pending',
          outcome: classifyCheckpointOutcome(entry?.status ?? 'pending', entry?.error ?? null),
          attempts: typeof entry?.attempts === 'number' ? entry.attempts : 0,
          durationMs: typeof entry?.durationMs === 'number' ? entry.durationMs : null,
          error: safeCode(entry?.error),
          detail: typeof entry?.detail === 'string'
            && /^(?:Bypassed in test mode|Bypassed via --skip-sync|(?:Prepared|Matched) created=\d+, updated=\d+|Reconciled prior committed import via readback|Database import committed|Summary recorded and report finalized|(?:Dispatched|Verified sync|Adopted [a-z_-]+ sync) [\w.+-]{1,120})$/.test(entry.detail)
            ? entry.detail : null,
        };
      });

      summaries.push({
        ...(typeof doc.runLabel === 'string' ? { runLabel: doc.runLabel } : {}),
        batch: typeof doc.batch === 'string' ? doc.batch : null,
        scopeKey: typeof doc.scopeKey === 'string' ? doc.scopeKey : scopeDir.name,
        week: typeof doc.week === 'string' ? doc.week : weekDir.name,
        mode: doc.mode === 'test' ? 'test' : 'normal',
        target: doc.target === 'production' || doc.target === 'local' || doc.target === 'local-test'
          ? doc.target
          : 'local',
        channel: typeof doc.channel === 'string' ? doc.channel : null,
        status: typeof doc.status === 'string' ? doc.status : 'pending',
        updatedAt: typeof doc.updatedAt === 'string' ? doc.updatedAt : '',
        checkpoints,
      });
    }
  }

  return summaries;
}

function roundRate(pass: number, total: number): number {
  if (total === 0) return 0;
  return Math.round((pass / total) * 1000) / 10;
}

/**
 * Aggregates weekly step runs and checkpoint states for the operations dashboard.
 */
export function buildDashboardSnapshot(
  config: AgentConfig,
  filter: DashboardFilter = {},
  root = projectRoot,
): DashboardSnapshot {
  const paths = storagePaths(config, root);
  const modeFilter = filter.mode && filter.mode !== 'all' ? filter.mode : 'all';
  const targetFilter = filter.target && filter.target !== 'all' ? filter.target : 'all';
  const weekFilter = filter.week && filter.week.trim().length > 0 ? filter.week.trim() : null;

  const allRuns = readRunLogs(paths.logDirectory);
  const allCheckpoints = readCheckpoints(paths.stateDirectory);

  const matchesScope = (item: { mode: Mode; target: Target }) =>
    (modeFilter === 'all' || item.mode === modeFilter)
    && (targetFilter === 'all' || item.target === targetFilter);

  const scopedRuns = allRuns.filter(matchesScope);
  const scopedCheckpoints = allCheckpoints.filter(matchesScope);

  const availableWeekSet = new Set<string>();
  for (const run of scopedRuns) availableWeekSet.add(run.week);
  for (const cp of scopedCheckpoints) availableWeekSet.add(cp.week);
  const availableWeeks = [...availableWeekSet].sort((a, b) => b.localeCompare(a));

  const weekMap = new Map<string, { runs: DashboardRunItem[]; checkpoints: DashboardCheckpointSummary[] }>();
  const ensureWeek = (week: string) => {
    let bucket = weekMap.get(week);
    if (!bucket) {
      bucket = { runs: [], checkpoints: [] };
      weekMap.set(week, bucket);
    }
    return bucket;
  };

  for (const run of scopedRuns) {
    if (weekFilter && run.week !== weekFilter) continue;
    ensureWeek(run.week).runs.push(run);
  }
  for (const cp of scopedCheckpoints) {
    if (weekFilter && cp.week !== weekFilter) continue;
    ensureWeek(cp.week).checkpoints.push(cp);
  }

  const weeks: DashboardWeekSummary[] = [...weekMap.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([week, bucket]) => {
      let totalSteps = 0;
      let passRuns = 0;
      let failedRuns = 0;
      let errorRuns = 0;
      let passSteps = 0;
      let failedSteps = 0;
      let errorSteps = 0;
      const errorCounts = new Map<string, number>();

      for (const run of bucket.runs) {
        totalSteps += run.totalSteps;
        if (run.outcome === 'pass') {
          passRuns++;
          passSteps += run.totalSteps;
        } else if (run.outcome === 'error') {
          errorRuns++;
          errorSteps += run.totalSteps;
          if (run.code) errorCounts.set(run.code, (errorCounts.get(run.code) ?? 0) + 1);
        } else {
          failedRuns++;
          failedSteps += run.totalSteps;
        }
      }

      const errorCodes = [...errorCounts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([code, count]) => ({ code, count }));

      return {
        week,
        totalRuns: bucket.runs.length,
        totalSteps,
        passRuns,
        failedRuns,
        errorRuns,
        passSteps,
        failedSteps,
        errorSteps,
        passRate: roundRate(passRuns, bucket.runs.length),
        errorCodes,
        runs: bucket.runs,
        checkpoints: bucket.checkpoints,
      };
    });

  const totals = weeks.reduce(
    (acc, w) => {
      acc.totalRuns += w.totalRuns;
      acc.totalSteps += w.totalSteps;
      acc.passRuns += w.passRuns;
      acc.failedRuns += w.failedRuns;
      acc.errorRuns += w.errorRuns;
      acc.passSteps += w.passSteps;
      acc.failedSteps += w.failedSteps;
      acc.errorSteps += w.errorSteps;
      return acc;
    },
    {
      weeks: weeks.length,
      totalRuns: 0,
      totalSteps: 0,
      passRuns: 0,
      failedRuns: 0,
      errorRuns: 0,
      passSteps: 0,
      failedSteps: 0,
      errorSteps: 0,
      passRate: 0,
    },
  );
  totals.passRate = roundRate(totals.passRuns, totals.totalRuns);

  return {
    generatedAt: localTimestamp(),
    filters: {
      mode: modeFilter,
      target: targetFilter,
      week: weekFilter,
    },
    totals,
    availableWeeks,
    weeks,
  };
}
