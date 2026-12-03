import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from './config.ts';
import { AgentError, errorCode, projectRoot, resolveMovementConfig, storagePaths } from './config.ts';
import { acquireScopeLock, atomicWriteFile } from './checkpoint.ts';
import { supervisorAdapter } from './supervisor.ts';
import { runSupervisorProcess } from './supervisor-process.ts';
import { buildConsolidatedReport, renderConsolidatedMarkdown, validateAndReconcileMovementReport } from './movement-report.ts';
import type {
  ConflictingRecordEntry,
  ConsolidatedVerificationReport,
  ExportEnvelope,
  ExportRecord,
  ExportWorkflowResult,
  MovementAttemptEntry,
  MovementCheckpointDocument,
  MovementStage,
  MovementTarget,
  MovementWorkflowKey,
  OverallExecutionStatus,
  PreviousExecutionRecovery,
  SubprocessMovementReport,
  WorkflowCheckpoint,
  WorkflowSelection,
} from './movement-types.ts';
import { MOVEMENT_SUCCESS_STATUSES } from './movement-types.ts';

export interface ExportInvocationInput {
  workflow: 'master' | 'skipped_new' | 'both';
  outDir: string;
  historyDir: string;
  executionId: string;
  timestampPrefix: string;
  target: MovementTarget;
  dryRun: boolean;
  resume: boolean;
}

export interface MovementInvocationInput {
  workflow: 'to_master' | 'to_skipped_new';
  inputCsv: string;
  executionId: string;
  outputDir: string;
  musicRoot?: string | null;
  dryRun: boolean;
  resume: boolean;
  retryUnresolved: boolean;
}

export interface SubprocessInvocationResult {
  exitCode: number | null;
  outcome: string;
  json: unknown;
  stderrText: string;
}

export interface MovementSubprocessPort {
  runExport(input: ExportInvocationInput): Promise<SubprocessInvocationResult>;
  runMovement(input: MovementInvocationInput): Promise<SubprocessInvocationResult>;
  inspectWeeklySync?(): Promise<{ blocked: boolean; reason: string | null }>;
}

export interface MovementRunOptions {
  config: AgentConfig;
  root?: string;
  workflow?: WorkflowSelection;
  target?: MovementTarget;
  resume?: boolean;
  retryFailed?: boolean;
  executionId?: string;
  dryRun?: boolean;
  now?: Date;
  port?: MovementSubprocessPort;
  retryDelayMs?: number;
  maxRetries?: number;
  lockStaleMs?: number;
}

export interface UnresolvedLedgerEntry {
  executionId: string;
  workflowKey: MovementWorkflowKey;
  exportId: string;
  youtube_channel: string;
  youtube_id: string;
  finalStatus: string;
  reason: string;
  recordedAt: string;
}

interface StateIndexDocument {
  schemaVersion: 1;
  updatedAt: string;
  executions: Array<{
    executionId: string;
    status: OverallExecutionStatus;
    workflowSelection: WorkflowSelection;
    target: MovementTarget;
    startedAt: string;
    finishedAt: string | null;
    totalVerifiedSuccessful: number;
    totalUnresolved: number;
  }>;
}

const SAFE_EXECUTION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

function assertSafeExecutionId(executionId: string): string {
  if (!SAFE_EXECUTION_ID_RE.test(executionId)) {
    throw new AgentError('INVALID_EXECUTION_ID');
  }
  return executionId;
}

const MAX_STDOUT_BYTES = 16 * 1024 * 1024;
const PERMANENT_MOVEMENT_PREFIXES = [
  'DATA_CONFLICT',
  'MISSING_EVERYWHERE',
  'INVALID_INPUT',
  'INVALID_BACKUP_RECORD',
  'INVALID_VERIFICATION_REPORT',
  'CSV_CHECKSUM_MISMATCH',
  'EXECUTION_ID_MISMATCH',
  'WORKFLOW_MISMATCH',
  'MOVEMENT_REPORT_MISSING',
  'MOVEMENT_MANIFEST_MISSING',
  'MOVEMENT_MANIFEST_MISMATCH',
  'REPORT_EXPORT_ID_MISMATCH',
  'MISSING_REPORT_EXPORT_IDS',
  'REPORT_RECONCILIATION_FAILED',
  'REPORT_STATUS_INCONSISTENT',
  'MOVEMENT_VERIFICATION_EVIDENCE_INVALID',
  'BACKUP_RECOVERY_EVIDENCE_MISSING',
  'WEEKLY_SYNC_CONFLICT',
  'WEEKLY_SYNC_LOCK_ACTIVE',
  'SUPERVISOR_RECOVERY_REQUIRED',
  'CONFLICTING_MOVEMENT_DIRECTION',
];

const PERMANENT_EXPORT_CODES = new Set([
  'INVALID_ARGUMENT',
  'INVALID_WORKFLOW',
  'INVALID_TIMESTAMP',
  'INVALID_EXECUTION_ID',
  'INVALID_OUT_DIR',
  'INVALID_HISTORY_DIR',
  'MISSING_SUPABASE_CONFIG',
  'EXECUTION_ALREADY_EXISTS',
  'EXPORT_FILE_ALREADY_EXISTS',
  'CSV_VERIFICATION_FAILED',
  'CSV_RECONSTRUCTION_FAILED',
  'MISSING_EXPORT_ROWS',
  'UNSAFE_LOCAL_PATH',
]);

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function formatLocalTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function sanitizeText(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_JWT]')
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_DATABASE_URL]')
    .replace(/(password|secret|token|service_role_key|api_?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]');
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function serializeCsvRows(headers: string[], rows: Array<Record<string, string>>): string {
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map(h => escapeCsvCell(row[h] ?? '')).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function parseCsvFile(csvPath: string, expectedHeaders = ['id', 'youtube_channel', 'youtube_id']): {
  sha256: string;
  rows: ExportRecord[];
} {
  if (!fs.existsSync(csvPath)) {
    throw new AgentError('CSV_FILE_NOT_FOUND');
  }
  const bytes = fs.readFileSync(csvPath);
  const sha256 = sha256Buffer(bytes);
  const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
  if (!text.trim()) {
    throw new AgentError('CSV_EMPTY_OR_MISSING_HEADER');
  }

  const matrix: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      matrix.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (inQuotes) throw new AgentError('CSV_MALFORMED_QUOTES');
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    matrix.push(row);
  }
  if (matrix.length === 0) throw new AgentError('CSV_EMPTY_OR_MISSING_HEADER');

  const header = matrix[0]!.map(h => h.trim());
  if (header.length !== expectedHeaders.length || expectedHeaders.some((col, idx) => header[idx] !== col)) {
    throw new AgentError('CSV_INVALID_HEADER');
  }

  const rows: ExportRecord[] = [];
  for (let i = 1; i < matrix.length; i++) {
    const cells = matrix[i]!;
    if (cells.length === 1 && cells[0] === '') continue;
    if (cells.length !== header.length) {
      throw new AgentError('CSV_MALFORMED_ROW');
    }
    rows.push({
      id: cells[0] ?? '',
      youtube_channel: cells[1] ?? '',
      youtube_id: cells[2] ?? '',
    });
  }

  return { sha256, rows };
}

export function movementAgentRoot(config: AgentConfig, root = projectRoot): string {
  return path.join(storagePaths(config, root).stateDirectory, 'moving_master_skipped_new_agent');
}

export function movementExecutionsRoot(config: AgentConfig, root = projectRoot): string {
  return path.join(movementAgentRoot(config, root), 'executions');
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

function isLockActive(lockPath: string, staleMs: number): boolean {
  if (!fs.existsSync(lockPath)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const updated = Date.parse(raw?.updatedAt ?? raw?.acquiredAt ?? '');
    const expired = !Number.isFinite(updated) || Date.now() - updated > staleMs;
    const deadLocal = raw?.host === os.hostname() && !isPidAlive(Number(raw?.pid));
    return !(expired || deadLocal);
  } catch {
    return false;
  }
}

function effectiveStatus(doc: MovementCheckpointDocument, execDir: string, staleMs: number): OverallExecutionStatus {
  if (doc.overallStatus !== 'RUNNING') return doc.overallStatus;
  const execLock = path.join(execDir, 'execution.lock.json');
  return isLockActive(execLock, staleMs) ? 'RUNNING' : 'INTERRUPTED';
}

function appendLogLine(logPath: string, level: 'INFO' | 'WARN' | 'ERROR', event: string, detail?: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const payload = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...(detail ? { detail: JSON.parse(sanitizeText(JSON.stringify(detail))) } : {}),
  };
  fs.appendFileSync(logPath, `${JSON.stringify(payload)}\n`, 'utf8');
}

function createEmptyWorkflowCheckpoint(
  workflowKey: MovementWorkflowKey,
  enabled: boolean,
): WorkflowCheckpoint {
  return {
    workflowKey,
    enabled,
    stage: enabled ? 'PENDING' : 'NO_OP',
    exportWorkflow: workflowKey === 'workflow_a' ? 'master' : 'skipped_new',
    movementWorkflow: workflowKey === 'workflow_a' ? 'to_master' : 'to_skipped_new',
    originalCsvPath: null,
    csvChecksum: null,
    movementInputCsvPath: null,
    movementInputCsvChecksum: null,
    exportedRecordIds: [],
    exportAckStatus: enabled ? 'NOT_STARTED' : 'NO_OP',
    pendingDatabaseRecords: 0,
    exportedRecords: 0,
    databaseAcknowledgments: 0,
    invalidExportRecords: 0,
    exportErrors: [],
    conflictingRecords: [],
    movementAttempts: [],
    verifiedSuccessfulRecordIds: [],
    unresolvedRecordIds: [],
    downstreamReportPath: null,
    downstreamAttemptDirectory: null,
    retryCounts: { export: 0, movement: 0 },
    startedAt: null,
    completedAt: null,
    error: null,
    exportResultPath: null,
    verifiedReport: null,
  };
}

function createCheckpointDoc(input: {
  executionId: string;
  timestampPrefix: string;
  workflowSelection: WorkflowSelection;
  target: MovementTarget;
  dryRun: boolean;
  previousExecutionRecovery: PreviousExecutionRecovery;
  startedAt: string;
}): MovementCheckpointDocument {
  const runA = input.workflowSelection === 'all' || input.workflowSelection === 'move-to-master';
  const runB = input.workflowSelection === 'all' || input.workflowSelection === 'move-to-skipped-new';
  return {
    schemaVersion: 1,
    executionId: input.executionId,
    timestampPrefix: input.timestampPrefix,
    workflowSelection: input.workflowSelection,
    target: input.target,
    dryRun: input.dryRun,
    overallStatus: 'PENDING',
    errorCode: null,
    errorMessage: null,
    previousExecutionRecovery: input.previousExecutionRecovery,
    workflows: {
      workflow_a: createEmptyWorkflowCheckpoint('workflow_a', runA),
      workflow_b: createEmptyWorkflowCheckpoint('workflow_b', runB),
    },
    startedAt: input.startedAt,
    finishedAt: null,
    updatedAt: input.startedAt,
  };
}

function saveCheckpoint(execDir: string, doc: MovementCheckpointDocument): void {
  doc.updatedAt = new Date().toISOString();
  atomicWriteFile(path.join(execDir, 'checkpoint.json'), `${JSON.stringify(doc, null, 2)}\n`);
}

function loadCheckpoint(execDir: string): MovementCheckpointDocument {
  const file = path.join(execDir, 'checkpoint.json');
  if (!fs.existsSync(file)) throw new AgentError('CHECKPOINT_NOT_FOUND');
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!parsed || parsed.schemaVersion !== 1 || !parsed.workflows?.workflow_a || !parsed.workflows?.workflow_b) {
    throw new AgentError('INVALID_CHECKPOINT_FILE');
  }
  return parsed as MovementCheckpointDocument;
}

