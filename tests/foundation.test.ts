import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { errorCode, loadConfig, storagePaths, validateConfig } from '../backend/config.ts';
import { preflight, supportedCommands } from '../backend/preflight.ts';

function fixture(t: test.TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-04a-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('fanryval-04a-'));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const root = path.join(directory, 'agent'), sync = path.join(directory, 'sync'), importer = path.join(directory, 'importer');
  for (const dir of [root, sync, importer]) fs.mkdirSync(dir);
  for (const checkout of [sync, importer]) fs.mkdirSync(path.join(checkout, '.git'));
  const python = path.join(directory, process.platform === 'win32' ? 'py.exe' : 'python');
  fs.writeFileSync(python, 'fixture: never execute');
  for (const [checkout, entries] of [
    [sync, ['weekly_sync.py', 'sync_provenance.py']],
    [importer, ['scripts/prepare-song-csv.js', 'scripts/weekly-import-review.js', 'scripts/lib/guarded-import-runtime.js']],
  ] as const) {
    for (const entry of entries) {
      const file = path.join(checkout, entry);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, 'fixture: never execute');
    }
  }
  const config = validateConfig({
    schemaVersion: 1,
    sync: { checkout: sync, executable: python, args: ['-3'], entryPoint: 'weekly_sync.py' },
    importer: { checkout: importer, executable: process.execPath, args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 4781 },
    scheduling: { enabled: false },
  });
  return { directory, root, sync, importer, config };
}

test('preflight reads files without running fixtures or creating state/history', t => {
  const { config, root, importer } = fixture(t);
  const result = preflight(config, root);
  assert.equal(result.configurationReady, true);
  assert.equal(result.scope, 'static-filesystem-only');
  assert.equal(Object.keys(result.fingerprints).length, 5);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.equal(fs.existsSync(path.join(importer, 'import_history')), false);
});

test('configuration rejects arbitrary command arguments, secret fields and schedules', t => {
  const { config } = fixture(t);
  for (const mutate of [
    (c: any) => { c.importer.args = ['--eval', 'secret']; },
    (c: any) => { c.sync.args = ['-c', 'arbitrary']; },
    (c: any) => { c.importer.reviewEntryPoint = 'other.js'; },
    (c: any) => { c.importer.token = 'do-not-echo'; },
    (c: any) => { c.server.host = '0.0.0.0'; },
    (c: any) => { c.scheduling.enabled = true; },
    (c: any) => { c.sync.executable = 'powershell.exe'; },
  ]) {
    const changed = structuredClone(config);
    mutate(changed);
    assert.throws(() => validateConfig(changed));
  }
  assert.equal(errorCode(new Error('Bearer do-not-echo')), 'LOCAL_OPERATION_FAILED');
});

test('storage rejects traversal, overlap and junctions outside the project', t => {
  const { config, root, directory } = fixture(t);
  for (const invalid of ['../sync', 'runtime', '../agent-other/state']) {
    const changed = structuredClone(config);
    changed.storage.stateDirectory = invalid;
    assert.throws(() => storagePaths(changed, root));
  }
  const overlap = structuredClone(config);
  overlap.storage.logDirectory = 'runtime/state/logs';
  assert.throws(() => storagePaths(overlap, root));
  const external = path.join(directory, 'external');
  fs.mkdirSync(external);
  fs.symlinkSync(external, path.join(root, 'runtime'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => storagePaths(config, root));
});

test('missing sources block preflight', t => {
  const { config, root, sync } = fixture(t);
  fs.unlinkSync(path.join(sync, 'sync_provenance.py'));
  const result = preflight(config, root);
  assert.equal(result.configurationReady, false);
  assert.equal(result.checks.find(check => check.id === 'sync-provenance')?.status, 'blocked');
});

test('source entry point resolving outside its checkout is blocked', t => {
  const { config, root, directory, importer } = fixture(t);
  const scripts = path.join(importer, 'scripts');
  fs.renameSync(scripts, path.join(directory, 'external-scripts'));
  fs.symlinkSync(path.join(directory, 'external-scripts'), scripts, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(preflight(config, root).checks.find(check => check.id === 'weekly-review')?.status, 'blocked');
});

test('command contracts use separate literal args and never add activation flags', t => {
  const { config } = fixture(t);
  assert.deepEqual(supportedCommands(config).syncStatus?.args, ['-3', '-B', 'weekly_sync.py', '--status-json']);
  assert.deepEqual(supportedCommands(config).review?.args, ['scripts/weekly-import-review.js']);
  assert.equal(Object.hasOwn(supportedCommands(config), 'execute'), false);
});

test('configuration reader rejects malformed and oversized files without echoing input', t => {
  const { root } = fixture(t);
  const file = path.join(root, 'config.json');
  fs.writeFileSync(file, '{"token":"do-not-echo"');
  let code = '';
  try { loadConfig(file); } catch (error) { code = errorCode(error); }
  assert.equal(code, 'LOCAL_OPERATION_FAILED');
  fs.writeFileSync(file, ' '.repeat(16385));
  assert.throws(() => loadConfig(file), /CONFIG_TOO_LARGE/);
});
