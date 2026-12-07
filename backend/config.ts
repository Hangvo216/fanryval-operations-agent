import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSchedule } from './schedule-config.ts';
import { validateMarketingConfig } from './marketing-settings.ts';
import type { MarketingConfig } from './marketing-settings.ts';
import type { QaConfig, ResolvedQaConfig } from './qa-types.ts';
import type { SchedulePreference } from './schedule-config.ts';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export class AgentError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}

export function requireValue(condition: unknown, code: string): asserts condition {
  if (!condition) throw new AgentError(code);
}

export interface MovementConfig {
  exportCheckout?: string;
  exportEntryPoint?: 'scripts/export-master-skipped-new.js';
  movementCheckout?: string;
  movementEntryPoint?: 'verified_movement.py';
  musicRoot?: string | null;
  subprocessTimeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  lockStaleMs?: number;
}

export interface ResolvedMovementConfig {
  exportCheckout: string;
  exportEntryPoint: 'scripts/export-master-skipped-new.js';
  movementCheckout: string;
  movementEntryPoint: 'verified_movement.py';
  musicRoot: string | null;
  subprocessTimeoutMs: number;
  maxRetries: number;
  retryDelayMs: number;
  lockStaleMs: number;
}

export interface PulseImportConfig {
  folderId: string | null;
  processedFolderId?: string;
  productionOrigin?: string;
  scheduling?: { enabled: boolean; intervalSeconds: number };
}

export interface AgentConfig {
  schemaVersion: 1;
  sync: { checkout: string; executable: string; args: string[]; entryPoint: 'weekly_sync.py' };
  importer: { checkout: string; executable: string; args: string[];
    prepareEntryPoint: 'scripts/prepare-song-csv.js'; reviewEntryPoint: 'scripts/weekly-import-review.js' };
  storage: { stateDirectory: string; logDirectory: string };
  server: { port: number };
  scheduling: SchedulePreference | { enabled: false };
  movement?: MovementConfig;
  pulseImport?: PulseImportConfig;
  marketing?: MarketingConfig;
  qa?: QaConfig;
}

function object(value: unknown, keys: string[], optionalKeys: string[] = []): asserts value is Record<string, unknown> {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'INVALID_CONFIG');
  const actual = Object.keys(value);
  const allowed = new Set([...keys, ...optionalKeys]);
  requireValue(
    keys.every(key => Object.hasOwn(value, key)) && actual.every(key => allowed.has(key)),
    'UNSUPPORTED_CONFIG_FIELDS',
  );
}

function localPath(value: unknown): asserts value is string {
  requireValue(typeof value === 'string' && value.length > 0 && value.length < 1024
    && !/[\x00-\x1f]/.test(value) && !value.includes('://')
    && !value.startsWith('\\\\') && !value.startsWith('//'), 'INVALID_LOCAL_PATH');
}

function validateMovementConfig(value: unknown): void {
  const allowedKeys = [
    'exportCheckout',
    'exportEntryPoint',
    'movementCheckout',
    'movementEntryPoint',
    'musicRoot',
    'subprocessTimeoutMs',
    'maxRetries',
    'retryDelayMs',
    'lockStaleMs',
  ];
  object(value, [], allowedKeys);
  if (value.exportCheckout !== undefined) {
    localPath(value.exportCheckout);
    requireValue(path.isAbsolute(value.exportCheckout), 'ABSOLUTE_PATH_REQUIRED');
  }
  if (value.movementCheckout !== undefined) {
    localPath(value.movementCheckout);
    requireValue(path.isAbsolute(value.movementCheckout), 'ABSOLUTE_PATH_REQUIRED');
  }
  if (value.exportEntryPoint !== undefined) {
    requireValue(value.exportEntryPoint === 'scripts/export-master-skipped-new.js', 'UNSUPPORTED_ENTRY_POINT');
  }
  if (value.movementEntryPoint !== undefined) {
    requireValue(value.movementEntryPoint === 'verified_movement.py', 'UNSUPPORTED_ENTRY_POINT');
  }
  if (value.musicRoot !== undefined && value.musicRoot !== null) {
    localPath(value.musicRoot);
    requireValue(path.isAbsolute(value.musicRoot), 'ABSOLUTE_PATH_REQUIRED');
  }
  if (value.subprocessTimeoutMs !== undefined) {
    requireValue(
      Number.isInteger(value.subprocessTimeoutMs) && Number(value.subprocessTimeoutMs) >= 1_000
        && Number(value.subprocessTimeoutMs) <= 86_400_000,
      'INVALID_MOVEMENT_TIMEOUT',
    );
  }
  if (value.maxRetries !== undefined) {
    requireValue(
      Number.isInteger(value.maxRetries) && Number(value.maxRetries) >= 0 && Number(value.maxRetries) <= 10,
      'INVALID_MOVEMENT_RETRIES',
    );
  }
  if (value.retryDelayMs !== undefined) {
    requireValue(
      Number.isInteger(value.retryDelayMs) && Number(value.retryDelayMs) >= 1 && Number(value.retryDelayMs) <= 60_000,
      'INVALID_MOVEMENT_RETRY_DELAY',
    );
  }
  if (value.lockStaleMs !== undefined) {
    requireValue(
      Number.isInteger(value.lockStaleMs) && Number(value.lockStaleMs) >= 1_000 && Number(value.lockStaleMs) <= 86_400_000,
      'INVALID_MOVEMENT_LOCK_STALE',
    );
  }
}