function saveExecutionManifest(
  execDir: string,
  config: AgentConfig,
  doc: MovementCheckpointDocument,
): void {
  const movement = resolveMovementConfig(config);
  const manifest = {
    schemaVersion: 1,
    executionId: doc.executionId,
    timestampPrefix: doc.timestampPrefix,
    workflowSelection: doc.workflowSelection,
    target: doc.target,
    dryRun: doc.dryRun,
    startedAt: doc.startedAt,
    finishedAt: doc.finishedAt,
    status: doc.overallStatus,
    repositories: {
      exportCheckout: movement.exportCheckout,
      exportEntryPoint: movement.exportEntryPoint,
      movementCheckout: movement.movementCheckout,
      movementEntryPoint: movement.movementEntryPoint,
      musicRoot: movement.musicRoot,
    },
    exports: {
      workflow_a: {
        originalCsvPath: doc.workflows.workflow_a.originalCsvPath,
        csvChecksum: doc.workflows.workflow_a.csvChecksum,
        movementInputCsvPath: doc.workflows.workflow_a.movementInputCsvPath,
        movementInputCsvChecksum: doc.workflows.workflow_a.movementInputCsvChecksum,
      },
      workflow_b: {
        originalCsvPath: doc.workflows.workflow_b.originalCsvPath,
        csvChecksum: doc.workflows.workflow_b.csvChecksum,
        movementInputCsvPath: doc.workflows.workflow_b.movementInputCsvPath,
        movementInputCsvChecksum: doc.workflows.workflow_b.movementInputCsvChecksum,
      },
    },
    reports: {
      verificationReportJson: path.join(execDir, 'verification_report.json'),
      verificationSummaryMd: path.join(execDir, 'verification_summary.md'),
    },
  };
  atomicWriteFile(path.join(execDir, 'execution_manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function updateStateIndex(config: AgentConfig, root: string, report: ConsolidatedVerificationReport): void {
  const indexPath = path.join(movementAgentRoot(config, root), 'state_index.json');
  let index: StateIndexDocument = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    executions: [],
  };
  if (fs.existsSync(indexPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      if (existing?.schemaVersion === 1 && Array.isArray(existing.executions)) {
        index = existing as StateIndexDocument;
      }
    } catch {
      // Rebuild index entry safely.
    }
  }
  const filtered = index.executions.filter(item => item.executionId !== report.executionId);
  filtered.unshift({
    executionId: report.executionId,
    status: report.status,
    workflowSelection: report.workflowSelection,
    target: report.target,
    startedAt: report.startedAt,
    finishedAt: report.finishedAt,
    totalVerifiedSuccessful: report.overall.totalVerifiedSuccessful,
    totalUnresolved: report.overall.totalUnresolved,
  });
  index.updatedAt = new Date().toISOString();
  index.executions = filtered.slice(0, 200);
  atomicWriteFile(indexPath, `${JSON.stringify(index, null, 2)}\n`);
}

function updateUnresolvedLedger(config: AgentConfig, root: string, doc: MovementCheckpointDocument): void {
  const ledgerPath = path.join(movementAgentRoot(config, root), 'unresolved_records.json');
  let entries: UnresolvedLedgerEntry[] = [];
  if (fs.existsSync(ledgerPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      if (Array.isArray(parsed?.entries)) {
        entries = parsed.entries as UnresolvedLedgerEntry[];
      }
    } catch {
      entries = [];
    }
  }

  const now = new Date().toISOString();
  const byKey = new Map<string, UnresolvedLedgerEntry>();
  for (const entry of entries) {
    byKey.set(`${entry.executionId}:${entry.workflowKey}:${entry.exportId}`, entry);
  }

  for (const wfKey of ['workflow_a', 'workflow_b'] as const) {
    const wf = doc.workflows[wfKey];
    if (!wf.enabled) continue;

    for (const id of wf.verifiedSuccessfulRecordIds) {
      byKey.delete(`${doc.executionId}:${wfKey}:${id}`);
    }
    for (const conflict of wf.conflictingRecords) {
      byKey.set(`${doc.executionId}:${wfKey}:${conflict.id}`, {
        executionId: doc.executionId,
        workflowKey: wfKey,
        exportId: conflict.id,
        youtube_channel: conflict.youtube_channel,
        youtube_id: conflict.youtube_id,
        finalStatus: 'CONFLICTING_MOVEMENT_DIRECTION',
        reason: conflict.reason,
        recordedAt: now,
      });
    }
    if (wf.verifiedReport) {
      for (const rec of wf.verifiedReport.records) {
        if (!rec.id) continue;
        if (MOVEMENT_SUCCESS_STATUSES.has(rec.final_status)) {
          byKey.delete(`${doc.executionId}:${wfKey}:${rec.id}`);
        } else {
          byKey.set(`${doc.executionId}:${wfKey}:${rec.id}`, {
            executionId: doc.executionId,
            workflowKey: wfKey,
            exportId: rec.id,
            youtube_channel: rec.youtube_channel,
            youtube_id: rec.youtube_id,
            finalStatus: rec.final_status,
            reason: rec.reason || wf.error || 'Unresolved movement record',
            recordedAt: now,
          });
        }
      }
    } else if (wf.unresolvedRecordIds.length > 0 && wf.originalCsvPath && fs.existsSync(wf.originalCsvPath)) {
      try {
        const parsed = parseCsvFile(wf.originalCsvPath);
        const byId = new Map(parsed.rows.map(r => [r.id, r]));
        for (const id of wf.unresolvedRecordIds) {
          const row = byId.get(id);
          if (!row) continue;
          byKey.set(`${doc.executionId}:${wfKey}:${id}`, {
            executionId: doc.executionId,
            workflowKey: wfKey,
            exportId: id,
            youtube_channel: row.youtube_channel,
            youtube_id: row.youtube_id,
            finalStatus: wf.stage === 'FAILED' ? 'MOVE_FAILED' : wf.stage,
            reason: wf.error || `Workflow stopped at stage ${wf.stage}`,
            recordedAt: now,
          });
        }
      } catch {
        // Keep existing unresolved records intact if CSV could not be read.
      }
    }
  }

  atomicWriteFile(
    ledgerPath,
    `${JSON.stringify({ schemaVersion: 1, updatedAt: now, entries: [...byKey.values()] }, null, 2)}\n`,
  );
}

/**
 * Default subprocess port invoking music-history export CLI and music-history-youtube-channel-import movement CLI.
 */
export function createDefaultMovementPort(config: AgentConfig): MovementSubprocessPort {
  const movement = resolveMovementConfig(config);

  return {
    async runExport(input) {
      const args = [
        ...config.importer.args,
        movement.exportEntryPoint,
        '--workflow', input.workflow,
        '--out-dir', input.outDir,
        '--history-dir', input.historyDir,
        '--execution-id', input.executionId,
        '--timestamp', input.timestampPrefix,
        input.target === 'production' ? '--prod' : '--local',
        ...(input.dryRun ? ['--dry-run'] : []),
        ...(input.resume ? ['--resume'] : []),
      ];

      // Note: runSupervisorProcess inherits process.env; for local-test override if TEST_SUPABASE_* is supplied.
      const prevUrl = process.env.LOCAL_SUPABASE_URL;
      const prevKey = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY;
      if (input.target === 'local-test') {
        if (process.env.TEST_SUPABASE_URL) process.env.LOCAL_SUPABASE_URL = process.env.TEST_SUPABASE_URL;
        if (process.env.TEST_SUPABASE_SERVICE_ROLE_KEY) {
          process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
        }
      }

      try {
        const res = await runSupervisorProcess(
          { executable: config.importer.executable, args, cwd: movement.exportCheckout },
          movement.subprocessTimeoutMs,
          undefined,
          MAX_STDOUT_BYTES,
        );
        return {
          exitCode: res.diagnostics.exitCode,
          outcome: res.diagnostics.outcome,
          json: res.json,
          stderrText: `stderrSha256=${res.diagnostics.stderrSha256},errors=${res.diagnostics.errorLines}`,
        };
      } finally {
        if (input.target === 'local-test') {
          if (prevUrl === undefined) delete process.env.LOCAL_SUPABASE_URL;
          else process.env.LOCAL_SUPABASE_URL = prevUrl;
          if (prevKey === undefined) delete process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY;
          else process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY = prevKey;
        }
      }
    },

    async runMovement(input) {
      const args = [
        ...config.sync.args,
        '-B',
        movement.movementEntryPoint,
        input.workflow,
        '--input-csv', input.inputCsv,
        '--execution-id', input.executionId,
        '--output-dir', input.outputDir,
        ...(input.musicRoot ? ['--music-root', input.musicRoot] : []),
        ...(input.dryRun ? ['--dry-run'] : []),
        ...(input.resume ? ['--resume'] : []),
        ...(input.retryUnresolved ? ['--retry-unresolved'] : []),
        '--json',
      ];
      const res = await runSupervisorProcess(
        { executable: config.sync.executable, args, cwd: movement.movementCheckout },
        movement.subprocessTimeoutMs,
        undefined,
        MAX_STDOUT_BYTES,
      );
      return {
        exitCode: res.diagnostics.exitCode,
        outcome: res.diagnostics.outcome,
        json: res.json,
        stderrText: `stderrSha256=${res.diagnostics.stderrSha256},errors=${res.diagnostics.errorLines}`,
      };
    },

    async inspectWeeklySync() {
      const weeklyLock = path.join(movement.movementCheckout, 'weekly_sync_state', 'weekly_sync.lock');
      if (fs.existsSync(weeklyLock)) {
        return { blocked: true, reason: 'WEEKLY_SYNC_LOCK_ACTIVE' };
      }
      const weeklyEntry = path.join(movement.movementCheckout, config.sync.entryPoint);
      if (fs.existsSync(weeklyEntry)) {
        try {
          const { status } = await supervisorAdapter(config).status();
          if (status.state === 'running') {
            return { blocked: true, reason: 'WEEKLY_SYNC_RUNNING' };
          }
          if (status.recoveryRequired) {
            return { blocked: true, reason: 'SUPERVISOR_RECOVERY_REQUIRED' };
          }
        } catch {
          // If supervisor status is unavailable in an isolated test checkout without full weekly state,
          // verified_movement.py still enforces weekly_sync.guard and .csv_writer.guard natively.
        }
      }
      return { blocked: false, reason: null };
    },
  };
}

function isTransientExportFailure(code: string, message: string, outcome: string): boolean {
  if (outcome === 'timeout' || outcome === 'start-failed') return true;
  if (PERMANENT_EXPORT_CODES.has(code)) return false;
  if (['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', '57P01', '08006', '08001', '55P03'].includes(code)) return true;
  return /(timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|connection|57P01|08006|08001|55P03)/i.test(message);
}

function isTransientMovementFailure(code: string, message: string, outcome: string): boolean {
  if (outcome === 'timeout' || outcome === 'start-failed') return true;
  if (PERMANENT_MOVEMENT_PREFIXES.some(prefix => code.startsWith(prefix))) return false;
  return /(guard busy|temporarily unavailable|ECONNRESET|ETIMEDOUT|timeout|busy|inaccessible)/i.test(message);
}

function reconcileExportCheckpointFromHistory(
  execDir: string,
  doc: MovementCheckpointDocument,
): void {
  const historyDir = path.join(execDir, 'export_history');
  for (const wfKey of ['workflow_a', 'workflow_b'] as const) {
    const wf = doc.workflows[wfKey];
    if (!wf.enabled) continue;
    const cpPath = path.join(historyDir, `${doc.executionId}__${wf.exportWorkflow}_checkpoint.json`);
    if (!fs.existsSync(cpPath)) continue;

    try {
      const cp = JSON.parse(fs.readFileSync(cpPath, 'utf8'));
      if (!cp || typeof cp !== 'object') continue;
      if (typeof cp.pendingCount === 'number') wf.pendingDatabaseRecords = cp.pendingCount;
      if (typeof cp.invalidCount === 'number') wf.invalidExportRecords = cp.invalidCount;
      if (Array.isArray(cp.errors)) wf.exportErrors = cp.errors;
      if (Array.isArray(cp.exportIds)) wf.exportedRecordIds = cp.exportIds;

      if (cp.csvPath && typeof cp.csvPath === 'string' && fs.existsSync(cp.csvPath)) {
        const parsed = parseCsvFile(cp.csvPath);
        if (cp.csvChecksum && parsed.sha256 !== cp.csvChecksum) {
          throw new AgentError('CSV_CHECKSUM_MISMATCH');
        }
        wf.originalCsvPath = cp.csvPath;
        wf.csvChecksum = parsed.sha256;
        wf.exportedRecords = parsed.rows.length;
        wf.exportedRecordIds = parsed.rows.map(r => r.id);
      }

      if (cp.ackStatus === 'NO_OP') {
        wf.exportAckStatus = 'NO_OP';
        wf.databaseAcknowledgments = 0;
        if (wf.stage === 'PENDING' || wf.stage === 'EXPORTING') {
          wf.stage = wf.invalidExportRecords > 0 ? 'FAILED' : 'NO_OP';
          if (wf.invalidExportRecords > 0) {
            wf.error = 'EXPORT_ONLY_INVALID_RECORDS';
          }
        }
      } else if (cp.ackStatus === 'COMPLETED' && cp.stage === 'COMPLETED') {
        wf.exportAckStatus = 'COMPLETED';
        wf.databaseAcknowledgments = wf.exportedRecordIds.length;
        if (['PENDING', 'EXPORTING', 'EXPORTED'].includes(wf.stage)) {
          wf.stage = 'EXPORT_ACKNOWLEDGED';
        }
      } else if (wf.originalCsvPath) {
        wf.exportAckStatus = cp.ackStatus === 'IN_PROGRESS' ? 'IN_PROGRESS' : 'NOT_STARTED';
        if (['PENDING', 'EXPORTING'].includes(wf.stage)) {
          wf.stage = 'EXPORTED';
        }
      }
    } catch (error) {
      if (error instanceof AgentError) throw error;
    }
  }
}

function applyExportResultToWorkflow(
  execDir: string,
  wf: WorkflowCheckpoint,
  result: ExportWorkflowResult,
): void {
  wf.pendingDatabaseRecords = result.pendingCount;
  wf.exportedRecords = result.exportedCount;
  wf.databaseAcknowledgments = result.acknowledgedCount;
  wf.invalidExportRecords = result.invalidCount;
  wf.exportErrors = Array.isArray(result.errors) ? result.errors : [];

  const wfDir = path.join(execDir, wf.workflowKey);
  fs.mkdirSync(wfDir, { recursive: true });
  const exportResultPath = path.join(wfDir, 'export_result.json');
  atomicWriteFile(exportResultPath, `${JSON.stringify(result, null, 2)}\n`);
  wf.exportResultPath = exportResultPath;

  if (result.csvPath) {
    const parsed = parseCsvFile(result.csvPath);
    if (result.csvChecksum && parsed.sha256 !== result.csvChecksum) {
      throw new AgentError('CSV_CHECKSUM_MISMATCH');
    }
    if (wf.csvChecksum && wf.csvChecksum !== parsed.sha256) {
      throw new AgentError('CSV_CHECKSUM_MISMATCH');
    }
    wf.originalCsvPath = result.csvPath;
    wf.csvChecksum = parsed.sha256;
    wf.exportedRecordIds = parsed.rows.map(r => r.id);
    if (result.acknowledgedCount === parsed.rows.length && ['completed', 'completed_with_invalid_records'].includes(result.status)) {
      wf.exportAckStatus = 'COMPLETED';
      wf.stage = 'EXPORT_ACKNOWLEDGED';
    } else {
      wf.exportAckStatus = 'IN_PROGRESS';
      wf.stage = 'EXPORTED';
    }
  } else {
    wf.originalCsvPath = null;
    wf.csvChecksum = null;
    wf.exportedRecordIds = [];
    wf.exportAckStatus = 'NO_OP';
    wf.stage = wf.invalidExportRecords > 0 ? 'FAILED' : 'NO_OP';
    if (wf.invalidExportRecords > 0) {
      wf.error = 'EXPORT_ONLY_INVALID_RECORDS';
    }
  }
}

function verifyRetainedCsvsBeforeMovement(doc: MovementCheckpointDocument): void {
  for (const wfKey of ['workflow_a', 'workflow_b'] as const) {
    const wf = doc.workflows[wfKey];
    if (!wf.enabled || !wf.originalCsvPath) continue;
    if (!fs.existsSync(wf.originalCsvPath)) {
      throw new AgentError('RETAINED_EXPORT_CSV_MISSING');
    }
    const parsed = parseCsvFile(wf.originalCsvPath);
    if (wf.csvChecksum && parsed.sha256 !== wf.csvChecksum) {
      throw new AgentError('CSV_CHECKSUM_MISMATCH');
    }
    if (wf.movementInputCsvPath && fs.existsSync(wf.movementInputCsvPath)) {
      const inputParsed = parseCsvFile(wf.movementInputCsvPath);
      if (wf.movementInputCsvChecksum && inputParsed.sha256 !== wf.movementInputCsvChecksum) {
        throw new AgentError('CSV_CHECKSUM_MISMATCH');
      }
    }
  }
}

function detectCrossWorkflowConflicts(execDir: string, doc: MovementCheckpointDocument): void {
  const wfA = doc.workflows.workflow_a;
  const wfB = doc.workflows.workflow_b;

  const rowsA = wfA.enabled && wfA.originalCsvPath && fs.existsSync(wfA.originalCsvPath)
    ? parseCsvFile(wfA.originalCsvPath).rows
    : [];
  const rowsB = wfB.enabled && wfB.originalCsvPath && fs.existsSync(wfB.originalCsvPath)
    ? parseCsvFile(wfB.originalCsvPath).rows
    : [];

  if (rowsA.length > 0 && rowsB.length > 0) {
    const pairsA = new Set(rowsA.map(r => `${r.youtube_channel.trim()}\0${r.youtube_id.trim()}`));
    const pairsB = new Set(rowsB.map(r => `${r.youtube_channel.trim()}\0${r.youtube_id.trim()}`));
    const conflicts = new Set([...pairsA].filter(pair => pairsB.has(pair)));

    if (conflicts.size > 0) {
      for (const [wf, rows] of [[wfA, rowsA], [wfB, rowsB]] as const) {
        const conflicting: ConflictingRecordEntry[] = [];
        const safeRows: ExportRecord[] = [];
        for (const row of rows) {
          const key = `${row.youtube_channel.trim()}\0${row.youtube_id.trim()}`;
          if (conflicts.has(key)) {
            conflicting.push({
              id: row.id,
              youtube_channel: row.youtube_channel,
              youtube_id: row.youtube_id,
              reason: 'Requested in both move-to-master and move-to-skipped-new workflows in the same execution',
            });
          } else {
            safeRows.push(row);
          }
        }
        wf.conflictingRecords = conflicting;
        if (conflicting.length > 0) {
          const wfDir = path.join(execDir, wf.workflowKey);
          fs.mkdirSync(wfDir, { recursive: true });
          atomicWriteFile(
            path.join(wfDir, 'conflicting_records.csv'),
            serializeCsvRows(['id', 'youtube_channel', 'youtube_id', 'reason'], conflicting.map(c => ({ ...c }))),
          );
          if (safeRows.length > 0) {
            const filteredPath = path.join(wfDir, 'movement_input.csv');
            const content = serializeCsvRows(
              ['id', 'youtube_channel', 'youtube_id'],
              safeRows.map(r => ({ id: r.id, youtube_channel: r.youtube_channel, youtube_id: r.youtube_id })),
            );
            atomicWriteFile(filteredPath, content);
            wf.movementInputCsvPath = filteredPath;
            wf.movementInputCsvChecksum = sha256Buffer(Buffer.from(content, 'utf8'));
          } else {
            wf.movementInputCsvPath = null;
            wf.movementInputCsvChecksum = null;
          }
        }
      }
      return;
    }
  }

  for (const wf of [wfA, wfB]) {
    if (!wf.enabled) continue;
    if (wf.originalCsvPath && !wf.movementInputCsvPath) {
      wf.movementInputCsvPath = wf.originalCsvPath;
      wf.movementInputCsvChecksum = wf.csvChecksum;
    }
  }
}

function copyAttemptArtifactsToWorkflowDir(
  attemptDir: string,
  wfDir: string,
): void {
  fs.mkdirSync(wfDir, { recursive: true });
  const files = [
    'movement_verification_report.json',
    'movement_verification_summary.md',
    'record_verification.csv',
    'successful_records.csv',
    'failed_records.csv',
    'backup_recovered_records.csv',
    'missing_records.csv',
    'movement.log',
    'movement_error.log',
  ];
  for (const file of files) {
    const src = path.join(attemptDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(wfDir, file));
    }
  }
}

