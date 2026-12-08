import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireScopeLock, atomicWriteFile } from './checkpoint.ts';
import { reportStage } from './run-report.ts';
import { localCompactTimestamp, localTimestamp } from './week.ts';
import type { Target } from './checkpoint.ts';
import { AgentError, errorCode, isWithin, projectRoot, requireValue, resolvePhysical, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';
import { MAX_PULSE_CSV_BYTES, pulseDrive, PulseReadError } from './pulse-drive.ts';
import type { PulseDrive, PulseDriveFile } from './pulse-drive.ts';
import { runSupervisorProcess } from './supervisor-process.ts';
import { databaseTargetIdentity, resolveDatabaseUrl } from './database-target.ts';

const ENTRY_POINT = 'scripts/pulse-import.js';
const MAX_APPLY_ATTEMPTS = 2;
const PULSE_START_DELAY_MS = 5 * 60_000;
// Preserve existing local ledger scopes so a credential change cannot replay old Drive files.
const localScopeOrigins = { local: 'http://127.0.0.1:54321', 'local-test': 'http://127.0.0.1:57421' };
const fileIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const codePattern = /^[A-Z][A-Z_0-9]{1,80}$/;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

interface ReviewedRow {
  row: number;
  review_token: string;
  payload: { id: string; [key: string]: unknown };
}

type ImportRequest = { action: 'review'; csv: string; startsAt: string } | { action: 'apply' | 'inspect'; batch: ReviewedRow[] };
type ImportResponse =
  | { status: 'reviewed'; batch: ReviewedRow[] }
  | { status: 'no-change' | 'applied'; count: number }
  | { status: 'invalid'; rows: number[] }
  | { status: 'satisfied' | 'unchanged' | 'changed' }
  | { status: 'error' | 'rejected' | 'unknown'; code: string };

interface LedgerEntry {
  fileId: string;
  name: string;
  sha256: string;
  status: 'pending' | 'successful' | 'skipped' | 'failed';
  archive?: { folderId: string; status: 'pending' | 'moved'; code?: string };
  code: string;
  attempts: number;
  batch?: ReviewedRow[];
  acknowledged?: boolean;
  hold?: boolean;
  rowCount?: number;
  startsAt?: string;
  invalidRows?: number[];
}

type FileStatus = 'successful' | 'skipped' | 'failed' | 'unresolved' | 'ready';
interface FileResult {
  fileId: string;
  name: string;
  status: FileStatus;
  code: string;
  rowCount?: number;
  startsAt?: string;
  invalidRows?: number[];
}

interface PulseRunOptions {
  config: AgentConfig;
  target: Target;
  root?: string;
  dryRun?: boolean;
  retryFailed?: boolean;
  drive?: PulseDrive;
  importer?: (request: ImportRequest) => Promise<ImportResponse>;
  retryDelayMs?: number;
}

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isReviewedBatch(value: unknown): value is ReviewedRow[] {
  return Array.isArray(value) && value.length > 0 && value.every(item => object(item)
    && positiveInteger(item.row) && typeof item.review_token === 'string' && /^[a-f0-9]{32}$/.test(item.review_token)
    && object(item.payload) && typeof item.payload.id === 'string' && uuidPattern.test(item.payload.id))
    && new Set(value.map(item => item.row)).size === value.length
    && new Set(value.map(item => item.payload.id.toLowerCase())).size === value.length;
}

function isResponse(value: unknown, request: ImportRequest): value is ImportResponse {
  if (!object(value)) return false;
  const { status, code } = value;
  if (status === 'error') return typeof code === 'string' && codePattern.test(code);
  if (request.action === 'inspect') return status === 'satisfied' || status === 'unchanged' || status === 'changed';
  if (request.action === 'apply') {
    if (status === 'rejected' || status === 'unknown') return typeof code === 'string' && codePattern.test(code);
    return status === 'applied' && value.count === request.batch.length;
  }
  if (status === 'reviewed') return isReviewedBatch(value.batch);
  if (status === 'invalid') return Array.isArray(value.rows) && value.rows.length > 0 && value.rows.every(positiveInteger);
  return status === 'no-change' && positiveInteger(value.count);
}

export function pulseScope(config: AgentConfig, target: Target, root: string) {
  const pulse = config.pulseImport;
  requireValue(pulse, 'PULSE_IMPORT_NOT_CONFIGURED');
  const databaseUrl = resolveDatabaseUrl(config, target);
  requireValue(databaseUrl, target === 'production' ? 'PRODUCTION_TARGET_NOT_CONFIGURED' : 'DATABASE_TARGET_NOT_CONFIGURED');
  const identity = target === 'production' ? databaseTargetIdentity(databaseUrl) : localScopeOrigins[target];
  const storage = storagePaths(config, root);
  const key = `${target}-${createHash('sha256').update(identity).digest('hex').slice(0, 16)}`;
  const state = resolvePhysical(path.join(storage.stateDirectory, 'pulse_import_agent', key));
  const logs = resolvePhysical(path.join(storage.logDirectory, 'pulse_import_agent', key));
  requireValue(isWithin(storage.stateDirectory, state) && isWithin(storage.logDirectory, logs), 'UNSAFE_PULSE_STORAGE');
  return { pulse, databaseUrl, state, logs, ledgerPath: path.join(state, 'ledger.json'), latestPath: path.join(logs, 'latest.json') };
}

function readLedger(filename: string): LedgerEntry[] {
  if (!fs.existsSync(filename)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filename, 'utf8'));
    requireValue(raw.version === 1 && Array.isArray(raw.files) && raw.files.every((item: unknown) => object(item)
      && typeof item.fileId === 'string' && fileIdPattern.test(item.fileId) && typeof item.name === 'string'
      && typeof item.sha256 === 'string' && hashPattern.test(item.sha256) && typeof item.code === 'string'
      && codePattern.test(item.code) && Number.isInteger(item.attempts) && Number(item.attempts) >= 0
      && (item.archive === undefined || (object(item.archive) && typeof item.archive.folderId === 'string'
        && fileIdPattern.test(item.archive.folderId) && ['pending', 'moved'].includes(String(item.archive.status))
        && (item.archive.code === undefined || (typeof item.archive.code === 'string' && codePattern.test(item.archive.code)))))
      && (item.status === 'pending' ? isReviewedBatch(item.batch) : ['successful', 'skipped', 'failed'].includes(String(item.status)))), 'INVALID_PULSE_LEDGER');
    return raw.files;
  } catch {
    throw new AgentError('INVALID_PULSE_LEDGER');
  }
}