export function resolveMovementConfig(config: AgentConfig): ResolvedMovementConfig {
  return {
    exportCheckout: config.movement?.exportCheckout ?? config.importer.checkout,
    exportEntryPoint: config.movement?.exportEntryPoint ?? 'scripts/export-master-skipped-new.js',
    movementCheckout: config.movement?.movementCheckout ?? config.sync.checkout,
    movementEntryPoint: config.movement?.movementEntryPoint ?? 'verified_movement.py',
    musicRoot: config.movement?.musicRoot ?? null,
    subprocessTimeoutMs: config.movement?.subprocessTimeoutMs ?? 300_000,
    maxRetries: config.movement?.maxRetries ?? 2,
    retryDelayMs: config.movement?.retryDelayMs ?? 250,
    lockStaleMs: config.movement?.lockStaleMs ?? 15 * 60_000,
  };
}

function validatePulseImportConfig(value: unknown): void {
  object(value, ['folderId'], ['processedFolderId', 'productionOrigin', 'scheduling']);
  requireValue(value.folderId === null || (typeof value.folderId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.folderId)),
    'INVALID_DRIVE_FOLDER_ID');
  if (value.processedFolderId !== undefined) {
    requireValue(typeof value.processedFolderId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.processedFolderId)
      && value.processedFolderId !== value.folderId, 'INVALID_PROCESSED_FOLDER_ID');
  }
  if (value.productionOrigin !== undefined) {
    requireValue(typeof value.productionOrigin === 'string', 'INVALID_PULSE_PRODUCTION_ORIGIN');
    const url = URL.parse(value.productionOrigin);
    requireValue(url?.origin === value.productionOrigin && url.protocol === 'https:'
      && !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'INVALID_PULSE_PRODUCTION_ORIGIN');
  }
  if (value.scheduling !== undefined) {
    object(value.scheduling, ['enabled', 'intervalSeconds']);
    const { enabled, intervalSeconds } = value.scheduling;
    requireValue(typeof enabled === 'boolean' && typeof intervalSeconds === 'number'
      && Number.isInteger(intervalSeconds) && intervalSeconds >= 30 && intervalSeconds <= 86_400, 'INVALID_PULSE_SCHEDULE');
  }
}

const ALLOWED_QA_CHANGE_SCOPES = new Set(['frontend', 'backend', 'database', 'tests']);
const ALLOWED_QA_TEST_ENVIRONMENTS = new Set(['local']);

