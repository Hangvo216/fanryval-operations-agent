import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BATCHES, batchPipelineStatus, executeBatchPipeline } from '../backend/batch-pipeline.ts';
import type { OperationsPort } from '../backend/autonomous.ts';
import { executeAutonomously } from '../backend/autonomous.ts';
import type { AgentConfig } from '../backend/config.ts';
import { acquireScopeLock, scopeDirectory } from '../backend/checkpoint.ts';
import { activeWeekRun } from '../backend/week-rerun.ts';
import { main } from '../backend/cli.ts';
import { buildDashboardSnapshot } from '../backend/dashboard-data.ts';
import { supervisorCommand } from '../backend/supervisor.ts';

const now = new Date(2026, 11, 5, 12).getTime();
const week = '2026-W49';

function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'week-rerun-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['runtime', 'source', 'importer']) fs.mkdirSync(path.join(root, dir));
  const config: AgentConfig = {
    schemaVersion: 1, sync: { checkout: path.join(root, 'source'), executable: process.execPath, args: [], entryPoint: 'weekly_sync.py' },
    importer: { checkout: path.join(root, 'importer'), executable: process.execPath, args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' }, server: { port: 4781 }, scheduling: { enabled: false },
  };
  let preparations = 0, syncs = 0, imports = 0;
  let selected: string | undefined;
  const port: OperationsPort = {
    selectRun(label) { selected = label; },
    async prepareWeekRerun(label) { preparations++; assert.equal(label, selected); return { run_label: label }; },
    async sync() { syncs++; return { executionId: `fixture-${syncs}` }; },
    async syncStatus() { return 'complete'; },
    async prepare() { return { expected: { created: 1, updated: 0 }, payload: {} }; },
    async execute() { imports++; }, async readback() { return { created: 1, updated: 0 }; },
    async finalizeWeeklySync() { return 'fixture-final'; },
    async record(summary) {
      const dir = path.join(root, 'runtime/logs'); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${summary.id}.json`), JSON.stringify(summary));
    },
    async notify() {}, isRecoverable() { return false; }, code(error) { return error instanceof Error ? error.message : 'UNKNOWN'; },
  };
  const run = (options = {}) => executeBatchPipeline({ config, root, now, mode: 'normal', target: 'local', ...options }, port);
  return { config, root, port, run, counts: () => ({ preparations, syncs, imports }) };
}

test('overwrite creates a separate 20-batch run, preserves original bytes, and resumes latest without reset', async t => {
  const f = fixture(t);
  await f.run();
  const original = scopeDirectory(f.config, { mode: 'normal', target: 'local', week }, f.root);
  const originalReport = fs.readFileSync(original.reportPath);
  const originalPipeline = fs.readFileSync(path.join(original.dir, 'pipeline.json'));
  const originals = BATCHES.map(batch => {
    const p = scopeDirectory(f.config, { mode: 'normal', target: 'local', week, batch }, f.root);
    return [p.checkpointPath, p.planPath].map(file => [file, fs.readFileSync(file)] as const);
  }).flat();
  const second = await f.run({ overwriteWeek: true });
  assert.equal(second.status, 'completed');
  assert.match(second.runLabel!, /^2026-W49__rerun_\d{8}T\d{9}[+-]\d{4}_[a-f0-9]{8}$/);
  assert.deepEqual(f.counts(), { preparations: 1, syncs: 40, imports: 40 });
  assert.deepEqual(fs.readFileSync(original.reportPath), originalReport);
  assert.deepEqual(fs.readFileSync(path.join(original.dir, 'pipeline.json')), originalPipeline);
  for (const [file, bytes] of originals) assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(activeWeekRun(f.config, 'local', week, f.root), second.runLabel);
  assert.equal(batchPipelineStatus(f.config, 'local', f.root, week).runLabel, second.runLabel);
  assert.equal(batchPipelineStatus(f.config, 'local', f.root, week, 'original').runLabel, null);
  const resumed = await f.run({ resume: true });
  assert.equal(resumed.alreadyCompleted, true);
  assert.deepEqual(f.counts(), { preparations: 1, syncs: 40, imports: 40 });
  const dashboard = buildDashboardSnapshot(f.config, {}, f.root);
  assert.ok(dashboard.weeks.flatMap(w => w.checkpoints).some(cp => cp.runLabel === second.runLabel));
  assert.ok(dashboard.weeks.flatMap(w => w.runs).some(run => run.runLabel === second.runLabel));
  assert.ok(supervisorCommand(f.config, 'launch', '01', second.runLabel).args.includes(second.runLabel!));
});

test('failed source preparation launches no batch and resume reuses the pending label', async t => {
  const f = fixture(t);
  const prepare = f.port.prepareWeekRerun!;
  f.port.prepareWeekRerun = async () => { throw new Error('SOURCE_BUSY'); };
  await assert.rejects(f.run({ overwriteWeek: true }), /SOURCE_BUSY/);
  const pending = activeWeekRun(f.config, 'local', week, f.root);
  assert.ok(pending);
  assert.equal(batchPipelineStatus(f.config, 'local', f.root, week).status, 'preparing');
  await assert.rejects(f.run({ overwriteWeek: true }), /PREVIOUS_RUN_PREPARATION_PENDING/);
  assert.deepEqual(f.counts(), { preparations: 0, syncs: 0, imports: 0 });
  f.port.prepareWeekRerun = prepare;
  const resumed = await f.run({ resume: true });
  assert.equal(resumed.runLabel, pending);
  assert.deepEqual(f.counts(), { preparations: 1, syncs: 20, imports: 20 });
});

test('an unresolved committed import must be reconciled before a new run can replace it', async t => {
  const f = fixture(t);
  f.port.readback = async () => { throw new Error('READBACK_MISMATCH'); };
  const failed = await f.run();
  assert.equal(failed.status, 'discrepancy');
  await assert.rejects(f.run({ overwriteWeek: true }), /PREVIOUS_RUN_UNSETTLED/);
  assert.equal(f.counts().preparations, 0);
  assert.equal(activeWeekRun(f.config, 'local', week, f.root), undefined);
});

test('all namespaces share the canonical lock; incompatible options fail before mutation', async t => {
  const f = fixture(t);
  const p = scopeDirectory(f.config, { mode: 'normal', target: 'local', week }, f.root);
  const lock = acquireScopeLock(p.lockPath, 'busy');
  try { await assert.rejects(f.run({ overwriteWeek: true }), /CONCURRENT_RUN_IN_PROGRESS/); }
  finally { lock.release(); }
  for (const extra of [{ resume: true }, { restart: true }, { from: 'readback' }, { skipSync: true }, { batch: '01' }]) {
    await assert.rejects(f.run({ overwriteWeek: true, ...extra }), /CONFLICTING_OVERWRITE_OPTIONS/);
  }
  assert.deepEqual(f.counts(), { preparations: 0, syncs: 0, imports: 0 });
  await assert.rejects(f.run({ overwriteWeek: true, target: 'production' }), /PRODUCTION_TARGET_NOT_CONFIGURED/);
  await assert.rejects(main(['weekly_sync_agent:normal', '--overwrite-week', '--resume']), /CONFLICTING_OVERWRITE_OPTIONS/);
  await assert.rejects(main(['weekly_sync_agent:normal', '--run', '../unsafe']), /INVALID_RUN_LABEL/);
});

test('explicit original selection remains compatible with a pre-batch checkpoint', async t => {
  const f = fixture(t);
  await executeAutonomously({ config: f.config, root: f.root, now, mode: 'normal' }, f.port);
  const selected = await f.run({ runLabel: 'original' });
  assert.equal(selected.alreadyCompleted, true);
  assert.equal(selected.runLabel, undefined);
  assert.deepEqual(f.counts(), { preparations: 0, syncs: 1, imports: 1 });
});

test('batch pipeline report includes total created breakdown for master and skipped_new', async t => {
  const f = fixture(t);
  f.port.prepare = async () => ({ expected: { created: 3, updated: 2, createdBySource: { master: 1, skipped_new: 2 } }, payload: {} });
  f.port.readback = async () => ({ created: 3, updated: 2, createdBySource: { master: 1, skipped_new: 2 } });
  const summary = await f.run();
  assert.deepEqual(summary.expected, { created: 60, updated: 40, createdBySource: { master: 20, skipped_new: 40 } });
  assert.deepEqual(summary.actual, { created: 60, updated: 40, createdBySource: { master: 20, skipped_new: 40 } });
  const status = batchPipelineStatus(f.config, 'local', f.root, week);
  const reportText = fs.readFileSync(status.reportPath, 'utf8');
  assert.match(reportText, /Expected: created=60 \(master=20, skipped_new=40\), updated=40/);
  assert.match(reportText, /Actual: created=60 \(master=20, skipped_new=40\), updated=40/);
});