function createImporter(config: AgentConfig, target: Target, databaseUrl: string) {
  const checkout = config.importer.checkout;
  const entryPoint = resolvePhysical(path.join(checkout, ENTRY_POINT));
  const command = { executable: config.importer.executable, args: [...config.importer.args, entryPoint], cwd: checkout };
  return async (request: ImportRequest): Promise<ImportResponse> => {
    requireValue(isWithin(resolvePhysical(checkout), entryPoint) && fs.existsSync(entryPoint), 'PULSE_IMPORTER_NOT_FOUND');
    const result = await runSupervisorProcess(command, 90_000, { ...request, target, databaseUrl }, 12 * 1024 * 1024);
    if (result.diagnostics.outcome === 'timeout') throw new PulseReadError('PULSE_IMPORTER_TIMEOUT');
    requireValue(result.diagnostics.exitCode === 0 && isResponse(result.json, request), 'PULSE_IMPORTER_INVALID_RESULT');
    if (request.action !== 'apply' && result.json.status === 'error' && result.json.code === 'PULSE_READ_UNAVAILABLE') {
      throw new PulseReadError(result.json.code);
    }
    return result.json;
  };
}

function saveJson(filename: string, data: unknown) {
  atomicWriteFile(filename, `${JSON.stringify(data, null, 2)}\n`);
}

function cleanName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 240);
}

export function getPulseStatus(config: AgentConfig, target: Target, root = projectRoot) {
  const scope = pulseScope(config, target, root);
  const entries = readLedger(scope.ledgerPath);
  const latest = fs.existsSync(scope.latestPath) ? JSON.parse(fs.readFileSync(scope.latestPath, 'utf8')) : null;
  const pending = entries.filter(item => item.status === 'pending');
  const pendingMoves = entries.filter(item => item.archive?.status === 'pending')
    .map(({ fileId, name, archive }) => ({ fileId, name, ...archive }));
  return {
    status: pending.length || pendingMoves.length ? 'attention-required' : latest?.status ?? 'not-started',
    target,
    latest,
    pendingMoves,
    pending: pending.map(({ fileId, name, code, attempts, hold }) => ({ fileId, name, code, attempts, hold: Boolean(hold) })),
  };
}