export function isAllowedFocusedTestCommand(command: string): boolean {
  const trimmed = command.trim();
  if (trimmed.length === 0 || trimmed.length > 512) return false;
  if (/[;&|`$\x00-\x1f]/.test(trimmed)) return false;
  if (/\*/.test(trimmed)) return false;
  if (/\b(supabase\s+db\s+(push|reset)|migrate|migration)\b/i.test(trimmed)) return false;
  if (/^(npm|pnpm|yarn)\s+(run\s+)?test$/i.test(trimmed)) return false;
  if (/^(npx\s+)?playwright\s+test$/i.test(trimmed)) return false;
  return true;
}

function validateQaProviderConfig(value: unknown): void {
  object(value, [], ['executable', 'model', 'timeoutMs', 'remediationCapable', 'workspaceDir']);
  if (value.executable !== undefined) {
    requireValue(typeof value.executable === 'string' && value.executable.length > 0 && value.executable.length < 1024
      && !/[\x00-\x1f]/.test(value.executable), 'INVALID_QA_PROVIDER_EXECUTABLE');
  }
  if (value.model !== undefined) {
    requireValue(typeof value.model === 'string' && value.model.length > 0 && value.model.length <= 128, 'INVALID_QA_PROVIDER_MODEL');
  }
  if (value.timeoutMs !== undefined) {
    requireValue(Number.isInteger(value.timeoutMs) && Number(value.timeoutMs) >= 10_000 && Number(value.timeoutMs) <= 3_600_000,
      'INVALID_QA_PROVIDER_TIMEOUT');
  }
  if (value.remediationCapable !== undefined) {
    requireValue(typeof value.remediationCapable === 'boolean', 'INVALID_QA_PROVIDER_FLAG');
  }
  if (value.workspaceDir !== undefined) {
    localPath(value.workspaceDir);
    requireValue(path.isAbsolute(value.workspaceDir), 'ABSOLUTE_PATH_REQUIRED');
  }
}

function validateQaConfig(value: unknown): void {
  object(value, ['museParentFolderId'], [
    'completionMarkerFile', 'workspaceDir', 'defaultProvider', 'defaultMode',
    'authorization', 'maxBatchCases', 'maxEvidenceBytes', 'maxReportBytes', 'providers',
  ]);
  requireValue(
    value.museParentFolderId === null
    || (typeof value.museParentFolderId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.museParentFolderId)),
    'INVALID_QA_DRIVE_FOLDER_ID',
  );
  if (value.completionMarkerFile !== undefined) {
    requireValue(typeof value.completionMarkerFile === 'string' && value.completionMarkerFile.length > 0
      && value.completionMarkerFile.length <= 256 && !/[\\/\x00-\x1f]/.test(value.completionMarkerFile),
    'INVALID_QA_COMPLETION_MARKER');
  }
  if (value.workspaceDir !== undefined) {
    localPath(value.workspaceDir);
    requireValue(path.isAbsolute(value.workspaceDir), 'ABSOLUTE_PATH_REQUIRED');
  }
  if (value.defaultProvider !== undefined) {
    requireValue(value.defaultProvider === 'codex' || value.defaultProvider === 'antigravity', 'INVALID_QA_PROVIDER');
  }
  if (value.defaultMode !== undefined) {
    requireValue(value.defaultMode === 'investigate_only' || value.defaultMode === 'remediate_confirmed', 'INVALID_QA_MODE');
  }
  if (value.authorization !== undefined) {
    object(value.authorization, ['allowed_change_scopes', 'allowed_test_commands', 'allowed_test_environments']);
    const scopes = value.authorization.allowed_change_scopes;
    requireValue(
      Array.isArray(scopes) && scopes.every(item => typeof item === 'string' && ALLOWED_QA_CHANGE_SCOPES.has(item)),
      'INVALID_QA_CHANGE_SCOPE',
    );
    const envs = value.authorization.allowed_test_environments;
    requireValue(
      Array.isArray(envs) && envs.every(item => typeof item === 'string' && ALLOWED_QA_TEST_ENVIRONMENTS.has(item)),
      'INVALID_QA_TEST_ENVIRONMENT',
    );
    const commands = value.authorization.allowed_test_commands;
    requireValue(
      Array.isArray(commands) && commands.every(item => typeof item === 'string' && isAllowedFocusedTestCommand(item)),
      'INVALID_QA_TEST_COMMAND',
    );
  }
  if (value.maxBatchCases !== undefined) {
    requireValue(Number.isInteger(value.maxBatchCases) && Number(value.maxBatchCases) >= 1 && Number(value.maxBatchCases) <= 200,
      'INVALID_QA_MAX_BATCH_CASES');
  }
  if (value.maxEvidenceBytes !== undefined) {
    requireValue(Number.isInteger(value.maxEvidenceBytes) && Number(value.maxEvidenceBytes) >= 1024
      && Number(value.maxEvidenceBytes) <= 50 * 1024 * 1024, 'INVALID_QA_MAX_EVIDENCE_BYTES');
  }
  if (value.maxReportBytes !== undefined) {
    requireValue(Number.isInteger(value.maxReportBytes) && Number(value.maxReportBytes) >= 1024
      && Number(value.maxReportBytes) <= 20 * 1024 * 1024, 'INVALID_QA_MAX_REPORT_BYTES');
  }
  if (value.providers !== undefined) {
    object(value.providers, [], ['codex', 'antigravity']);
    if (value.providers.codex !== undefined) validateQaProviderConfig(value.providers.codex);
    if (value.providers.antigravity !== undefined) validateQaProviderConfig(value.providers.antigravity);
  }
}

export function resolveQaConfig(config: AgentConfig): ResolvedQaConfig {
  const qa = config.qa;
  return {
    museParentFolderId: qa?.museParentFolderId ?? null,
    completionMarkerFile: qa?.completionMarkerFile ?? null,
    workspaceDir: qa?.workspaceDir ?? config.importer.checkout,
    defaultProvider: qa?.defaultProvider ?? 'codex',
    defaultMode: qa?.defaultMode ?? 'investigate_only',
    authorization: {
      allowed_change_scopes: [...(qa?.authorization?.allowed_change_scopes ?? [])],
      allowed_test_commands: [...(qa?.authorization?.allowed_test_commands ?? [])],
      allowed_test_environments: [...(qa?.authorization?.allowed_test_environments ?? [])],
    },
    maxBatchCases: qa?.maxBatchCases ?? 25,
    maxEvidenceBytes: qa?.maxEvidenceBytes ?? 10 * 1024 * 1024,
    maxReportBytes: qa?.maxReportBytes ?? 5 * 1024 * 1024,
    providers: {
      codex: {
        executable: qa?.providers?.codex?.executable ?? 'codex',
        timeoutMs: qa?.providers?.codex?.timeoutMs ?? 900_000,
        remediationCapable: qa?.providers?.codex?.remediationCapable ?? false,
        workspaceDir: qa?.providers?.codex?.workspaceDir ?? 'A:\\CODING\\music-history-codex',
        ...(qa?.providers?.codex?.model ? { model: qa.providers.codex.model } : {}),
      },
      antigravity: {
        executable: qa?.providers?.antigravity?.executable ?? 'agy',
        timeoutMs: qa?.providers?.antigravity?.timeoutMs ?? 900_000,
        remediationCapable: qa?.providers?.antigravity?.remediationCapable ?? false,
        workspaceDir: qa?.providers?.antigravity?.workspaceDir ?? 'A:\\CODING\\music-history-antigravity',
        ...(qa?.providers?.antigravity?.model ? { model: qa.providers.antigravity.model } : {}),
      },
    },
  };
}

export function validateConfig(value: unknown): AgentConfig {
  object(value, ['schemaVersion', 'sync', 'importer', 'storage', 'server', 'scheduling'], ['movement', 'pulseImport', 'marketing', 'qa']);
  requireValue(value.schemaVersion === 1, 'UNSUPPORTED_CONFIG_VERSION');
  object(value.sync, ['checkout', 'executable', 'args', 'entryPoint']);
  object(value.importer, ['checkout', 'executable', 'args', 'prepareEntryPoint', 'reviewEntryPoint']);
  for (const command of [value.sync, value.importer]) {
    localPath(command.checkout); localPath(command.executable);
    requireValue(path.isAbsolute(command.checkout) && path.isAbsolute(command.executable), 'ABSOLUTE_PATH_REQUIRED');
  }
  requireValue(value.sync.entryPoint === 'weekly_sync.py'
    && value.importer.prepareEntryPoint === 'scripts/prepare-song-csv.js'
    && value.importer.reviewEntryPoint === 'scripts/weekly-import-review.js', 'UNSUPPORTED_ENTRY_POINT');
  requireValue(Array.isArray(value.sync.args) && (value.sync.args.length === 0
    || (value.sync.args.length === 1 && value.sync.args[0] === '-3')), 'UNSUPPORTED_SYNC_ARGUMENTS');
  requireValue(Array.isArray(value.importer.args) && value.importer.args.length === 0, 'UNSUPPORTED_IMPORTER_ARGUMENTS');
  localPath(value.sync.executable); localPath(value.importer.executable);
  requireValue(/^(py|python|python3)(\.exe)?$/i.test(path.basename(value.sync.executable)), 'UNSUPPORTED_PYTHON_EXECUTABLE');
  requireValue(/^node(\.exe)?$/i.test(path.basename(value.importer.executable)), 'UNSUPPORTED_NODE_EXECUTABLE');
  object(value.storage, ['stateDirectory', 'logDirectory']);
  localPath(value.storage.stateDirectory); localPath(value.storage.logDirectory);
  object(value.server, ['port']);
  requireValue(Number.isInteger(value.server.port) && Number(value.server.port) >= 1024
    && Number(value.server.port) <= 65535, 'INVALID_SERVER_PORT');
  validateSchedule(value.scheduling);
  if (value.movement !== undefined) {
    validateMovementConfig(value.movement);
  }
  if (value.pulseImport !== undefined) validatePulseImportConfig(value.pulseImport);
  if (value.marketing !== undefined) validateMarketingConfig(value.marketing);
  if (value.qa !== undefined) validateQaConfig(value.qa);
  return value as unknown as AgentConfig;
}

export function loadConfig(filename: string): AgentConfig {
  requireValue(fs.statSync(filename).size <= 16 * 1024, 'CONFIG_TOO_LARGE');
  return validateConfig(JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')));
}

export function isWithin(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

// Resolve existing ancestors too, so junctions cannot redirect future writes.
export function resolvePhysical(filename: string): string {
  let current = path.resolve(filename);
  const missing: string[] = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    requireValue(parent !== current, 'PATH_UNRESOLVABLE');
    missing.unshift(path.basename(current)); current = parent;
  }
  return path.join(fs.realpathSync(current), ...missing);
}

export function storagePaths(config: AgentConfig, root = projectRoot) {
  const physicalRoot = fs.realpathSync(root);
  const runtimeRoot = resolvePhysical(path.join(root, 'runtime'));
  requireValue(isWithin(physicalRoot, runtimeRoot) && runtimeRoot !== physicalRoot, 'UNSAFE_STORAGE_PATH');
  const state = resolvePhysical(path.resolve(root, config.storage.stateDirectory));
  const logs = resolvePhysical(path.resolve(root, config.storage.logDirectory));
  const movement = resolveMovementConfig(config);
  const checkouts = new Set([config.sync.checkout, config.importer.checkout, movement.exportCheckout, movement.movementCheckout]);
  if (config.marketing) checkouts.add(config.marketing.renderer.checkout);
  if (config.qa?.workspaceDir) checkouts.add(config.qa.workspaceDir);
  if (config.qa?.providers?.codex?.workspaceDir) checkouts.add(config.qa.providers.codex.workspaceDir);
  if (config.qa?.providers?.antigravity?.workspaceDir) checkouts.add(config.qa.providers.antigravity.workspaceDir);
  for (const target of [state, logs]) {
    requireValue(isWithin(runtimeRoot, target) && target !== runtimeRoot, 'UNSAFE_STORAGE_PATH');
    for (const checkout of checkouts) {
      const source = resolvePhysical(checkout);
      requireValue(!isWithin(source, target) && !isWithin(target, source), 'STORAGE_OVERLAPS_CHECKOUT');
    }
  }
  requireValue(!isWithin(state, logs) && !isWithin(logs, state), 'STORAGE_DIRECTORIES_OVERLAP');
  return { stateDirectory: state, logDirectory: logs };
}

// Only a narrow error code may reach the CLI/browser. Never serialize raw errors.
export function errorCode(error: unknown): string {
  return error instanceof AgentError ? error.code : 'LOCAL_OPERATION_FAILED';
}