function finalizeWorkflowFromReport(
  wf: WorkflowCheckpoint,
  report: SubprocessMovementReport,
): void {
  wf.verifiedReport = report;
  wf.verifiedSuccessfulRecordIds = report.records
    .filter(r => r.id && MOVEMENT_SUCCESS_STATUSES.has(r.final_status))
    .map(r => r.id!);
  const movementUnresolved = report.records
    .filter(r => r.id && !MOVEMENT_SUCCESS_STATUSES.has(r.final_status))
    .map(r => r.id!);
  wf.unresolvedRecordIds = [
    ...movementUnresolved,
    ...wf.conflictingRecords.map(c => c.id),
  ];

  const hasSuccess = wf.verifiedSuccessfulRecordIds.length > 0;
  const hasUnresolved = wf.unresolvedRecordIds.length > 0 || wf.invalidExportRecords > 0;

  if (hasUnresolved && hasSuccess) {
    wf.stage = 'PARTIALLY_COMPLETED';
  } else if (hasUnresolved) {
    wf.stage = 'FAILED';
  } else if (report.status === 'NO_OP' && wf.exportedRecords === 0) {
    wf.stage = 'NO_OP';
  } else {
    wf.stage = 'COMPLETED';
  }
  wf.completedAt = new Date().toISOString();
}