export async function executePulseImport(options: PulseRunOptions) {
  const { config, target, root = projectRoot, dryRun = false, retryFailed = false } = options;
  const scope = pulseScope(config, target, root);
  const runId = `${localCompactTimestamp()}-${randomUUID()}`;
  const lockPath = path.join(scope.state, 'run.lock.json');
  const lock = acquireScopeLock(lockPath, runId);
  const heartbeat = setInterval(lock.heartbeat, 15_000).unref();
  try {
    const ledger = readLedger(scope.ledgerPath);
    const importCsv = options.importer ?? createImporter(config, target, scope.databaseUrl);
    const files: FileResult[] = [];
    const moves: { fileId: string; name: string; folderId: string; status: 'pending' | 'moved'; code?: string }[] = [];
    const previewedHashes = new Set<string>();
    const startedAt = localTimestamp();
    const logPath = path.join(scope.logs, `${runId}.jsonl`);
    fs.mkdirSync(scope.logs, { recursive: true });

    function log(event: string, details: object = {}) {
      if (['run-started', 'run-error', 'run-finished'].includes(event)) reportStage(event);
      fs.appendFileSync(logPath, `${JSON.stringify({ at: localTimestamp(), runId, event, ...details })}\n`, { mode: 0o600 });
    }

    function record(result: FileResult) {
      files.push(result);
      log('file-result', result);
    }

    function persist() {
      requireValue(JSON.parse(fs.readFileSync(lockPath, 'utf8')).runId === runId, 'PULSE_RUN_LOCK_LOST');
      saveJson(scope.ledgerPath, { version: 1, files: ledger });
    }

    function entryResult(entry: LedgerEntry): FileResult {
      const { fileId, name, status, code, rowCount, startsAt, invalidRows } = entry;
      return { fileId, name, status: status === 'pending' ? 'unresolved' : status, code, rowCount, startsAt, invalidRows };
    }

    async function read<T>(action: string, operation: () => Promise<T>, fileId?: string): Promise<T> {
      for (let attempt = 1; ; attempt++) {
        try { return await operation(); }
        catch (error) {
          if (!(error instanceof PulseReadError) || attempt >= 3) throw error;
          log('read-retry', { action, fileId, attempt, code: error.code });
          await delay((options.retryDelayMs ?? 500) * 2 ** (attempt - 1));
        }
      }
    }

    function unresolved(entry: LedgerEntry, code: string, hold = false) {
      entry.code = code;
      entry.hold = hold || entry.hold;
      persist();
      return entryResult(entry);
    }

    async function inspect(entry: LedgerEntry) {
      try {
        return await read('inspect', () => importCsv({ action: 'inspect', batch: entry.batch! }), entry.fileId);
      } catch (error) {
        return { status: 'error' as const, code: errorCode(error) };
      }
    }

    function finish(entry: LedgerEntry) {
      entry.status = 'successful';
      entry.code = entry.acknowledged ? 'IMPORTED_AND_VERIFIED' : 'RECOVERED_VERIFIED_STATE';
      delete entry.batch;
      delete entry.hold;
      persist();
      return entryResult(entry);
    }

    async function apply(entry: LedgerEntry): Promise<FileResult> {
      entry.attempts++;
      entry.code = 'PULSE_APPLY_PENDING';
      persist();
      log('apply-dispatched', { fileId: entry.fileId, attempt: entry.attempts });
      let response: ImportResponse;
      try { response = await importCsv({ action: 'apply', batch: entry.batch! }); }
      catch (error) { return unresolved(entry, errorCode(error)); }
      if (response.status === 'error') {
        // The importer reports errors outside its apply block only before calling the RPC.
        entry.attempts--;
        return unresolved(entry, response.code);
      }
      if (response.status !== 'applied') {
        const code = 'code' in response ? response.code : 'PULSE_APPLY_UNCONFIRMED';
        return unresolved(entry, code, response.status === 'rejected');
      }
      entry.acknowledged = true;
      entry.hold = false;
      entry.code = 'PULSE_READBACK_PENDING';
      persist();
      const observed = await inspect(entry);
      if (observed.status === 'satisfied') return finish(entry);
      return observed.status === 'error' ? unresolved(entry, observed.code)
        : unresolved(entry, 'PULSE_READBACK_MISMATCH', true);
    }

    async function recover(entry: LedgerEntry) {
      if (entry.hold && !retryFailed) return entryResult(entry);
      const observed = await inspect(entry);
      if (observed.status === 'satisfied') return finish(entry);
      if (observed.status === 'error') return unresolved(entry, observed.code);
      if (entry.acknowledged) return unresolved(entry, 'PULSE_READBACK_MISMATCH', true);
      if (observed.status !== 'unchanged') return unresolved(entry, 'PULSE_REVIEW_STATE_CHANGED', true);
      if (entry.attempts >= MAX_APPLY_ATTEMPTS) return unresolved(entry, 'PULSE_APPLY_RETRY_EXHAUSTED', true);
      return apply(entry);
    }

    async function processFile(drive: PulseDrive, file: PulseDriveFile): Promise<FileResult> {
      const identity = { fileId: file.id, name: cleanName(file.name) };
      const previousId = ledger.find(entry => entry.fileId === file.id && entry.status !== 'failed');
      if (previousId) return { ...identity, status: previousId.status === 'pending' ? 'unresolved' : 'skipped',
        code: previousId.status === 'pending' ? previousId.code : 'DRIVE_FILE_ALREADY_PROCESSED' };

      let bytes: Buffer;
      try { bytes = await read('download', () => drive.download(file), file.id); }
      catch (error) { return { ...identity, status: 'failed', code: errorCode(error) }; }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (previewedHashes.has(sha256)) return { ...identity, status: 'skipped', code: 'DUPLICATE_CSV_CONTENT' };
      const sameContent = ledger.find(entry => entry.sha256 === sha256 && entry.status !== 'failed');
      if (sameContent) {
        if (sameContent.status === 'pending') return { ...identity, status: 'unresolved', code: 'IDENTICAL_CONTENT_AWAITING_RECOVERY' };
        const duplicate = { ...identity, sha256, status: 'skipped' as const, code: 'DUPLICATE_CSV_CONTENT', attempts: 0 };
        if (!dryRun) {
          ledger.push(duplicate);
          persist();
        }
        return entryResult(duplicate);
      }
      const failed = ledger.find(entry => entry.fileId === file.id && entry.sha256 === sha256 && entry.status === 'failed');
      if (failed && !retryFailed && !dryRun) return entryResult(failed);

      function saveOutcome(entry: LedgerEntry, status: LedgerEntry['status'], code: string) {
        entry.status = status;
        entry.code = code;
        if (!dryRun) {
          if (!failed) ledger.push(entry);
          persist();
        }
        return entryResult(entry);
      }

      const entry: LedgerEntry = failed ?? { ...identity, sha256, attempts: 0, status: 'pending', code: 'PULSE_REVIEW_PENDING' };
      let csv: string;
      try {
        requireValue(bytes.length <= MAX_PULSE_CSV_BYTES, 'PULSE_CSV_TOO_LARGE');
        csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch (error) {
        return saveOutcome(entry, 'failed', error instanceof AgentError ? error.code : 'INVALID_CSV_ENCODING');
      }
      let reviewed: ImportResponse;
      const startsAt = localTimestamp(Date.now() + PULSE_START_DELAY_MS);
      const request = { action: 'review' as const, csv, startsAt };
      try { reviewed = await read('review', () => importCsv(request), file.id); }
      catch (error) { return { ...identity, status: 'failed', code: errorCode(error) }; }
      if (reviewed.status === 'error' && reviewed.code === 'INVALID_PULSE_CSV') return saveOutcome(entry, 'failed', reviewed.code);
      if (reviewed.status === 'invalid') {
        entry.invalidRows = reviewed.rows;
        return saveOutcome(entry, 'failed', 'INVALID_PULSE_ROWS');
      }
      if (reviewed.status === 'no-change') {
        entry.rowCount = reviewed.count;
        delete entry.invalidRows;
        if (dryRun) previewedHashes.add(sha256);
        return saveOutcome(entry, 'skipped', 'PULSE_NO_CHANGES');
      }
      if (reviewed.status !== 'reviewed') return { ...identity, status: 'failed',
        code: 'code' in reviewed ? reviewed.code : 'PULSE_IMPORTER_INVALID_RESULT' };
      const expectedStartMs = Date.parse(startsAt);
      if (!reviewed.batch.every(row => typeof row.payload.starts_at === 'string' && Date.parse(row.payload.starts_at) === expectedStartMs)) {
        return { ...identity, status: 'failed', code: 'PULSE_START_TIME_NOT_REVIEWED' };
      }
      if (dryRun) {
        previewedHashes.add(sha256);
        return { ...identity, status: 'ready', code: 'PULSE_PREVIEW_READY', rowCount: reviewed.batch.length, startsAt };
      }

      entry.batch = reviewed.batch;
      entry.rowCount = reviewed.batch.length;
      entry.startsAt = startsAt;
      delete entry.invalidRows;
      saveOutcome(entry, 'pending', 'PULSE_BATCH_REVIEWED');
      return apply(entry);
    }

    log('run-started', { target, dryRun, retryFailed });
    let failure: string | undefined;
    const recovered = new Set<string>();
    try {
      if (!dryRun) {
        for (const entry of ledger.filter(item => item.status === 'pending')) {
          record(await recover(entry));
          recovered.add(entry.fileId);
        }
      }
      const drive = options.drive ?? await pulseDrive(scope.pulse.folderId, root, dryRun ? undefined : scope.pulse.processedFolderId);
      const listed = await read('list', () => drive.list());
      listed.sort((a, b) => Date.parse(a.createdTime) - Date.parse(b.createdTime) || a.id.localeCompare(b.id, 'en'));
      for (const file of listed) {
        if (!recovered.has(file.id)) record(await processFile(drive, file));
      }
      if (!dryRun && scope.pulse.processedFolderId) {
        const listedIds = new Set(listed.map(file => file.id));
        for (const entry of ledger.filter(item => item.status === 'successful'
          && item.archive?.status !== 'moved' && (listedIds.has(item.fileId) || item.archive?.status === 'pending'))) {
          // Persist move intent separately from import success so retries never reapply the batch.
          const destination = entry.archive?.folderId ?? scope.pulse.processedFolderId;
          entry.archive = { folderId: destination, status: 'pending' };
          persist();
          try {
            await read('move', () => drive.moveToProcessed(entry.fileId, destination), entry.fileId);
            entry.archive.status = 'moved';
          } catch (error) {
            entry.archive.code = errorCode(error);
          }
          persist();
          const move = { fileId: entry.fileId, name: entry.name, ...entry.archive };
          moves.push(move);
          log('file-move', move);
        }
      }
    } catch (error) {
      failure = errorCode(error);
      log('run-error', { code: failure });
    }
    const counts = { successful: 0, skipped: 0, failed: 0, unresolved: 0, ready: 0 };
    for (const file of files) counts[file.status]++;
    const status = failure || counts.failed || counts.unresolved || moves.some(move => move.status === 'pending') ? 'attention-required' : 'completed';
    const report = { runId, status, target, dryRun, startedAt, finishedAt: localTimestamp(), counts, files, moves, failure };
    saveJson(path.join(scope.logs, `${runId}.json`), report);
    if (!dryRun) saveJson(scope.latestPath, report);
    log('run-finished', { status, counts });
    return report;
  } finally {
    clearInterval(heartbeat);
    lock.release();
  }
}

export function watchPulseImports(options: PulseRunOptions, onError: (error: unknown) => void,
  execute = () => executePulseImport(options)) {
  const schedule = options.config.pulseImport?.scheduling;
  requireValue(schedule?.enabled, 'PULSE_SCHEDULE_NOT_ENABLED');
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const result = await execute();
      if (result.status === 'attention-required') onError(new AgentError('PULSE_RUN_REQUIRES_ATTENTION'));
    } catch (error) {
      if (errorCode(error) !== 'CONCURRENT_RUN_IN_PROGRESS') onError(error);
    } finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, schedule.intervalSeconds * 1000);
  void tick();
  return () => clearInterval(timer);
}
