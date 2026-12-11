import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config.ts';
import { AgentError, projectRoot, storagePaths, requireValue } from './config.ts';
import { isoWeek, localTimestamp } from './week.ts';

export type CheckpointId = 'CP-01' | 'CP-02' | 'CP-03' | 'CP-04' | 'CP-05' | 'CP-06';
export type CheckpointStatus = 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped';
export type FromStep = 'prepare' | 'execute' | 'readback';
export type CreatedBySource = { master: number; skipped_new: number };
export type Counts = { created: number; updated: number; createdBySource?: CreatedBySource };

export function formatCounts(counts: Counts | null | undefined): string {
  if (!counts) return 'none';
  const bySource = counts.createdBySource
    ? ` (master=${counts.createdBySource.master}, skipped_new=${counts.createdBySource.skipped_new})`
    : '';
  return `created=${counts.created}${bySource}, updated=${counts.updated}`;
}
export type Selection = { master?: string | string[]; skipped?: string | string[] };
export type Target = 'local-test' | 'local' | 'production';
export type Mode = 'normal' | 'test';

export interface ScopeInput {
  runLabel?: string;
  mode: Mode;
  target: Target;
  channel?: string;
  batch?: string;
  selection?: Selection;
  week?: string;
}

export interface CheckpointEntry {
  id: CheckpointId;
  name: string;
  status: CheckpointStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  attempts: number;
  reconciled: boolean;
  error: string | null;
  detail: string | null;
}

export interface ArtifactMeta {
  path: string;
  sha256: string;
  bytes: number;
  savedAt: string;
}

export interface CommittedImportRecord {
  executionId: string;
  committedAt: string;
  expected: Counts | null;
  reconciled: boolean;
}

export interface ExecutionHistoryEntry {
  executionId: string;
  action: 'run' | 'resume' | 'from' | 'restart';
  status: string;
  code: string | null;
  startedAt: string;
  finishedAt: string | null;
  resumedFrom: CheckpointId | null;
}

export interface CheckpointDocument {
  runLabel?: string;
  schemaVersion: 1;
  week: string;
  scopeKey: string;
  mode: Mode;
  target: Target;
  channel?: string;
  batch?: string;
  selection?: Selection;
  status: 'pending' | 'in_progress' | 'completed' | 'discrepancy' | 'failed';
  lastExecutionId: string | null;
  syncExecutionId: string | null;
  channelSyncFiles: string[] | null;
  syncSourceRoot?: string;
  expected: Counts | null;
  actual: Counts | null;
  artifacts: { plan?: ArtifactMeta };
  checkpoints: Record<CheckpointId, CheckpointEntry>;
  committedImports: CommittedImportRecord[];
  history: ExecutionHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export const CHECKPOINT_IDS: CheckpointId[] = ['CP-01', 'CP-02', 'CP-03', 'CP-04', 'CP-05', 'CP-06'];

const CHECKPOINT_NAMES: Record<CheckpointId, string> = {
  'CP-01': 'Sync dispatch',
  'CP-02': 'Sync completion and verification',
  'CP-03': 'Import plan preparation',
  'CP-04': 'Database import',
  'CP-05': 'Database readback',
  'CP-06': 'Final report generation',
};

const FROM_TO_CHECKPOINT: Record<FromStep, CheckpointId> = {
  prepare: 'CP-03',
  execute: 'CP-04',
  readback: 'CP-05',
};

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function canonicalSelection(selection?: Selection): string {
  const norm = (v?: string | string[]) => (Array.isArray(v) ? [...v].sort() : v ? [v] : []);
  return JSON.stringify({ master: norm(selection?.master), skipped: norm(selection?.skipped) });
}

export function computeScopeKey(scope: ScopeInput): string {
  if (scope.mode === 'normal') {
    const ch = scope.batch ? `batch_${scope.batch}` : scope.channel ? `ch_${shortHash(scope.channel)}` : 'all';
    return `normal__${scope.target}__${ch}`;
  }
  return `test__${scope.target}__sel_${shortHash(canonicalSelection(scope.selection))}`;
}

export function scopeDirectory(config: AgentConfig, scope: ScopeInput, root = projectRoot): {
  week: string;
  scopeKey: string;
  dir: string;
  checkpointPath: string;
  reportPath: string;
  planPath: string;
  lockPath: string;
} {
  const week = scope.week ?? isoWeek();
  const key = computeScopeKey(scope);
  const { stateDirectory } = storagePaths(config, root);
  if (scope.runLabel) requireValue(new RegExp(`^${week}__rerun_\\d{8}T\\d{9}(?:Z|[+-]\\d{4})_[a-f0-9]{8}$`).test(scope.runLabel), 'INVALID_RUN_LABEL');
  const dir = path.join(stateDirectory, 'weekly_sync_agent', scope.runLabel ?? week, key);
  return {
    week,
    scopeKey: key,
    dir,
    checkpointPath: path.join(dir, 'checkpoint.json'),
    reportPath: path.join(dir, 'report.md'),
    planPath: path.join(dir, 'plan.json'),
    lockPath: path.join(dir, 'lock.json'),
  };
}

export function atomicWriteFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    return error?.code === 'EPERM';
  }
}

