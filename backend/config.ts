import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSchedule } from './schedule-config.ts';
import type { SchedulePreference } from './schedule-config.ts';

export const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export class AgentError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}

export function requireValue(condition: unknown, code: string): asserts condition {
  if (!condition) throw new AgentError(code);
}

export interface AgentConfig {
  schemaVersion: 1;
  sync: { checkout: string; executable: string; args: string[]; entryPoint: 'weekly_sync.py' };
  importer: { checkout: string; executable: string; args: string[];
    prepareEntryPoint: 'scripts/prepare-song-csv.js'; reviewEntryPoint: 'scripts/weekly-import-review.js' };
  storage: { stateDirectory: string; logDirectory: string };
  server: { port: number };
  scheduling: SchedulePreference | { enabled: false };
}

function object(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'INVALID_CONFIG');
  const actual = Object.keys(value);
  requireValue(actual.length === keys.length && keys.every(key => Object.hasOwn(value, key)), 'UNSUPPORTED_CONFIG_FIELDS');
}

function localPath(value: unknown): asserts value is string {
  requireValue(typeof value === 'string' && value.length > 0 && value.length < 1024
    && !/[\x00-\x1f]/.test(value) && !value.includes('://')
    && !value.startsWith('\\\\') && !value.startsWith('//'), 'INVALID_LOCAL_PATH');
}

export function validateConfig(value: unknown): AgentConfig {
  object(value, ['schemaVersion', 'sync', 'importer', 'storage', 'server', 'scheduling']);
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
  for (const target of [state, logs]) {
    requireValue(isWithin(runtimeRoot, target) && target !== runtimeRoot, 'UNSAFE_STORAGE_PATH');
    for (const checkout of [config.sync.checkout, config.importer.checkout]) {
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