function computeOverallStatus(doc: MovementCheckpointDocument): OverallExecutionStatus {
  if (doc.dryRun) {
    const anyWork = ['workflow_a', 'workflow_b'].some(k => {
      const wf = doc.workflows[k as MovementWorkflowKey];
      return wf.enabled && (wf.pendingDatabaseRecords > 0 || wf.exportedRecords > 0 || wf.invalidExportRecords > 0);
    });
    return anyWork ? 'DRY_RUN' : 'NO_OP';
  }

  const enabled = (['workflow_a', 'workflow_b'] as const)
    .map(k => doc.workflows[k])
    .filter(wf => wf.enabled);

  if (enabled.every(wf => wf.stage === 'NO_OP')) {
    return 'NO_OP';
  }

  const anyFailedOrUnresolved = enabled.some(wf =>
    ['FAILED', 'PARTIALLY_COMPLETED', 'PENDING', 'EXPORTING', 'EXPORTED', 'EXPORT_ACKNOWLEDGED', 'MOVING', 'VERIFYING']
      .includes(wf.stage),
  );
  const totalSuccess = enabled.reduce((sum, wf) => sum + wf.verifiedSuccessfulRecordIds.length, 0);

  if (!anyFailedOrUnresolved) {
    return 'COMPLETED';
  }
  return totalSuccess > 0 ? 'PARTIALLY_COMPLETED' : 'FAILED';
}

function listExecutionDirsNewestFirst(executionsRoot: string): string[] {
  if (!fs.existsSync(executionsRoot)) return [];
  return fs.readdirSync(executionsRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(executionsRoot, d.name, 'checkpoint.json')))
    .map(d => d.name)
    .sort((a, b) => b.localeCompare(a))
    .map(name => path.join(executionsRoot, name));
}

function isInterruptedOrIncompleteForAutoResume(doc: MovementCheckpointDocument, execDir: string, staleMs: number): boolean {
  const eff = effectiveStatus(doc, execDir, staleMs);
  if (['PENDING', 'RUNNING', 'INTERRUPTED'].includes(eff)) return true;

  // Do not auto-loop over executions whose failure was an unrecoverable report/checksum/tampering error;
  // those require explicit operator --resume --execution-id <id>.
  if (doc.errorCode && [
    'CSV_CHECKSUM_MISMATCH',
    'INVALID_VERIFICATION_REPORT',
    'BACKUP_RECOVERY_EVIDENCE_MISSING',
    'MISSING_REPORT_EXPORT_IDS',
    'REPORT_EXPORT_ID_MISMATCH',
    'REPORT_RECONCILIATION_FAILED',
    'REPORT_STATUS_INCONSISTENT',
    'MOVEMENT_VERIFICATION_EVIDENCE_INVALID',
    'EXECUTION_ID_MISMATCH',
    'WORKFLOW_MISMATCH',
  ].includes(doc.errorCode)) {
    return false;
  }

  for (const wfKey of ['workflow_a', 'workflow_b'] as const) {
    const wf = doc.workflows[wfKey];
    if (!wf.enabled) continue;
    // Unfinished export or acknowledged export never moved yet:
    if (['PENDING', 'EXPORTING', 'EXPORTED', 'EXPORT_ACKNOWLEDGED', 'MOVING', 'VERIFYING'].includes(wf.stage)) {
      return true;
    }
    // Failed before producing a verified movement report (e.g. crash/timeout/db failure):
    if (wf.stage === 'FAILED' && wf.originalCsvPath && !wf.verifiedReport && wf.conflictingRecords.length < wf.exportedRecords) {
      return true;
    }
    // Movement had retryable MOVE_FAILED / BACKUP_RECOVERY_FAILED and hasn't exhausted an extra auto-resume:
    if (wf.verifiedReport) {
      const m = wf.verifiedReport.metrics;
      if ((m.records_failed_movement > 0 || m.records_failed_backup_recovery > 0) && wf.movementAttempts.length <= 1) {
        return true;
      }
    }
  }
  return false;
}

