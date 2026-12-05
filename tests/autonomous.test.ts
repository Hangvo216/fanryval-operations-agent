import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { executeAutonomously } from '../backend/autonomous.ts';
import type { OperationsPort, Summary } from '../backend/autonomous.ts';
import { ownerOperationsPort, resolveDatabaseUrl } from '../backend/autonomous-owner.ts';
import type { AgentConfig } from '../backend/config.ts';
import { main } from '../backend/cli.ts';

function port() {
  const calls: string[] = [];
  const summaries: Summary[] = [];
  const result: OperationsPort = {
    async sync() { calls.push('sync'); return { executionId: 'sync-1' }; },
    async syncStatus() { calls.push('status'); return 'complete'; },
    async prepare() { calls.push('prepare'); return { expected: { created: 1, updated: 2 }, payload: {} }; },
    async execute() { calls.push('execute'); },
    async readback() { calls.push('readback'); return { created: 1, updated: 2 }; },
    async record(summary) { calls.push('record'); summaries.push(summary); },
    async notify() { calls.push('notify'); },
    isRecoverable() { return false; },
    code(error) { return error instanceof Error ? error.message : 'UNKNOWN'; },
  };
  return { result, calls, summaries };
}

test('normal mode runs sync, observes its status, imports, independently reads back, and records without notifying', async () => {
  const fixture = port();
  const summary = await executeAutonomously({ mode: 'normal' }, fixture.result);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.target, 'local');
  assert.deepEqual(fixture.calls, ['sync', 'status', 'prepare', 'execute', 'readback', 'record']);
  assert.equal(summary.syncExecutionId, 'sync-1');
});

test('test mode bypasses sync, defaults to local test, and reports discrepancies', async () => {
  const fixture = port();
  fixture.result.readback = async () => { fixture.calls.push('readback'); return { created: 0, updated: 2 }; };
  const summary = await executeAutonomously({ mode: 'test', selection: { master: 'master.csv' } }, fixture.result);
  assert.equal(summary.target, 'local-test');
  assert.equal(summary.mode, 'test');
  assert.equal(summary.status, 'discrepancy');
  assert.deepEqual(fixture.calls, ['prepare', 'execute', 'readback', 'record', 'notify']);
});

test('test mode supports both master and skipped files and idempotent repeat execution', async () => {
  const fixture = port();
  fixture.result.prepare = async () => { fixture.calls.push('prepare'); return { expected: { created: 0, updated: 0 }, payload: {} }; };
  fixture.result.readback = async () => { fixture.calls.push('readback'); return { created: 0, updated: 0 }; };
  const summary = await executeAutonomously({ mode: 'test', selection: { master: 'm.csv', skipped: 's.csv' } }, fixture.result);
  assert.equal(summary.status, 'completed');
  assert.deepEqual(summary.selection, { master: 'm.csv', skipped: 's.csv' });
  assert.deepEqual(fixture.calls, ['prepare', 'execute', 'readback', 'record']);
});

test('recoverable failures in status, prepare, and readback are automatically retried', async () => {
  const fixture = port();
  let statusTries = 0, prepareTries = 0, readbackTries = 0;
  fixture.result.isRecoverable = error => error instanceof Error && error.message === 'TRANSIENT';
  fixture.result.syncStatus = async () => {
    fixture.calls.push('status');
    if (++statusTries === 1) throw new Error('TRANSIENT');
    return 'complete';
  };
  fixture.result.prepare = async () => {
    fixture.calls.push('prepare');
    if (++prepareTries === 1) throw new Error('TRANSIENT');
    return { expected: { created: 1, updated: 0 }, payload: {} };
  };
  fixture.result.readback = async () => {
    fixture.calls.push('readback');
    if (++readbackTries === 1) throw new Error('TRANSIENT');
    return { created: 1, updated: 0 };
  };
  const summary = await executeAutonomously({ mode: 'normal' }, fixture.result);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.totalSteps, 8);
  assert.deepEqual(fixture.calls, ['sync', 'status', 'status', 'prepare', 'prepare', 'execute', 'readback', 'readback', 'record']);
});

