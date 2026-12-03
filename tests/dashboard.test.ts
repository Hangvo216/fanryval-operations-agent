import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentConfig } from '../backend/config.ts';
import { buildDashboardSnapshot, classifyRunOutcome } from '../backend/dashboard-data.ts';
import { startDashboardServer } from '../backend/dashboard-server.ts';

function makeFixture(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-dash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'agent');
  const sync = path.join(dir, 'sync');
  const importer = path.join(dir, 'importer');
  const logs = path.join(root, 'runtime', 'logs');
  const state = path.join(root, 'runtime', 'state');
  for (const d of [root, sync, importer, logs, state]) fs.mkdirSync(d, { recursive: true });

  const config: AgentConfig = {
    schemaVersion: 1,
    sync: { checkout: sync, executable: process.execPath, args: [], entryPoint: 'weekly_sync.py' },
    importer: {
      checkout: importer,
      executable: process.execPath,
      args: [],
      prepareEntryPoint: 'scripts/prepare-song-csv.js',
      reviewEntryPoint: 'scripts/weekly-import-review.js',
    },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 14789 },
    scheduling: { enabled: false },
  };
  return { root, logs, state, config };
}

test('classifyRunOutcome maps completed to pass, coded failures to error, and uncoded failures/discrepancies to failed', () => {
  assert.equal(classifyRunOutcome('completed', null), 'pass');
  assert.equal(classifyRunOutcome('discrepancy', null), 'failed');
  assert.equal(classifyRunOutcome('failed', null), 'failed');
  assert.equal(classifyRunOutcome('failed', 'ARTIST_MEMBERSHIP_CONFLICT'), 'error');
  assert.equal(classifyRunOutcome('discrepancy', 'IMPORT_COUNT_DISCREPANCY'), 'error');
});

test('buildDashboardSnapshot aggregates weekly steps with pass/failed/error and ignores malformed logs', t => {
  const { root, logs, state, config } = makeFixture(t);

  fs.writeFileSync(path.join(logs, 'autonomous_normal_1.json'), JSON.stringify({
    id: 'run-1',
    mode: 'normal',
    target: 'production',
    channel: 'HNGLE',
    status: 'completed',
    totalSteps: 5,
    code: null,
    startedAt: '2026-12-01T10:00:00.000Z',
    finishedAt: '2026-12-01T10:02:00.000Z',
    expected: { created: 1, updated: 4 },
    actual: { created: 1, updated: 4 },
  }));

  fs.writeFileSync(path.join(logs, 'autonomous_normal_2.json'), JSON.stringify({
    id: 'run-2',
    mode: 'normal',
    target: 'local',
    status: 'failed',
    totalSteps: 3,
    code: 'CSV_PREPARATION_FAILED',
    startedAt: '2026-12-02T12:00:00.000Z',
    finishedAt: '2026-12-02T12:01:00.000Z',
  }));

  fs.writeFileSync(path.join(logs, 'autonomous_test_3.json'), JSON.stringify({
    id: 'run-3',
    mode: 'test',
    target: 'local-test',
    status: 'discrepancy',
    totalSteps: 4,
    code: null,
    startedAt: '2026-11-24T09:00:00.000Z',
    finishedAt: '2026-11-24T09:01:00.000Z',
  }));

  fs.writeFileSync(path.join(logs, 'broken.json'), '{not-valid-json');

  const cpDir = path.join(state, 'weekly_sync_agent', '2026-W49', 'normal__production__all');
  fs.mkdirSync(cpDir, { recursive: true });
  fs.writeFileSync(path.join(cpDir, 'checkpoint.json'), JSON.stringify({
    schemaVersion: 1,
    week: '2026-W49',
    scopeKey: 'normal__production__all',
    mode: 'normal',
    target: 'production',
    status: 'completed',
    updatedAt: '2026-12-01T10:02:00.000Z',
    checkpoints: {
      'CP-01': { id: 'CP-01', name: 'Sync dispatch', status: 'completed', attempts: 1, durationMs: 100, error: null, detail: null },
      'CP-02': { id: 'CP-02', name: 'Sync completion and verification', status: 'completed', attempts: 1, durationMs: 200, error: null, detail: null },
      'CP-03': { id: 'CP-03', name: 'Import plan preparation', status: 'completed', attempts: 1, durationMs: 50, error: null, detail: null },
      'CP-04': { id: 'CP-04', name: 'Database import', status: 'completed', attempts: 1, durationMs: 80, error: null, detail: null },
      'CP-05': { id: 'CP-05', name: 'Database readback', status: 'completed', attempts: 1, durationMs: 40, error: null, detail: null },
      'CP-06': { id: 'CP-06', name: 'Final report generation', status: 'completed', attempts: 1, durationMs: 20, error: null, detail: null },
    },
  }));

  const snapshot = buildDashboardSnapshot(config, {}, root);
  assert.equal(snapshot.totals.weeks, 2);
  assert.equal(snapshot.totals.totalRuns, 3);
  assert.equal(snapshot.totals.totalSteps, 12);
  assert.equal(snapshot.totals.passRuns, 1);
  assert.equal(snapshot.totals.failedRuns, 1);
  assert.equal(snapshot.totals.errorRuns, 1);
  assert.equal(snapshot.totals.passSteps, 5);
  assert.equal(snapshot.totals.failedSteps, 4);
  assert.equal(snapshot.totals.errorSteps, 3);

  assert.equal(snapshot.weeks[0]?.week, '2026-W49');
  assert.equal(snapshot.weeks[0]?.checkpoints.length, 1);
  assert.equal(snapshot.weeks[0]?.errorCodes[0]?.code, 'CSV_PREPARATION_FAILED');
  assert.equal(snapshot.weeks[1]?.week, '2026-W48');

  const filtered = buildDashboardSnapshot(config, { mode: 'normal', target: 'production' }, root);
  assert.equal(filtered.totals.totalRuns, 1);
  assert.equal(filtered.totals.passSteps, 5);
});

test('startDashboardServer serves HTML, health, and filtered dashboard JSON', async t => {
  const { root, logs, config } = makeFixture(t);
  fs.writeFileSync(path.join(logs, 'autonomous_normal_1.json'), JSON.stringify({
    id: 'run-1',
    mode: 'normal',
    target: 'local',
    status: 'completed',
    totalSteps: 5,
    code: null,
    startedAt: '2026-12-02T10:00:00.000Z',
    finishedAt: '2026-12-02T10:01:00.000Z',
  }));

  const running = await startDashboardServer(config, { port: 0, root });
  t.after(() => running.close());

  const healthRes = await fetch(`${running.url}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.deepEqual(await healthRes.json(), { ok: true });

  const htmlRes = await fetch(`${running.url}/`);
  assert.equal(htmlRes.status, 200);
  const html = await htmlRes.text();
  assert.ok(html.includes('Weekly Sync Agent Dashboard'));

  const apiRes = await fetch(`${running.url}/api/dashboard?mode=normal`);
  assert.equal(apiRes.status, 200);
  const payload = await apiRes.json() as { totals: { totalSteps: number; passSteps: number } };
  assert.equal(payload.totals.totalSteps, 5);
  assert.equal(payload.totals.passSteps, 5);

  const postRes = await fetch(`${running.url}/api/dashboard`, { method: 'POST' });
  assert.equal(postRes.status, 405);
});