function isResumableExplicitly(doc: MovementCheckpointDocument, execDir: string, staleMs: number): boolean {
  const eff = effectiveStatus(doc, execDir, staleMs);
  return eff !== 'COMPLETED' && eff !== 'NO_OP';
}

function countPreservedUnresolved(config: AgentConfig, root: string): number {
  const ledgerPath = path.join(movementAgentRoot(config, root), 'unresolved_records.json');
  if (!fs.existsSync(ledgerPath)) return 0;
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    return Array.isArray(parsed?.entries) ? parsed.entries.length : 0;
  } catch {
    return 0;
  }
}

async function runExportStage(params: {
  execDir: string;
  doc: MovementCheckpointDocument;
  config: AgentConfig;
  port: MovementSubprocessPort;
  maxRetries: number;
  retryDelayMs: number;
  logPath: string;
  errorLogPath: string;
  save: () => void;
}): Promise<void> {
  const { execDir, doc, config, port, maxRetries, retryDelayMs, logPath, errorLogPath, save } = params;
  const exportsDir = path.join(execDir, 'exports');
  const historyDir = path.join(execDir, 'export_history');
  fs.mkdirSync(exportsDir, { recursive: true });
  fs.mkdirSync(historyDir, { recursive: true });

  reconcileExportCheckpointFromHistory(execDir, doc);

  const needsA = doc.workflows.workflow_a.enabled && !['EXPORT_ACKNOWLEDGED', 'NO_OP', 'COMPLETED', 'PARTIALLY_COMPLETED'].includes(doc.workflows.workflow_a.stage);
  const needsB = doc.workflows.workflow_b.enabled && !['EXPORT_ACKNOWLEDGED', 'NO_OP', 'COMPLETED', 'PARTIALLY_COMPLETED'].includes(doc.workflows.workflow_b.stage);

  if (!needsA && !needsB) {
    verifyRetainedCsvsBeforeMovement(doc);
    return;
  }

  const targetExportWorkflow: 'master' | 'skipped_new' | 'both' =
    needsA && needsB ? 'both' : needsA ? 'master' : 'skipped_new';

  for (const wfKey of ['workflow_a', 'workflow_b'] as const) {
    const wf = doc.workflows[wfKey];
    if ((wfKey === 'workflow_a' && needsA) || (wfKey === 'workflow_b' && needsB)) {
      wf.stage = 'EXPORTING';
      wf.startedAt ??= new Date().toISOString();
      wf.error = null;
    }
  }
  save();

  let attempt = 0;
  while (true) {
    const hasExistingExportHistory =
      fs.existsSync(path.join(historyDir, `${doc.executionId}__master_checkpoint.json`)) ||
      fs.existsSync(path.join(historyDir, `${doc.executionId}__skipped_new_checkpoint.json`));

    appendLogLine(logPath, 'INFO', 'export-subprocess-start', {
      executionId: doc.executionId,
      workflow: targetExportWorkflow,
      resume: hasExistingExportHistory,
      attempt: attempt + 1,
    });

    const res = await port.runExport({
      workflow: targetExportWorkflow,
      outDir: exportsDir,
      historyDir,
      executionId: doc.executionId,
      timestampPrefix: doc.timestampPrefix,
      target: doc.target,
      dryRun: false,
      resume: hasExistingExportHistory,
    });

    reconcileExportCheckpointFromHistory(execDir, doc);

    const envelope = res.json && typeof res.json === 'object' ? (res.json as Record<string, any>) : null;
    if (res.outcome === 'closed' && res.exitCode === 0 && envelope && Array.isArray(envelope.results)) {
      const typed = envelope as ExportEnvelope;
      if (typed.executionId && typed.executionId !== doc.executionId) {
        throw new AgentError('EXECUTION_ID_MISMATCH');
      }
      for (const item of typed.results) {
        const wf = item.workflow === 'master' ? doc.workflows.workflow_a : doc.workflows.workflow_b;
        applyExportResultToWorkflow(execDir, wf, item);
      }
      save();
      appendLogLine(logPath, 'INFO', 'export-subprocess-complete', {
        executionId: doc.executionId,
        status: typed.status,
      });
      return;
    }

    const errCode = typeof envelope?.errorCode === 'string' ? envelope.errorCode : 'EXPORT_SUBPROCESS_FAILED';
    const errMsg = sanitizeText(typeof envelope?.message === 'string' ? envelope.message : `outcome=${res.outcome}, exit=${res.exitCode}`);
    appendLogLine(errorLogPath, 'ERROR', 'export-subprocess-error', {
      executionId: doc.executionId,
      attempt: attempt + 1,
      errorCode: errCode,
      message: errMsg,
      stderr: res.stderrText,
    });

    if (attempt < maxRetries && isTransientExportFailure(errCode, errMsg, res.outcome)) {
      attempt++;
      if (needsA && !['EXPORT_ACKNOWLEDGED', 'NO_OP'].includes(doc.workflows.workflow_a.stage)) {
        doc.workflows.workflow_a.retryCounts.export++;
      }
      if (needsB && !['EXPORT_ACKNOWLEDGED', 'NO_OP'].includes(doc.workflows.workflow_b.stage)) {
        doc.workflows.workflow_b.retryCounts.export++;
      }
      save();
      await pause(retryDelayMs * 2 ** (attempt - 1));
      continue;
    }

    for (const wfKey of ['workflow_a', 'workflow_b'] as const) {
      const wf = doc.workflows[wfKey];
      if (((wfKey === 'workflow_a' && needsA) || (wfKey === 'workflow_b' && needsB)) &&
        !['EXPORT_ACKNOWLEDGED', 'NO_OP'].includes(wf.stage)) {
        wf.stage = wf.originalCsvPath ? 'EXPORTED' : 'FAILED';
        wf.error = `${errCode}: ${errMsg}`;
      }
    }
    save();
    throw new AgentError(errCode);
  }
}