test('ambiguous import failure is not retried and notifies operator', async () => {
  const fixture = port();
  fixture.result.execute = async () => { fixture.calls.push('execute'); throw new Error('UNKNOWN_COMMIT'); };
  fixture.result.isRecoverable = () => true;
  const summary = await executeAutonomously({ mode: 'test', selection: { skipped: 'skipped.csv' } }, fixture.result);
  assert.equal(summary.status, 'failed');
  assert.equal(summary.code, 'UNKNOWN_COMMIT');
  assert.deepEqual(fixture.calls, ['prepare', 'execute', 'record', 'notify']);
});

test('production requires explicit configuration and test mode requires a file', async () => {
  const fixture = port();
  await assert.rejects(executeAutonomously({ mode: 'test' }, fixture.result), /TEST_FILES_REQUIRED/);
  await assert.rejects(executeAutonomously({ mode: 'normal', target: 'production' }, fixture.result), /PRODUCTION_TARGET_NOT_CONFIGURED/);
  assert.deepEqual(fixture.calls, []);
});

test('CLI rejects legacy manual/UI commands and invalid mode options', async () => {
  for (const legacy of ['serve', 'run', 'refresh-run', 'local:plan', 'local:inspect', 'supervisor:launch']) {
    await assert.rejects(main([legacy]), /UNSUPPORTED_COMMAND/);
  }
  await assert.rejects(main(['weekly_sync_agent:normal', '--master', 'master.csv']), /UNSUPPORTED_OPTION/);
  await assert.rejects(main(['weekly_sync_agent:test', '--channel', 'yeolann', '--master', 'master.csv']), /INVALID_CHANNEL/);
  await assert.rejects(main(['weekly_sync_agent:normal', '--channel', '../bad']), /INVALID_CHANNEL/);
});

test('normal mode with channel runs targeted sync, imports, and records channel in summary', async () => {
  const seen: { sync?: string; status?: string; prepare?: string } = {};
  const fixture = port();
  fixture.result.sync = async channel => { fixture.calls.push('sync'); seen.sync = channel; return { executionId: 'ch-1' }; };
  fixture.result.syncStatus = async (_id, channel) => { fixture.calls.push('status'); seen.status = channel; return 'complete'; };
  fixture.result.prepare = async input => { fixture.calls.push('prepare'); seen.prepare = input.channel; return { expected: { created: 1, updated: 0 }, payload: {} }; };
  fixture.result.readback = async () => { fixture.calls.push('readback'); return { created: 1, updated: 0 }; };
  const summary = await executeAutonomously({ mode: 'normal', target: 'local', channel: 'yeolann' }, fixture.result);
  assert.equal(summary.status, 'completed');
  assert.equal(summary.channel, 'yeolann');
  assert.deepEqual(seen, { sync: 'yeolann', status: 'yeolann', prepare: 'yeolann' });
  await assert.rejects(executeAutonomously({ mode: 'test', selection: { master: 'm.csv' }, channel: 'yeolann' }, fixture.result), /CHANNEL_NOT_ALLOWED_IN_TEST/);
});

test('resolveDatabaseUrl loads production from .env.production.local and rejects loopback', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-prod-cfg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cfg: AgentConfig = {
    schemaVersion: 1,
    sync: { checkout: dir, executable: process.execPath, args: [], entryPoint: 'weekly_sync.py' },
    importer: { checkout: dir, executable: process.execPath, args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 4781 },
    scheduling: { enabled: false },
  };
  const prev = process.env.PRODUCTION_DATABASE_URL;
  delete process.env.PRODUCTION_DATABASE_URL;
  t.after(() => { if (prev !== undefined) process.env.PRODUCTION_DATABASE_URL = prev; else delete process.env.PRODUCTION_DATABASE_URL; });

  assert.equal(resolveDatabaseUrl(cfg, 'production'), undefined);
  assert.throws(() => ownerOperationsPort(cfg, { target: 'production' }), /PRODUCTION_TARGET_NOT_CONFIGURED/);

  fs.writeFileSync(path.join(dir, '.env.production.local'), 'PRODUCTION_DATABASE_URL="postgresql://postgres:secret@127.0.0.1:54322/postgres"\n');
  assert.throws(() => resolveDatabaseUrl(cfg, 'production'), /PRODUCTION_TARGET_NOT_CONFIGURED/);

  fs.writeFileSync(path.join(dir, '.env.production.local'), 'PRODUCTION_DATABASE_URL="postgresql://postgres:secret@db.example.supabase.co:5432/postgres"\n');
  assert.equal(resolveDatabaseUrl(cfg, 'production'), 'postgresql://postgres:secret@db.example.supabase.co:5432/postgres');
  assert.ok(ownerOperationsPort(cfg, { target: 'production' }));
  assert.match(resolveDatabaseUrl(cfg, 'local-test')!, /57422/);
  assert.match(resolveDatabaseUrl(cfg, 'local')!, /54322/);
});

