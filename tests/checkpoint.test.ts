import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executeAutonomously } from '../backend/autonomous.ts';
import type { OperationsPort, Summary } from '../backend/autonomous.ts';
import {
  acquireScopeLock,
  formatCheckpointProgressLine,
  loadCheckpointDocument,
  scopeDirectory,
} from '../backend/checkpoint.ts';
import type { AgentConfig } from '../backend/config.ts';
import { main } from '../backend/cli.ts';

function makeFixture(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-cp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'agent');
  const sync = path.join(dir, 'sync');
  const importer = path.join(dir, 'importer');
  const runtime = path.join(root, 'runtime');
  for (const d of [root, sync, importer, runtime]) fs.mkdirSync(d, { recursive: true });
  const config: AgentConfig = {
    schemaVersion: 1,
    sync: { checkout: sync, executable: process.execPath, args: [], entryPoint: 'weekly_sync.py' },
    importer: { checkout: importer, executable: process.execPath, args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 14783 },
    scheduling: { enabled: false },
  };
  return { dir, root, config };
}

function makePort() {
  const calls: string[] = [];
  const summaries: Summary[] = [];
  const port: OperationsPort = {
    async sync() { calls.push('sync'); return { executionId: 'sync-100' }; },
    async syncStatus() { calls.push('status'); return 'complete'; },
    async prepare() { calls.push('prepare'); return { expected: { created: 2, updated: 1 }, payload: { plan: { artists: [] } } }; },
    async execute() { calls.push('execute'); },
    async readback() { calls.push('readback'); return { created: 2, updated: 1 }; },
    async record(s) { calls.push('record'); summaries.push(s); },
    async notify() { calls.push('notify'); },
    isRecoverable(err) { return err instanceof Error && err.message === 'TRANSIENT'; },
    code(err) { return err instanceof Error ? err.message : 'UNKNOWN'; },
  };
  return { port, calls, summaries };
}

const week1Now = Date.parse('2026-12-02T12:00:00.000Z');
const week2Now = Date.parse('2026-12-09T12:00:00.000Z');

test('persists CP-01..CP-06 and report.md, and exits cleanly when week is already completed', async t => {
  const { root, config } = makeFixture(t);
  const { port, calls } = makePort();

  const first = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(first.status, 'completed');
  assert.equal(first.alreadyCompleted, false);
  assert.deepEqual(calls, ['sync', 'status', 'prepare', 'execute', 'readback', 'record']);

  const paths = scopeDirectory(config, { mode: 'normal', target: 'local', week: first.week }, root);
  const doc = loadCheckpointDocument(paths.checkpointPath)!;
  assert.equal(doc.status, 'completed');
  for (const id of ['CP-01', 'CP-02', 'CP-03', 'CP-04', 'CP-05', 'CP-06'] as const) {
    assert.equal(doc.checkpoints[id].status, 'completed');
  }
  assert.equal(doc.committedImports.length, 1);
  assert.ok(fs.existsSync(paths.reportPath));
  const report = fs.readFileSync(paths.reportPath, 'utf8');
  assert.match(report, /Weekly Sync Agent Report/);
  assert.match(report, /CP-06 \| Final report generation \| completed/);

  calls.length = 0;
  const second = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(second.status, 'completed');
  assert.equal(second.alreadyCompleted, true);
  assert.equal(second.totalSteps, 0);
  assert.deepEqual(calls, []);
});

test('automatically resumes from first incomplete checkpoint after failure without repeating completed steps', async t => {
  const { root, config } = makeFixture(t);
  const { port, calls } = makePort();
  let failExecute = true;
  port.execute = async () => {
    calls.push('execute');
    if (failExecute) throw new Error('DB_DOWN');
  };

  const failed = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.code, 'DB_DOWN');
  assert.deepEqual(calls, ['sync', 'status', 'prepare', 'execute', 'record', 'notify']);

  calls.length = 0;
  failExecute = false;
  const resumed = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, resume: true, retryDelayMs: 1 }, port);
  assert.equal(resumed.status, 'completed');
  assert.equal(resumed.resumedFrom, 'CP-04');
  // Reconciles CP-04 via readback probe first (fails with mismatch or here succeeds? Wait: readback returns 2,1! Let's check!)
  assert.ok(!calls.includes('sync'));
  assert.ok(!calls.includes('status'));
  assert.ok(!calls.includes('prepare'));
});