async function runWorkflowMovementStage(params: {
  execDir: string;
  doc: MovementCheckpointDocument;
  wf: WorkflowCheckpoint;
  config: AgentConfig;
  port: MovementSubprocessPort;
  retryUnresolved: boolean;
  maxRetries: number;
  retryDelayMs: number;
  logPath: string;
  errorLogPath: string;
  save: () => void;
}): Promise<void> {
  const { execDir, doc, wf, config, port, retryUnresolved, maxRetries, retryDelayMs, logPath, errorLogPath, save } = params;
  if (!wf.enabled) return;
  if (wf.stage === 'NO_OP') return;
  if (wf.stage === 'COMPLETED' && !retryUnresolved) return;

  if (wf.stage === 'COMPLETED' && retryUnresolved) {
    // Nothing unresolved to retry.
    return;
  }

  // If all exported rows were conflicting direction, do not invoke verified_movement.py.
  if (!wf.movementInputCsvPath) {
    wf.verifiedSuccessfulRecordIds = [];
    wf.unresolvedRecordIds = wf.conflictingRecords.map(c => c.id);
    wf.stage = 'FAILED';
    wf.error = wf.conflictingRecords.length > 0 ? 'CONFLICTING_MOVEMENT_DIRECTION' : (wf.error ?? 'NO_MOVEMENT_INPUT_CSV');
    wf.completedAt = new Date().toISOString();
    save();
    return;
  }

  const inputParsed = parseCsvFile(wf.movementInputCsvPath);
  if (wf.movementInputCsvChecksum && inputParsed.sha256 !== wf.movementInputCsvChecksum) {
    throw new AgentError('CSV_CHECKSUM_MISMATCH');
  }
  if (inputParsed.rows.length === 0) {
    wf.stage = wf.conflictingRecords.length > 0 || wf.invalidExportRecords > 0 ? 'FAILED' : 'NO_OP';
    wf.completedAt = new Date().toISOString();
    save();
    return;
  }

  if (port.inspectWeeklySync) {
    const syncCheck = await port.inspectWeeklySync();
    if (syncCheck.blocked) {
      wf.stage = 'FAILED';
      wf.error = syncCheck.reason ?? 'WEEKLY_SYNC_CONFLICT';
      save();
      throw new AgentError(wf.error);
    }
  }

  const movement = resolveMovementConfig(config);
  const movementArtifactsDir = path.join(execDir, 'movement_artifacts');
  const wfDir = path.join(execDir, wf.workflowKey);
  fs.mkdirSync(movementArtifactsDir, { recursive: true });
  fs.mkdirSync(wfDir, { recursive: true });

  const expectedExportIds = inputParsed.rows.map(r => r.id);
  let retryCount = 0;

  while (true) {
    const hasPriorAttempt = wf.movementAttempts.length > 0 ||
      fs.existsSync(path.join(movementArtifactsDir, doc.executionId, wf.movementWorkflow, 'movement_checkpoint.json'));
    const useRetryUnresolved = hasPriorAttempt && retryUnresolved;
    const useResume = hasPriorAttempt && !useRetryUnresolved;

    wf.stage = 'MOVING';
    wf.startedAt ??= new Date().toISOString();
    wf.error = null;
    save();

    const attemptStartedAt = new Date().toISOString();
    appendLogLine(logPath, 'INFO', 'movement-subprocess-start', {
      executionId: doc.executionId,
      workflow: wf.movementWorkflow,
      resume: useResume,
      retryUnresolved: useRetryUnresolved,
      attemptIndex: wf.movementAttempts.length + 1,
    });

    const res = await port.runMovement({
      workflow: wf.movementWorkflow,
      inputCsv: wf.movementInputCsvPath,
      executionId: doc.executionId,
      outputDir: movementArtifactsDir,
      musicRoot: movement.musicRoot,
      dryRun: false,
      resume: useResume,
      retryUnresolved: useRetryUnresolved,
    });

    const attemptFinishedAt = new Date().toISOString();
    const jsonObj = res.json && typeof res.json === 'object' ? (res.json as Record<string, any>) : null;
    const attemptDir = typeof jsonObj?.attempt_directory === 'string' ? jsonObj.attempt_directory : null;
    const reportPath = attemptDir ? path.join(attemptDir, 'movement_verification_report.json') : null;
    const errText = typeof jsonObj?.error === 'string' ? sanitizeText(jsonObj.error) : '';

    const attemptEntry: MovementAttemptEntry = {
      attemptNumber: typeof jsonObj?.attempt_number === 'number' ? jsonObj.attempt_number : wf.movementAttempts.length + 1,
      mode: useRetryUnresolved ? 'retry-unresolved' : useResume ? 'resume' : 'fresh',
      startedAt: attemptStartedAt,
      finishedAt: attemptFinishedAt,
      exitCode: res.exitCode,
      outcome: res.outcome,
      status: typeof jsonObj?.status === 'string' ? jsonObj.status : null,
      attemptDirectory: attemptDir,
      reportPath,
      error: errText || null,
    };
    wf.movementAttempts.push(attemptEntry);
    save();

    // Check if the movement subprocess failed before producing a valid report (e.g. lock busy, timeout, start-failed)
    const reportExists = Boolean(reportPath && fs.existsSync(reportPath));
    if (res.outcome !== 'closed' || !jsonObj || !reportExists || (jsonObj.status === 'FAILED' && errText)) {
      const failureCode = res.outcome === 'timeout'
        ? 'MOVEMENT_TIMEOUT'
        : res.outcome === 'start-failed'
          ? 'MOVEMENT_START_FAILED'
          : errText.includes('Weekly sync')
            ? 'WEEKLY_SYNC_CONFLICT'
            : 'MOVEMENT_SUBPROCESS_FAILED';

      appendLogLine(errorLogPath, 'ERROR', 'movement-subprocess-error', {
        executionId: doc.executionId,
        workflow: wf.movementWorkflow,
        failureCode,
        error: errText || `outcome=${res.outcome}, exit=${res.exitCode}`,
        stderr: res.stderrText,
      });

      if (retryCount < maxRetries && isTransientMovementFailure(failureCode, errText, res.outcome)) {
        retryCount++;
        wf.retryCounts.movement++;
        save();
        await pause(retryDelayMs * 2 ** (retryCount - 1));
        continue;
      }

      // If a report still exists alongside a partial/failed execution, validate it so partial facts are preserved,
      // unless the report itself is invalid.
      if (reportExists && reportPath) {
        try {
          const verified = validateAndReconcileMovementReport({
            reportPath,
            expectedExecutionId: doc.executionId,
            expectedWorkflow: wf.movementWorkflow,
            expectedInputChecksum: inputParsed.sha256,
            expectedExportIds,
            exitCode: res.exitCode,
            dryRun: false,
          });
          copyAttemptArtifactsToWorkflowDir(attemptDir!, wfDir);
          wf.downstreamAttemptDirectory = attemptDir;
          wf.downstreamReportPath = path.join(wfDir, 'movement_verification_report.json');
          finalizeWorkflowFromReport(wf, verified);
          wf.error = errText || failureCode;
          save();
          if ((wf.stage as MovementStage) === 'FAILED') throw new AgentError(failureCode);
          return;
        } catch (reportErr) {
          wf.stage = 'FAILED';
          wf.error = errorCode(reportErr);
          save();
          throw reportErr;
        }
      }

      wf.stage = 'FAILED';
      wf.error = errText ? `${failureCode}: ${errText}` : failureCode;
      save();
      throw new AgentError(failureCode);
    }

    wf.stage = 'VERIFYING';
    save();

    try {
      const verified = validateAndReconcileMovementReport({
        reportPath: reportPath!,
        expectedExecutionId: doc.executionId,
        expectedWorkflow: wf.movementWorkflow,
        expectedInputChecksum: inputParsed.sha256,
        expectedExportIds,
        exitCode: res.exitCode,
        dryRun: false,
      });

      copyAttemptArtifactsToWorkflowDir(attemptDir!, wfDir);
      wf.downstreamAttemptDirectory = attemptDir;
      wf.downstreamReportPath = path.join(wfDir, 'movement_verification_report.json');
      finalizeWorkflowFromReport(wf, verified);
      save();
      appendLogLine(logPath, 'INFO', 'movement-verification-complete', {
        executionId: doc.executionId,
        workflow: wf.movementWorkflow,
        stage: wf.stage,
        verifiedSuccessful: wf.verifiedSuccessfulRecordIds.length,
        unresolved: wf.unresolvedRecordIds.length,
      });
      return;
    } catch (verificationErr) {
      const vCode = errorCode(verificationErr);
      wf.stage = 'FAILED';
      wf.error = vCode;
      save();
      appendLogLine(errorLogPath, 'ERROR', 'movement-verification-failed', {
        executionId: doc.executionId,
        workflow: wf.movementWorkflow,
        code: vCode,
      });
      throw verificationErr;
    }
  }
}

function finalizeExecutionArtifacts(
  config: AgentConfig,
  root: string,
  execDir: string,
  doc: MovementCheckpointDocument,
): ConsolidatedVerificationReport {
  doc.finishedAt = new Date().toISOString();
  if (!doc.overallStatus || ['PENDING', 'RUNNING', 'INTERRUPTED'].includes(doc.overallStatus)) {
    doc.overallStatus = computeOverallStatus(doc);
  }
  saveCheckpoint(execDir, doc);
  saveExecutionManifest(execDir, config, doc);

  const report = buildConsolidatedReport(doc, execDir);
  const md = renderConsolidatedMarkdown(report);
  atomicWriteFile(path.join(execDir, 'verification_report.json'), `${JSON.stringify(report, null, 2)}\n`);
  atomicWriteFile(path.join(execDir, 'verification_summary.md'), md);

  updateStateIndex(config, root, report);
  updateUnresolvedLedger(config, root, doc);

  const { logDirectory } = storagePaths(config, root);
  fs.mkdirSync(logDirectory, { recursive: true });
  atomicWriteFile(
    path.join(logDirectory, `moving_master_skipped_new_${doc.executionId}.json`),
    `${JSON.stringify(report, null, 2)}\n`,
  );

  return report;
}

async function runExistingExecution(params: {
  config: AgentConfig;
  root: string;
  execDir: string;
  doc: MovementCheckpointDocument;
  port: MovementSubprocessPort;
  retryUnresolved: boolean;
  onlyWorkflow?: WorkflowSelection;
  maxRetries: number;
  retryDelayMs: number;
  lockStaleMs: number;
}): Promise<ConsolidatedVerificationReport> {
  const { config, root, execDir, doc, port, retryUnresolved, onlyWorkflow, maxRetries, retryDelayMs, lockStaleMs } = params;
  const execLock = acquireScopeLock(path.join(execDir, 'execution.lock.json'), `${doc.executionId}_exec`, lockStaleMs);
  const logPath = path.join(execDir, 'execution.log');
  const errorLogPath = path.join(execDir, 'error.log');

  let interrupted = false;
  const onSignal = () => { interrupted = true; };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const save = () => {
    execLock.heartbeat();
    saveCheckpoint(execDir, doc);
  };

  try {
    if (doc.overallStatus === 'RUNNING') {
      doc.overallStatus = 'INTERRUPTED';
      appendLogLine(logPath, 'WARN', 'reconciled-interrupted-execution', { executionId: doc.executionId });
    }
    doc.overallStatus = 'RUNNING';
    doc.errorCode = null;
    doc.errorMessage = null;
    save();
    saveExecutionManifest(execDir, config, doc);

    try {
      await runExportStage({ execDir, doc, config, port, maxRetries, retryDelayMs, logPath, errorLogPath, save });
      if (interrupted) throw new AgentError('EXECUTION_INTERRUPTED');

      verifyRetainedCsvsBeforeMovement(doc);
      detectCrossWorkflowConflicts(execDir, doc);
      save();
      saveExecutionManifest(execDir, config, doc);

      // Sequential movement execution: Workflow A then Workflow B.
      if (!onlyWorkflow || onlyWorkflow === 'all' || onlyWorkflow === 'move-to-master') {
        await runWorkflowMovementStage({
          execDir, doc, wf: doc.workflows.workflow_a, config, port, retryUnresolved, maxRetries, retryDelayMs, logPath, errorLogPath, save,
        });
      }
      if (interrupted) throw new AgentError('EXECUTION_INTERRUPTED');

      if (!onlyWorkflow || onlyWorkflow === 'all' || onlyWorkflow === 'move-to-skipped-new') {
        await runWorkflowMovementStage({
          execDir, doc, wf: doc.workflows.workflow_b, config, port, retryUnresolved, maxRetries, retryDelayMs, logPath, errorLogPath, save,
        });
      }

      doc.overallStatus = computeOverallStatus(doc);
    } catch (err) {
      const code = errorCode(err);
      doc.errorCode = code;
      doc.errorMessage = err instanceof Error ? sanitizeText(err.message) : code;
      doc.overallStatus = interrupted ? 'INTERRUPTED' : computeOverallStatus(doc);
      appendLogLine(errorLogPath, 'ERROR', 'execution-failed', {
        executionId: doc.executionId,
        code,
        status: doc.overallStatus,
      });
    }

    return finalizeExecutionArtifacts(config, root, execDir, doc);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (doc.overallStatus === 'RUNNING') {
      doc.overallStatus = 'INTERRUPTED';
      saveCheckpoint(execDir, doc);
    }
    execLock.release();
  }
}