export interface ScopeLock {
  heartbeat(): void;
  release(): void;
}

export function acquireScopeLock(lockPath: string, runId: string, staleMs = 15 * 60_000): ScopeLock {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const host = os.hostname();
  const tryCreate = () => {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    try {
      const now = localTimestamp();
      fs.writeFileSync(fd, `${JSON.stringify({ pid: process.pid, host, runId, acquiredAt: now, updatedAt: now })}\n`, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  };

  try {
    tryCreate();
  } catch (error: any) {
    if (error?.code !== 'EEXIST') throw error;
    let stale = false;
    try {
      const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
      const updated = Date.parse(raw?.updatedAt ?? raw?.acquiredAt ?? '');
      const expired = !Number.isFinite(updated) || Date.now() - updated > staleMs;
      const deadLocal = raw?.host === host && !isPidAlive(Number(raw?.pid));
      stale = expired || deadLocal;
    } catch {
      const stat = fs.statSync(lockPath, { throwIfNoEntry: false });
      stale = !stat || Date.now() - stat.mtimeMs > 5_000;
    }
    if (!stale) throw new AgentError('CONCURRENT_RUN_IN_PROGRESS');
    fs.rmSync(lockPath, { force: true });
    try {
      tryCreate();
    } catch (retryErr: any) {
      if (retryErr?.code === 'EEXIST') throw new AgentError('CONCURRENT_RUN_IN_PROGRESS');
      throw retryErr;
    }
  }

  let released = false;
  return {
    heartbeat() {
      if (released) return;
      try {
        const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (current?.runId !== runId) return;
        current.updatedAt = localTimestamp();
        atomicWriteFile(lockPath, `${JSON.stringify(current)}\n`);
      } catch {
        // Ignore heartbeat failure if lock was already removed.
      }
    },
    release() {
      if (released) return;
      released = true;
      try {
        const current = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
        if (current?.runId === runId) fs.rmSync(lockPath, { force: true });
      } catch {
        // Ignore if already removed.
      }
    },
  };
}

function defaultEntry(id: CheckpointId, mode: Mode): CheckpointEntry {
  const skipped = mode === 'test' && (id === 'CP-01' || id === 'CP-02');
  return {
    id,
    name: CHECKPOINT_NAMES[id],
    status: skipped ? 'skipped' : 'pending',
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    attempts: 0,
    reconciled: false,
    error: null,
    detail: skipped ? 'Bypassed in test mode' : null,
  };
}

export function createCheckpointDocument(scope: ScopeInput, week: string, scopeKey: string): CheckpointDocument {
  const now = localTimestamp();
  const checkpoints = Object.fromEntries(CHECKPOINT_IDS.map(id => [id, defaultEntry(id, scope.mode)])) as Record<CheckpointId, CheckpointEntry>;
  return {
    schemaVersion: 1,
    ...(scope.runLabel ? { runLabel: scope.runLabel } : {}),
    week,
    scopeKey,
    mode: scope.mode,
    target: scope.target,
    ...(scope.channel ? { channel: scope.channel } : {}),
    ...(scope.batch ? { batch: scope.batch } : {}),
    ...(scope.selection ? { selection: scope.selection } : {}),
    status: 'pending',
    lastExecutionId: null,
    syncExecutionId: null,
    channelSyncFiles: null,
    expected: null,
    actual: null,
    artifacts: {},
    checkpoints,
    committedImports: [],
    history: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function loadCheckpointDocument(checkpointPath: string): CheckpointDocument | null {
  if (!fs.existsSync(checkpointPath)) return null;
  const parsed = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
  if (!parsed || parsed.schemaVersion !== 1 || !parsed.checkpoints) {
    throw new AgentError('INVALID_CHECKPOINT_FILE');
  }
  return parsed as CheckpointDocument;
}

export function savePlanArtifact(planPath: string, payload: unknown): ArtifactMeta {
  const serialized = `${JSON.stringify(payload)}\n`;
  atomicWriteFile(planPath, serialized);
  const bytes = Buffer.byteLength(serialized, 'utf8');
  const sha256 = createHash('sha256').update(serialized, 'utf8').digest('hex');
  return { path: planPath, sha256, bytes, savedAt: localTimestamp() };
}

export function loadAndVerifyPlanArtifact(meta?: ArtifactMeta): { valid: true; payload: unknown } | { valid: false; reason: string } {
  if (!meta) return { valid: false, reason: 'PLAN_ARTIFACT_MISSING' };
  if (!fs.existsSync(meta.path)) return { valid: false, reason: 'PLAN_ARTIFACT_NOT_FOUND' };
  const raw = fs.readFileSync(meta.path, 'utf8');
  const actualHash = createHash('sha256').update(raw, 'utf8').digest('hex');
  if (actualHash !== meta.sha256) return { valid: false, reason: 'PLAN_ARTIFACT_CHECKSUM_MISMATCH' };
  try {
    return { valid: true, payload: JSON.parse(raw) };
  } catch {
    return { valid: false, reason: 'PLAN_ARTIFACT_CORRUPT' };
  }
}

export function invalidateCheckpoints(doc: CheckpointDocument, target: 'restart' | FromStep): void {
  const startIdx = target === 'restart' ? 0 : CHECKPOINT_IDS.indexOf(FROM_TO_CHECKPOINT[target]);
  for (let i = startIdx; i < CHECKPOINT_IDS.length; i++) {
    const id = CHECKPOINT_IDS[i]!;
    doc.checkpoints[id] = defaultEntry(id, doc.mode);
  }
  if (target === 'restart') {
    doc.syncExecutionId = null;
    doc.channelSyncFiles = null;
    delete doc.syncSourceRoot;
    doc.expected = null;
    doc.actual = null;
    delete doc.artifacts.plan;
  } else if (target === 'prepare') {
    doc.expected = null;
    doc.actual = null;
    delete doc.artifacts.plan;
  } else if (target === 'execute') {
    doc.actual = null;
  } else if (target === 'readback') {
    doc.actual = null;
  }
  doc.status = 'pending';
}

export function firstIncompleteCheckpoint(doc: CheckpointDocument): CheckpointId | null {
  for (const id of CHECKPOINT_IDS) {
    const status = doc.checkpoints[id].status;
    if (status !== 'completed' && status !== 'skipped') return id;
  }
  return null;
}

export function recommendedCommands(doc: CheckpointDocument): string[] {
  const script = doc.mode === 'normal' ? 'weekly_sync_agent:normal' : 'weekly_sync_agent:test';
  const extras: string[] = [];
  if (doc.target !== (doc.mode === 'test' ? 'local-test' : 'local')) extras.push(`--target ${doc.target}`);
  if (doc.channel) extras.push(`--channel ${doc.channel}`);
  if (doc.batch) extras.push(`--batch ${Number(doc.batch)}`);
  if (doc.runLabel) extras.push(`--run ${doc.runLabel}`);
  const suffix = extras.length > 0 ? ` -- ${extras.join(' ')}` : '';
  const cmds = [`npm run weekly_sync_agent:status${suffix}`];
  const next = firstIncompleteCheckpoint(doc);
  if (next) {
    cmds.push(`npm run ${script} -- --resume${extras.length > 0 ? ` ${extras.join(' ')}` : ''}`);
    if (next === 'CP-04' || next === 'CP-05' || next === 'CP-06') {
      const step = next === 'CP-04' ? 'execute' : 'readback';
      cmds.push(`npm run ${script} -- --from ${step}${extras.length > 0 ? ` ${extras.join(' ')}` : ''}`);
    }
  }
  return cmds;
}

export function renderReportMarkdown(doc: CheckpointDocument): string {
  const lines: string[] = [
    `# Weekly Sync Agent Report (${doc.week})`,
    '',
    `- **Status:** ${doc.status}`,
    `- **Mode:** ${doc.mode}`,
    `- **Target:** ${doc.target}`,
    `- **Scope Key:** \`${doc.scopeKey}\``,
    ...(doc.runLabel ? [`- **Run:** \`${doc.runLabel}\``] : []),
    ...(doc.channel ? [`- **Channel:** \`${doc.channel}\``] : []),
    ...(doc.batch ? [`- **Batch:** ${doc.batch}`] : []),
    `- **Last Execution ID:** ${doc.lastExecutionId ? `\`${doc.lastExecutionId}\`` : 'none'}`,
    `- **Sync Execution ID:** ${doc.syncExecutionId ? `\`${doc.syncExecutionId}\`` : 'none'}`,
    `- **Updated At:** ${doc.updatedAt}`,
    '',
    '## Checkpoints',
    '',
    '| ID | Step | Status | Attempts | Duration (ms) | Reconciled | Detail / Error |',
    '| --- | --- | --- | ---: | ---: | --- | --- |',
  ];

  for (const id of CHECKPOINT_IDS) {
    const cp = doc.checkpoints[id];
    const detail = cp.error ?? cp.detail ?? '';
    lines.push(`| ${cp.id} | ${cp.name} | ${cp.status} | ${cp.attempts} | ${cp.durationMs ?? '-'} | ${cp.reconciled ? 'yes' : 'no'} | ${detail} |`);
  }

  lines.push('', '## Counts & Artifacts', '');
  lines.push(`- **Expected:** ${formatCounts(doc.expected)}`);
  lines.push(`- **Actual:** ${formatCounts(doc.actual)}`);
  if (doc.artifacts.plan) {
    lines.push(`- **Plan Artifact:** \`${doc.artifacts.plan.path}\` (sha256: \`${doc.artifacts.plan.sha256}\`, ${doc.artifacts.plan.bytes} bytes)`);
  }

  lines.push('', '## Committed Imports History', '');
  if (doc.committedImports.length === 0) {
    lines.push('- None');
  } else {
    for (const item of doc.committedImports.slice(-10)) {
      const countsText = item.expected ? `created=${item.expected.created}, updated=${item.expected.updated}` : 'unknown';
      lines.push(`- \`${item.executionId}\` at ${item.committedAt} (${countsText}${item.reconciled ? ', reconciled' : ''})`);
    }
  }

  lines.push('', '## Execution History', '');
  if (doc.history.length === 0) {
    lines.push('- None');
  } else {
    for (const entry of doc.history.slice(-10)) {
      lines.push(`- \`${entry.executionId}\` [${entry.action}] -> **${entry.status}**${entry.code ? ` (${entry.code})` : ''} (${entry.startedAt})`);
    }
  }

  lines.push('', '## Recommended Recovery Commands', '');
  for (const cmd of recommendedCommands(doc)) {
    lines.push(`- \`${cmd}\``);
  }
  lines.push('');
  return lines.join('\n');
}

export function persistCheckpoint(paths: { checkpointPath: string; reportPath: string }, doc: CheckpointDocument): void {
  doc.updatedAt = localTimestamp();
  atomicWriteFile(paths.checkpointPath, `${JSON.stringify(doc, null, 2)}\n`);
  atomicWriteFile(paths.reportPath, renderReportMarkdown(doc));
}

/** Formats a single checkpoint completion/failure line for live CLI progress output. */
export function formatCheckpointProgressLine(entry: CheckpointEntry): string {
  const duration = entry.durationMs !== null ? ` (${entry.durationMs} ms)` : '';
  const info = entry.error ?? entry.detail;
  const suffix = info ? ` — ${info}` : '';
  return `[${entry.id}] ${entry.name}: ${entry.status}${duration}${suffix}`;
}