test('reconciles uncertain DB commit via readback without calling execute twice', async t => {
  const { root, config } = makeFixture(t);
  const { port, calls } = makePort();
  let committedInDb = false;
  port.execute = async () => {
    calls.push('execute');
    committedInDb = true;
    throw new Error('CONNECTION_LOST_AFTER_COMMIT');
  };
  port.readback = async () => {
    calls.push('readback');
    if (!committedInDb) throw new Error('READBACK_MISMATCH');
    return { created: 2, updated: 1 };
  };

  const first = await executeAutonomously({ mode: 'test', selection: { master: 'm.csv' }, config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(first.status, 'failed');
  assert.deepEqual(calls, ['prepare', 'execute', 'record', 'notify']);

  calls.length = 0;
  const second = await executeAutonomously({ mode: 'test', selection: { master: 'm.csv' }, config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(second.status, 'completed');
  // Should reconcile CP-04 via readback and NOT call execute again.
  assert.ok(!calls.includes('execute'));
  assert.ok(calls.includes('readback'));
  const paths = scopeDirectory(config, { mode: 'test', target: 'local-test', selection: { master: 'm.csv' }, week: second.week }, root);
  const doc = loadCheckpointDocument(paths.checkpointPath)!;
  assert.equal(doc.checkpoints['CP-04'].reconciled, true);
});

test('adopts running sync from supervisor during uncertain CP-01 without double dispatch', async t => {
  const { root, config } = makeFixture(t);
  const { port, calls } = makePort();
  port.inspectSync = async () => {
    calls.push('inspectSync');
    return { state: 'running', executionId: 'sync-adopted-99', week: '2026-W49', weeklyStatus: 'running' };
  };

  const res = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(res.status, 'completed');
  assert.equal(res.syncExecutionId, 'sync-adopted-99');
  assert.ok(!calls.includes('sync'));
  assert.deepEqual(calls, ['inspectSync', 'status', 'prepare', 'execute', 'readback', 'record']);
});

test('--from and --restart invalidate downstream checkpoints while preserving committedImports history', async t => {
  const { root, config } = makeFixture(t);
  const { port, calls } = makePort();

  const initial = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(initial.status, 'completed');

  calls.length = 0;
  const fromReadback = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, from: 'readback', retryDelayMs: 1 }, port);
  assert.equal(fromReadback.status, 'completed');
  assert.deepEqual(calls, ['readback', 'record']);

  calls.length = 0;
  const restarted = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, restart: true, retryDelayMs: 1 }, port);
  assert.equal(restarted.status, 'completed');
  assert.deepEqual(calls, ['sync', 'status', 'prepare', 'execute', 'readback', 'record']);

  const paths = scopeDirectory(config, { mode: 'normal', target: 'local', week: restarted.week }, root);
  const doc = loadCheckpointDocument(paths.checkpointPath)!;
  assert.equal(doc.committedImports.length, 2);
  assert.equal(doc.history.length, 3);
});

test('artifact tampering invalidates CP-03 and re-prepares before execute', async t => {
  const { root, config } = makeFixture(t);
  const { port, calls } = makePort();
  let failExec = true;
  port.execute = async () => {
    calls.push('execute');
    if (failExec) throw new Error('EXEC_FAIL');
  };
  await executeAutonomously({ mode: 'normal', config, root, now: week1Now, retryDelayMs: 1 }, port);

  const paths = scopeDirectory(config, { mode: 'normal', target: 'local', week: '2026-W49' }, root);
  fs.writeFileSync(paths.planPath, '{"tampered":true}\n', 'utf8');

  calls.length = 0;
  failExec = false;
  const res = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(res.status, 'completed');
  assert.deepEqual(calls, ['prepare', 'execute', 'readback', 'record']);
});

test('enforces concurrency lock and recovers stale locks', t => {
  const { root, config } = makeFixture(t);
  const paths = scopeDirectory(config, { mode: 'normal', target: 'local', week: '2026-W49' }, root);
  const lock1 = acquireScopeLock(paths.lockPath, 'run-1');
  assert.throws(() => acquireScopeLock(paths.lockPath, 'run-2'), /CONCURRENT_RUN_IN_PROGRESS/);
  lock1.release();

  // Write a stale lock with dead PID
  fs.mkdirSync(path.dirname(paths.lockPath), { recursive: true });
  fs.writeFileSync(paths.lockPath, JSON.stringify({
    pid: 99999999,
    host: os.hostname(),
    runId: 'dead-run',
    acquiredAt: new Date(Date.now() - 60_000).toISOString(),
    updatedAt: new Date(Date.now() - 60_000).toISOString(),
  }));
  const lock3 = acquireScopeLock(paths.lockPath, 'run-3');
  lock3.release();
});