test('ownerOperationsPort accepts partial channel failures and superseded interrupted attempts in batch sync and finalizeWeeklySync', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-partial-sync-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const week = '2026-W49';
  const executionId = '2026-12-04_120000_000001';
  const writeJson = (rel: string, data: unknown) => {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(data));
  };
  const attempts: Array<{ batch: string; attempt: number; directory: string }> = [];
  const batchStates: Record<string, { status: string; channels_failed: number }> = {};
  const batchManifest: Record<string, unknown> = {};
  for (let n = 1; n <= 10; n++) {
    const number = String(n).padStart(2, '0');
    const dir1 = `provenance/batch-${number}-attempt-1`;
    attempts.push({ batch: number, attempt: 1, directory: dir1 });
    fs.mkdirSync(path.join(dir, 'sync_logs', executionId, dir1), { recursive: true });
    if (n === 2) {
      const dir2 = `provenance/batch-${number}-attempt-2`;
      attempts.push({ batch: number, attempt: 2, directory: dir2 });
      writeJson(`sync_logs/${executionId}/${dir2}/child_complete.json`, { status: 'complete' });
    } else {
      writeJson(`sync_logs/${executionId}/${dir1}/child_complete.json`, { status: 'complete' });
    }
    const failed = n === 1 ? 1 : 0;
    const failedList = n === 1 ? [{ channel: 'SkippedChannel', error_types: ['timeout'] }] : [];
    writeJson(`sync_logs/${executionId}/batch-${number}-result.json`, {
      channels_failed: failed,
      failed_channels: n === 1 ? [{ channel: 'SkippedChannel', errors: [{ type: 'timeout' }] }] : [],
      fatal_system_error: null,
    });
    batchStates[number] = { status: 'complete', channels_failed: failed };
    batchManifest[number] = { ...batchStates[number], failed_channels: failedList, outcome_known: true, last_error_type: null };
  }
  writeJson(`sync_logs/${executionId}/completion_manifest.json`, {
    schema_version: 1, run_id: week, execution_id: executionId, sync_status: 'complete', exit_code: 0,
    eligible_for_import: true, blocking_reasons: [], batches: batchManifest,
    weekly_changed_files: [], execution_changed_files: [],
  });
  writeJson(`weekly_sync_state/${week}.json`, {
    run_id: week, last_execution_id: executionId, status: 'complete',
    backup: { status: 'complete' }, batches: batchStates,
  });
  writeJson(`weekly_sync_state/${week}.provenance`, {
    schema_version: 1, run_id: week, executions: [{ execution_id: executionId, attempts }],
  });
  const mockSupervisor = path.join(dir, 'weekly_sync.py');
  fs.writeFileSync(mockSupervisor, `import json
payload = {
    "schema_version": 1, "accepted": True, "state": "completed", "exit_code": 0,
    "execution_id": ${JSON.stringify(executionId)}, "run_id": ${JSON.stringify(week)},
    "recovery_required": False, "weekly_status": "complete",
}
print(json.dumps(payload))
`);
  const importerCheckout = path.resolve(import.meta.dirname, '../../music-history');
  const stateDir = path.join('runtime', `test-partial-state-${process.pid}`);
  const logDir = path.join('runtime', `test-partial-logs-${process.pid}`);
  t.after(() => {
    fs.rmSync(path.resolve(stateDir), { recursive: true, force: true });
    fs.rmSync(path.resolve(logDir), { recursive: true, force: true });
  });
  const cfg: AgentConfig = {
    schemaVersion: 1,
    sync: { checkout: dir, executable: 'py', args: [], entryPoint: 'weekly_sync.py' },
    importer: { checkout: importerCheckout, executable: process.execPath, args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: stateDir, logDirectory: logDir },
    server: { port: 4781 },
    scheduling: { enabled: false },
  };
  const owner = ownerOperationsPort(cfg, { target: 'local' });
  const batch01 = await owner.sync(undefined, '01');
  assert.equal(batch01.executionId, executionId);
  const finalized = await owner.finalizeWeeklySync!();
  assert.equal(finalized, executionId);
});
