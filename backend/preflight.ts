import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AgentConfig } from './config.ts';
import { errorCode, isWithin, projectRoot, requireValue, resolveMovementConfig, storagePaths } from './config.ts';

export interface Check { id: string; status: 'passed' | 'blocked'; detail: string }
export interface CommandSpec { executable: string; args: string[]; cwd: string }

export function supportedCommands(config: AgentConfig): Record<string, CommandSpec> {
  return {
    sync: { executable: config.sync.executable, args: [...config.sync.args, config.sync.entryPoint], cwd: config.sync.checkout },
    syncStatus: { executable: config.sync.executable, args: [...config.sync.args, '-B', config.sync.entryPoint, '--status-json'], cwd: config.sync.checkout },
    prepare: { executable: config.importer.executable, args: [config.importer.prepareEntryPoint], cwd: config.importer.checkout },
    review: { executable: config.importer.executable, args: [config.importer.reviewEntryPoint], cwd: config.importer.checkout },
  };
}

function fileInside(root: string, relative: string): string {
  const resolved = fs.realpathSync(path.join(root, relative));
  requireValue(isWithin(fs.realpathSync(root), resolved) && fs.statSync(resolved).isFile(), 'INVALID_SOURCE_FILE');
  return resolved;
}

export function supportedMovementCommands(config: AgentConfig): Record<string, CommandSpec> {
  const movement = resolveMovementConfig(config);
  return {
    export: { executable: config.importer.executable, args: [...config.importer.args, movement.exportEntryPoint], cwd: movement.exportCheckout },
    movement: { executable: config.sync.executable, args: [...config.sync.args, '-B', movement.movementEntryPoint], cwd: movement.movementCheckout },
  };
}

export function movementPreflight(config: AgentConfig, root = projectRoot) {
  const movement = resolveMovementConfig(config);
  const checks: Check[] = [];
  const fingerprints: Record<string, string> = {};
  function check(id: string, detail: string, action: () => void) {
    try { action(); checks.push({ id, status: 'passed', detail }); }
    catch (error) { checks.push({ id, status: 'blocked', detail: errorCode(error) }); }
  }
  check('agent-node', 'Node 24.14 or later supports the TypeScript CLI.', () => {
    const [major, minor] = process.versions.node.split('.').map(Number);
    requireValue(major! > 24 || (major === 24 && minor! >= 14), 'NODE_VERSION_UNSUPPORTED');
  });
  for (const [name, checkout, executable] of [
    ['export', movement.exportCheckout, config.importer.executable],
    ['movement', movement.movementCheckout, config.sync.executable],
  ] as const) {
    check(`${name}-checkout`, 'Checkout directory and Git metadata exist.', () => {
      requireValue(fs.statSync(checkout).isDirectory()
        && fs.existsSync(path.join(checkout, '.git')), 'CHECKOUT_NOT_FOUND');
      const physical = fs.realpathSync(checkout);
      requireValue(!isWithin(physical, fs.realpathSync(root)) && !isWithin(fs.realpathSync(root), physical), 'CHECKOUT_OVERLAPS_AGENT');
    });
    check(`${name}-executable`, 'Configured executable exists.', () => {
      requireValue(fs.statSync(executable).isFile(), 'EXECUTABLE_NOT_FOUND');
    });
  }
  check('distinct-movement-checkouts', 'Export and movement checkouts are separate directories.', () => {
    const exp = fs.realpathSync(movement.exportCheckout), mov = fs.realpathSync(movement.movementCheckout);
    requireValue(!isWithin(exp, mov) && !isWithin(mov, exp), 'CHECKOUTS_OVERLAP');
  });
  for (const [id, checkout, entry] of [
    ['export-script', movement.exportCheckout, movement.exportEntryPoint],
    ['movement-script', movement.movementCheckout, movement.movementEntryPoint],
  ] as const) {
    check(id, 'Expected movement/export script is present; SHA-256 recorded.', () => {
      const file = fileInside(checkout, entry);
      fingerprints[id] = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    });
  }
  if (movement.musicRoot !== null) {
    check('music-root', 'Configured custom music root exists and is a directory.', () => {
      requireValue(fs.statSync(movement.musicRoot!).isDirectory(), 'MUSIC_ROOT_NOT_FOUND');
    });
  }
  check('agent-storage', 'State and log paths are separate and confined to this project runtime directory.', () => {
    const locations = storagePaths(config, root);
    for (const target of Object.values(locations)) {
      requireValue(!fs.existsSync(target) || fs.statSync(target).isDirectory(), 'STORAGE_NOT_DIRECTORY');
    }
  });
  return {
    configurationReady: checks.every(item => item.status === 'passed'),
    scope: 'static-filesystem-only' as const,
    checks,
    fingerprints,
  };
}

export function preflight(config: AgentConfig, root = projectRoot) {
  const checks: Check[] = [];
  const fingerprints: Record<string, string> = {};
  function check(id: string, detail: string, action: () => void) {
    try { action(); checks.push({ id, status: 'passed', detail }); }
    catch (error) { checks.push({ id, status: 'blocked', detail: errorCode(error) }); }
  }
  check('agent-node', 'Node 24.14 or later supports the TypeScript CLI.', () => {
    const [major, minor] = process.versions.node.split('.').map(Number);
    requireValue(major! > 24 || (major === 24 && minor! >= 14), 'NODE_VERSION_UNSUPPORTED');
  });
  for (const [name, command] of [['sync', config.sync], ['importer', config.importer]] as const) {
    check(`${name}-checkout`, 'Checkout directory and Git metadata exist.', () => {
      requireValue(fs.statSync(command.checkout).isDirectory()
        && fs.existsSync(path.join(command.checkout, '.git')), 'CHECKOUT_NOT_FOUND');
      const physical = fs.realpathSync(command.checkout);
      requireValue(!isWithin(physical, fs.realpathSync(root)) && !isWithin(fs.realpathSync(root), physical), 'CHECKOUT_OVERLAPS_AGENT');
    });
    check(`${name}-executable`, 'Configured executable exists.', () => {
      requireValue(fs.statSync(command.executable).isFile(), 'EXECUTABLE_NOT_FOUND');
    });
  }
  check('distinct-checkouts', 'Sync and importer are separate directories.', () => {
    const sync = fs.realpathSync(config.sync.checkout), importer = fs.realpathSync(config.importer.checkout);
    requireValue(!isWithin(sync, importer) && !isWithin(importer, sync), 'CHECKOUTS_OVERLAP');
  });
  const entries = [
    ['sync-supervisor', config.sync.checkout, config.sync.entryPoint],
    ['sync-provenance', config.sync.checkout, 'sync_provenance.py'],
    ['csv-preparation', config.importer.checkout, config.importer.prepareEntryPoint],
    ['weekly-review', config.importer.checkout, config.importer.reviewEntryPoint],
    ['guarded-runtime', config.importer.checkout, 'scripts/lib/guarded-import-runtime.js'],
  ];
  for (const [id, checkout, entry] of entries) {
    check(id!, 'Expected source file is present; SHA-256 recorded.', () => {
      const file = fileInside(checkout!, entry!);
      fingerprints[id!] = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    });
  }
  check('agent-storage', 'State and log paths are separate and confined to this project runtime directory.', () => {
    const locations = storagePaths(config, root);
    for (const target of Object.values(locations)) {
      requireValue(!fs.existsSync(target) || fs.statSync(target).isDirectory(), 'STORAGE_NOT_DIRECTORY');
    }
  });
  return {
    configurationReady: checks.every(item => item.status === 'passed'),
    scope: 'static-filesystem-only' as const,
    checks,
    fingerprints,
  };
}