async function runDryRunPreview(options: MovementRunOptions): Promise<ConsolidatedVerificationReport> {
  const config = options.config;
  const root = options.root ?? projectRoot;
  const movement = resolveMovementConfig(config);
  const port = options.port ?? createDefaultMovementPort(config);
  const workflowSelection: WorkflowSelection = options.workflow ?? 'all';
  const target: MovementTarget = options.target ?? 'local';
  const now = options.now ?? new Date();
  const timestampPrefix = formatLocalTimestamp(now);
  const executionId = options.executionId ?? `${timestampPrefix}_dryrun`;
  const startedAt = now.toISOString();
  const preservedUnresolved = countPreservedUnresolved(config, root);

  const doc = createCheckpointDoc({
    executionId,
    timestampPrefix,
    workflowSelection,
    target,
    dryRun: true,
    previousExecutionRecovery: {
      detected: false,
      previousExecutionId: null,
      action: preservedUnresolved > 0 ? 'preserved_permanent_unresolved' : 'none',
      outcome: null,
      preservedUnresolvedCount: preservedUnresolved,
    },
    startedAt,
  });

  if (options.executionId) {
    assertSafeExecutionId(options.executionId);
    const existingDir = path.join(movementExecutionsRoot(config, root), options.executionId);
    if (!fs.existsSync(path.join(existingDir, 'checkpoint.json'))) {
      throw new AgentError('EXECUTION_NOT_FOUND');
    }
    const existing = loadCheckpoint(existingDir);
    const tempOut = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-movement-dryrun-'));
    try {
      for (const wfKey of ['workflow_a', 'workflow_b'] as const) {
        const srcWf = existing.workflows[wfKey];
        const dstWf = doc.workflows[wfKey];
        dstWf.enabled = srcWf.enabled;
        dstWf.pendingDatabaseRecords = srcWf.pendingDatabaseRecords;
        dstWf.exportedRecords = srcWf.exportedRecords;
        dstWf.databaseAcknowledgments = srcWf.databaseAcknowledgments;
        dstWf.invalidExportRecords = srcWf.invalidExportRecords;
        dstWf.originalCsvPath = srcWf.originalCsvPath;
        dstWf.csvChecksum = srcWf.csvChecksum;
        dstWf.conflictingRecords = srcWf.conflictingRecords;

        if (!srcWf.enabled || !srcWf.originalCsvPath) continue;
        const parsed = parseCsvFile(srcWf.originalCsvPath);
        if (srcWf.csvChecksum && parsed.sha256 !== srcWf.csvChecksum) {
          throw new AgentError('CSV_CHECKSUM_MISMATCH');
        }
        const inputCsv = srcWf.movementInputCsvPath ?? srcWf.originalCsvPath;
        const res = await port.runMovement({
          workflow: srcWf.movementWorkflow,
          inputCsv,
          executionId: `${existing.executionId}_dryrun`,
          outputDir: tempOut,
          musicRoot: movement.musicRoot,
          dryRun: true,
          resume: false,
          retryUnresolved: false,
        });
        const obj = res.json && typeof res.json === 'object' ? (res.json as Record<string, any>) : null;
        const attemptDir = typeof obj?.attempt_directory === 'string' ? obj.attempt_directory : null;
        if (attemptDir && fs.existsSync(path.join(attemptDir, 'movement_verification_report.json'))) {
          dstWf.verifiedReport = JSON.parse(
            fs.readFileSync(path.join(attemptDir, 'movement_verification_report.json'), 'utf8'),
          ) as SubprocessMovementReport;
        }
      }
      doc.finishedAt = new Date().toISOString();
      doc.overallStatus = computeOverallStatus(doc);
      return buildConsolidatedReport(doc, existingDir);
    } finally {
      fs.rmSync(tempOut, { recursive: true, force: true });
    }
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-export-dryrun-'));
  try {
    const wfArg: 'master' | 'skipped_new' | 'both' =
      workflowSelection === 'move-to-master' ? 'master'
        : workflowSelection === 'move-to-skipped-new' ? 'skipped_new'
          : 'both';
    const res = await port.runExport({
      workflow: wfArg,
      outDir: path.join(tempDir, 'exports'),
      historyDir: path.join(tempDir, 'history'),
      executionId,
      timestampPrefix,
      target,
      dryRun: true,
      resume: false,
    });
    const envelope = res.json && typeof res.json === 'object' ? (res.json as Record<string, any>) : null;
    if (res.outcome !== 'closed' || res.exitCode !== 0 || !envelope || !Array.isArray(envelope.results)) {
      const code = typeof envelope?.errorCode === 'string' ? envelope.errorCode : 'EXPORT_DRY_RUN_FAILED';
      throw new AgentError(code);
    }
    for (const item of (envelope as ExportEnvelope).results) {
      const wf = item.workflow === 'master' ? doc.workflows.workflow_a : doc.workflows.workflow_b;
      wf.pendingDatabaseRecords = item.pendingCount;
      wf.exportedRecords = item.wouldExportCount;
      wf.databaseAcknowledgments = item.acknowledgedCount;
      wf.invalidExportRecords = item.invalidCount;
      wf.exportErrors = item.errors ?? [];
      wf.stage = item.wouldExportCount > 0 ? 'PENDING' : 'NO_OP';
    }
    doc.finishedAt = new Date().toISOString();
    doc.overallStatus = computeOverallStatus(doc);
    return buildConsolidatedReport(doc, path.join(movementExecutionsRoot(config, root), executionId));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Main entry point for executing, resuming, or retrying moving_master_skipped_new_agent.
 */
export async function executeMovementAgent(options: MovementRunOptions): Promise<ConsolidatedVerificationReport> {
  if (options.dryRun) {
    return runDryRunPreview(options);
  }

  const config = options.config;
  const root = options.root ?? projectRoot;
  const movement = resolveMovementConfig(config);
  const lockStaleMs = options.lockStaleMs ?? movement.lockStaleMs;
  const maxRetries = options.maxRetries ?? movement.maxRetries;
  const retryDelayMs = options.retryDelayMs ?? movement.retryDelayMs;
  const port = options.port ?? createDefaultMovementPort(config);
  const workflowSelection: WorkflowSelection = options.workflow ?? 'all';
  const target: MovementTarget = options.target ?? 'local';
  const now = options.now ?? new Date();

  const agentRoot = movementAgentRoot(config, root);
  const executionsRoot = movementExecutionsRoot(config, root);
  const agentLock = acquireScopeLock(path.join(agentRoot, 'agent.lock.json'), randomUUID(), lockStaleMs);

  try {
    // Explicit resume / retry-failed / execution-id path
    if (options.resume || options.retryFailed || options.executionId) {
      let targetDir: string | null = null;
      if (options.executionId) {
        assertSafeExecutionId(options.executionId);
        const candidate = path.join(executionsRoot, options.executionId);
        if (!fs.existsSync(path.join(candidate, 'checkpoint.json'))) {
          throw new AgentError('EXECUTION_NOT_FOUND');
        }
        targetDir = candidate;
      } else {
        for (const dir of listExecutionDirsNewestFirst(executionsRoot)) {
          const doc = loadCheckpoint(dir);
          if (isResumableExplicitly(doc, dir, lockStaleMs)) {
            targetDir = dir;
            break;
          }
        }
      }

      if (!targetDir) {
        const timestampPrefix = formatLocalTimestamp(now);
        const noOpDoc = createCheckpointDoc({
          executionId: `${timestampPrefix}_noop`,
          timestampPrefix,
          workflowSelection,
          target,
          dryRun: false,
          previousExecutionRecovery: {
            detected: false,
            previousExecutionId: null,
            action: 'none',
            outcome: 'NO_INCOMPLETE_EXECUTION',
            preservedUnresolvedCount: countPreservedUnresolved(config, root),
          },
          startedAt: now.toISOString(),
        });
        noOpDoc.overallStatus = 'NO_OP';
        noOpDoc.finishedAt = new Date().toISOString();
        return buildConsolidatedReport(noOpDoc, path.join(executionsRoot, noOpDoc.executionId));
      }

      const doc = loadCheckpoint(targetDir);
      return await runExistingExecution({
        config,
        root,
        execDir: targetDir,
        doc,
        port,
        retryUnresolved: Boolean(options.retryFailed),
        onlyWorkflow: options.workflow,
        maxRetries,
        retryDelayMs,
        lockStaleMs,
      });
    }

    // Normal fresh run: Step 2 & 3 — detect incomplete previous executions and resume unfinished work first.
    let previousRecovery: PreviousExecutionRecovery = {
      detected: false,
      previousExecutionId: null,
      action: 'none',
      outcome: null,
      preservedUnresolvedCount: countPreservedUnresolved(config, root),
    };

    for (const prevDir of listExecutionDirsNewestFirst(executionsRoot)) {
      const prevDoc = loadCheckpoint(prevDir);
      if (isInterruptedOrIncompleteForAutoResume(prevDoc, prevDir, lockStaleMs)) {
        const prevReport = await runExistingExecution({
          config,
          root,
          execDir: prevDir,
          doc: prevDoc,
          port,
          retryUnresolved: false,
          maxRetries,
          retryDelayMs,
          lockStaleMs,
        });
        previousRecovery = {
          detected: true,
          previousExecutionId: prevDoc.executionId,
          action: prevReport.status === 'FAILED' ? 'failed' : 'resumed',
          outcome: prevReport.status,
          preservedUnresolvedCount: countPreservedUnresolved(config, root),
        };
        if (prevReport.status === 'FAILED' && prevReport.errorCode &&
          ['CSV_CHECKSUM_MISMATCH', 'WEEKLY_SYNC_CONFLICT', 'WEEKLY_SYNC_LOCK_ACTIVE', 'SUPERVISOR_RECOVERY_REQUIRED']
            .includes(prevReport.errorCode)) {
          throw new AgentError(prevReport.errorCode);
        }
        break;
      }
      if (prevDoc.overallStatus === 'PARTIALLY_COMPLETED') {
        previousRecovery = {
          detected: true,
          previousExecutionId: prevDoc.executionId,
          action: 'preserved_permanent_unresolved',
          outcome: prevDoc.overallStatus,
          preservedUnresolvedCount: countPreservedUnresolved(config, root),
        };
        break;
      }
    }

    // Step 4: Allocate new execution ID and run new export + movement.
    const timestampPrefix = formatLocalTimestamp(now);
    let executionId = timestampPrefix;
    let suffix = 1;
    while (fs.existsSync(path.join(executionsRoot, executionId))) {
      executionId = `${timestampPrefix}_${String(suffix++).padStart(2, '0')}`;
    }

    const execDir = path.join(executionsRoot, executionId);
    fs.mkdirSync(path.join(execDir, 'exports'), { recursive: true });
    fs.mkdirSync(path.join(execDir, 'export_history'), { recursive: true });
    fs.mkdirSync(path.join(execDir, 'movement_artifacts'), { recursive: true });
    fs.mkdirSync(path.join(execDir, 'workflow_a'), { recursive: true });
    fs.mkdirSync(path.join(execDir, 'workflow_b'), { recursive: true });

    const doc = createCheckpointDoc({
      executionId,
      timestampPrefix,
      workflowSelection,
      target,
      dryRun: false,
      previousExecutionRecovery: previousRecovery,
      startedAt: now.toISOString(),
    });
    saveCheckpoint(execDir, doc);
    saveExecutionManifest(execDir, config, doc);

    return await runExistingExecution({
      config,
      root,
      execDir,
      doc,
      port,
      retryUnresolved: false,
      maxRetries,
      retryDelayMs,
      lockStaleMs,
    });
  } finally {
    agentLock.release();
  }
}

/**
 * Strictly read-only status lookup. Never creates directories or mutates checkpoints.
 */
export function getMovementStatus(config: AgentConfig, executionId?: string, root = projectRoot) {
  if (executionId !== undefined) assertSafeExecutionId(executionId);
  const movement = resolveMovementConfig(config);
  const executionsRoot = movementExecutionsRoot(config, root);
  const dirs = executionId
    ? (fs.existsSync(path.join(executionsRoot, executionId, 'checkpoint.json'))
        ? [path.join(executionsRoot, executionId)]
        : [])
    : listExecutionDirsNewestFirst(executionsRoot);

  if (executionId && dirs.length === 0) {
    throw new AgentError('EXECUTION_NOT_FOUND');
  }

  const latestDir = dirs[0];
  if (!latestDir) {
    return {
      status: 'not-started' as const,
      executionId: null,
      preservedUnresolvedCount: countPreservedUnresolved(config, root),
      checkpoint: null,
    };
  }

  const doc = loadCheckpoint(latestDir);
  const effStatus = effectiveStatus(doc, latestDir, movement.lockStaleMs);
  const summaryPath = path.join(latestDir, 'verification_summary.md');
  const reportPath = path.join(latestDir, 'verification_report.json');

  return {
    status: effStatus,
    recordedStatus: doc.overallStatus,
    staleRunningDetected: doc.overallStatus === 'RUNNING' && effStatus === 'INTERRUPTED',
    executionId: doc.executionId,
    workflowSelection: doc.workflowSelection,
    target: doc.target,
    startedAt: doc.startedAt,
    finishedAt: doc.finishedAt,
    updatedAt: doc.updatedAt,
    checkpointPath: path.join(latestDir, 'checkpoint.json'),
    verificationReportPath: fs.existsSync(reportPath) ? reportPath : null,
    verificationSummaryPath: fs.existsSync(summaryPath) ? summaryPath : null,
    preservedUnresolvedCount: countPreservedUnresolved(config, root),
    workflows: {
      workflow_a: {
        enabled: doc.workflows.workflow_a.enabled,
        stage: doc.workflows.workflow_a.stage,
        verifiedSuccessful: doc.workflows.workflow_a.verifiedSuccessfulRecordIds.length,
        unresolved: doc.workflows.workflow_a.unresolvedRecordIds.length,
        conflicting: doc.workflows.workflow_a.conflictingRecords.length,
      },
      workflow_b: {
        enabled: doc.workflows.workflow_b.enabled,
        stage: doc.workflows.workflow_b.stage,
        verifiedSuccessful: doc.workflows.workflow_b.verifiedSuccessfulRecordIds.length,
        unresolved: doc.workflows.workflow_b.unresolvedRecordIds.length,
        conflicting: doc.workflows.workflow_b.conflictingRecords.length,
      },
    },
  };
}

/**
 * Strictly read-only execution history listing.
 */
export function getMovementHistory(config: AgentConfig, limit = 20, root = projectRoot) {
  const movement = resolveMovementConfig(config);
  const executionsRoot = movementExecutionsRoot(config, root);
  const dirs = listExecutionDirsNewestFirst(executionsRoot).slice(0, Math.max(1, limit));

  const items = dirs.map(dir => {
    const doc = loadCheckpoint(dir);
    const effStatus = effectiveStatus(doc, dir, movement.lockStaleMs);
    const reportPath = path.join(dir, 'verification_report.json');
    let report: ConsolidatedVerificationReport | null = null;
    if (fs.existsSync(reportPath)) {
      try {
        report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as ConsolidatedVerificationReport;
      } catch {
        report = null;
      }
    }
    return {
      executionId: doc.executionId,
      status: effStatus,
      recordedStatus: doc.overallStatus,
      workflowSelection: doc.workflowSelection,
      target: doc.target,
      startedAt: doc.startedAt,
      finishedAt: doc.finishedAt,
      errorCode: doc.errorCode,
      exported: report?.overall.exportedRecords ?? (doc.workflows.workflow_a.exportedRecords + doc.workflows.workflow_b.exportedRecords),
      verifiedSuccessful: report?.overall.totalVerifiedSuccessful ?? (doc.workflows.workflow_a.verifiedSuccessfulRecordIds.length + doc.workflows.workflow_b.verifiedSuccessfulRecordIds.length),
      unresolved: report?.overall.totalUnresolved ?? (doc.workflows.workflow_a.unresolvedRecordIds.length + doc.workflows.workflow_b.unresolvedRecordIds.length),
      verificationReportPath: fs.existsSync(reportPath) ? reportPath : null,
    };
  });

  return {
    totalExecutions: listExecutionDirsNewestFirst(executionsRoot).length,
    preservedUnresolvedCount: countPreservedUnresolved(config, root),
    executions: items,
  };
}

/**
 * Strictly read-only verification summary lookup.
 */
export function getMovementSummary(config: AgentConfig, executionId?: string, root = projectRoot) {
  if (executionId !== undefined) assertSafeExecutionId(executionId);
  const movement = resolveMovementConfig(config);
  const executionsRoot = movementExecutionsRoot(config, root);
  const dirs = executionId
    ? (fs.existsSync(path.join(executionsRoot, executionId, 'checkpoint.json'))
        ? [path.join(executionsRoot, executionId)]
        : [])
    : listExecutionDirsNewestFirst(executionsRoot);

  if (executionId && dirs.length === 0) {
    throw new AgentError('EXECUTION_NOT_FOUND');
  }
  const targetDir = dirs[0];
  if (!targetDir) {
    return { status: 'not-started' as const, executionId: null, report: null, markdown: null };
  }

  const doc = loadCheckpoint(targetDir);
  const effStatus = effectiveStatus(doc, targetDir, movement.lockStaleMs);
  const reportPath = path.join(targetDir, 'verification_report.json');
  const summaryPath = path.join(targetDir, 'verification_summary.md');
  const report = fs.existsSync(reportPath)
    ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) as ConsolidatedVerificationReport
    : buildConsolidatedReport(doc, targetDir);
  report.status = effStatus;
  const markdown = fs.existsSync(summaryPath) && effStatus === doc.overallStatus
    ? fs.readFileSync(summaryPath, 'utf8')
    : renderConsolidatedMarkdown(report);

  return {
    status: report.status,
    executionId: doc.executionId,
    verificationReportPath: fs.existsSync(reportPath) ? reportPath : null,
    verificationSummaryPath: fs.existsSync(summaryPath) ? summaryPath : null,
    report,
    markdown,
  };
}