test('isolates weekly rollover and target/channel scopes', async t => {
  const { root, config } = makeFixture(t);
  const { port, calls } = makePort();

  const w1 = await executeAutonomously({ mode: 'normal', config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(w1.week, '2026-W49');

  calls.length = 0;
  const w2 = await executeAutonomously({ mode: 'normal', config, root, now: week2Now, retryDelayMs: 1 }, port);
  assert.equal(w2.week, '2026-W50');
  assert.equal(w2.alreadyCompleted, false);
  assert.deepEqual(calls, ['sync', 'status', 'prepare', 'execute', 'readback', 'record']);

  calls.length = 0;
  const ch = await executeAutonomously({ mode: 'normal', channel: 'yeolann', config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(ch.alreadyCompleted, false);
  assert.deepEqual(calls, ['sync', 'status', 'prepare', 'execute', 'readback', 'record']);
});

test('CLI validates recovery flags and weekly_sync_agent:status reads scope state', async t => {
  const { root, config } = makeFixture(t);
  const cfgPath = path.join(root, 'agent.config.json');
  const cliConfig: AgentConfig = {
    ...config,
    sync: { ...config.sync, executable: 'C:/Windows/py.exe' },
  };
  fs.writeFileSync(cfgPath, JSON.stringify(cliConfig));

  await assert.rejects(main(['weekly_sync_agent:normal', '--resume', '--restart']), /CONFLICTING_RECOVERY_OPTIONS/);
  await assert.rejects(main(['weekly_sync_agent:test', '--master', 'm.csv', '--from', 'invalid']), /INVALID_FROM_STEP/);
  await assert.rejects(main(['weekly_sync_agent:test', '--master', 'm.csv', '--from', 'prepare', '--resume']), /CONFLICTING_RECOVERY_OPTIONS/);
  await assert.rejects(main(['weekly_sync_agent:test', '--master', 'm.csv', '--skip-sync']), /UNSUPPORTED_OPTION/);

  const statusResult = await main(['weekly_sync_agent:status', '--config', cfgPath]) as any;
  assert.equal(statusResult.status, 'not-started');
  assert.equal(statusResult.nextCheckpoint, 'CP-01');
});

test('normal mode with skipSync bypasses CP-01 and CP-02 and runs CP-03..CP-06', async t => {
  const { root, config } = makeFixture(t);
  const { port, calls } = makePort();

  const res = await executeAutonomously({ mode: 'normal', skipSync: true, config, root, now: week1Now, retryDelayMs: 1 }, port);
  assert.equal(res.status, 'completed');
  assert.deepEqual(calls, ['prepare', 'execute', 'readback', 'record']);

  const paths = scopeDirectory(config, { mode: 'normal', target: 'local', week: res.week }, root);
  const doc = loadCheckpointDocument(paths.checkpointPath)!;
  assert.equal(doc.checkpoints['CP-01'].status, 'skipped');
  assert.equal(doc.checkpoints['CP-02'].status, 'skipped');
  assert.equal(doc.checkpoints['CP-03'].status, 'completed');
  assert.equal(doc.checkpoints['CP-06'].status, 'completed');
});

test('emits checkpoint progress events as each step completes, skips, or fails', async t => {
  const { root, config } = makeFixture(t);
  const { port } = makePort();

  const completedEvents: string[] = [];
  await executeAutonomously({
    mode: 'normal',
    config,
    root,
    now: week1Now,
    retryDelayMs: 1,
    onCheckpointProgress: entry => completedEvents.push(formatCheckpointProgressLine(entry)),
  }, port);

  assert.equal(completedEvents.length, 6);
  assert.match(completedEvents[0]!, /^\[CP-01\] Sync dispatch: completed \(\d+ ms\) — Dispatched sync-100$/);
  assert.match(completedEvents[5]!, /^\[CP-06\] Final report generation: completed \(\d+ ms\) — Summary recorded and report finalized$/);

  const skippedEvents: string[] = [];
  await executeAutonomously({
    mode: 'normal',
    skipSync: true,
    config,
    root,
    now: week2Now,
    retryDelayMs: 1,
    onCheckpointProgress: entry => skippedEvents.push(formatCheckpointProgressLine(entry)),
  }, port);

  assert.equal(skippedEvents.length, 6);
  assert.equal(skippedEvents[0], '[CP-01] Sync dispatch: skipped — Bypassed via --skip-sync');
  assert.equal(skippedEvents[1], '[CP-02] Sync completion and verification: skipped — Bypassed via --skip-sync');

  const failedEvents: string[] = [];
  await executeAutonomously({
    mode: 'normal',
    channel: 'fail-step',
    config,
    root,
    now: week1Now,
    retryDelayMs: 1,
    onCheckpointProgress: entry => failedEvents.push(formatCheckpointProgressLine(entry)),
  }, {
    ...port,
    async readback() { return { created: 99, updated: 0 }; },
  });

  assert.equal(failedEvents.length, 5);
  assert.equal(failedEvents[4], '[CP-05] Database readback: failed — IMPORT_COUNT_DISCREPANCY');
});
