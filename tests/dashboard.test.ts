import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AgentConfig } from '../backend/config.ts';
import { AgentError, errorCode } from '../backend/config.ts';
import { buildDashboardSnapshot, classifyRunOutcome } from '../backend/dashboard-data.ts';
import { startDashboardServer } from '../backend/dashboard-server.ts';
import { agentHistory, buildControlCenterSnapshot } from '../backend/control-center-data.ts';
import { launchCommand } from '../backend/control-center-launch.ts';
import { previewMarketing } from '../backend/marketing-agent.ts';
import { finishReport, normalizeResult, reconcileTrackedRuns, reportDirectory, reportMarkdown, runReport, trackRun, writeRunReport } from '../backend/run-report.ts';
import type { RunScope } from '../backend/run-report.ts';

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
  assert.ok(html.includes('Agent Control Center'));
  assert.ok(html.includes('setInterval(load, 300000)'));
  const weeklyRes = await fetch(`${running.url}/weekly-sync?target=local`);
  assert.equal(weeklyRes.status, 200);
  assert.ok((await weeklyRes.text()).includes('Weekly Sync Agent Dashboard'));

  const apiRes = await fetch(`${running.url}/api/dashboard?mode=normal`);
  assert.equal(apiRes.status, 200);
  const payload = await apiRes.json() as { totals: { totalSteps: number; passSteps: number } };
  assert.equal(payload.totals.totalSteps, 5);
  assert.equal(payload.totals.passSteps, 5);

  const postRes = await fetch(`${running.url}/api/dashboard`, { method: 'POST' });
  assert.equal(postRes.status, 405);

  await assert.rejects(
    () => startDashboardServer(config, { port: running.port, root }),
    (error: unknown) => error instanceof AgentError && error.code === 'SERVER_PORT_IN_USE' && errorCode(error) === 'SERVER_PORT_IN_USE',
  );
});

function writeResult(config: AgentConfig, root: string, scope: RunScope, id: string, input: object, startedAt: string) {
  const report = normalizeResult(runReport(scope, id), input);
  report.startedAt = startedAt;
  finishReport(report, new Date(Date.parse(startedAt) + 1_000).toISOString());
  writeRunReport(reportDirectory(config, root), report);
  return report;
}

test('control center isolates target and mode and retains the previous live failure during recovery', t => {
  const { config, root } = makeFixture(t);
  const scope = { agent: 'weekly', target: 'production', mode: 'live', trigger: 'cli' } as const;
  const now = Date.parse('2026-12-07T16:30:00Z');
  writeResult(config, root, scope, 'live-failure', { status: 'failed', code: 'SYNC_FAILED' }, '2026-12-06T08:00:00Z');
  writeResult(config, root, { ...scope, mode: 'test' }, 'test-pass', { status: 'completed' }, '2026-12-07T08:00:00Z');
  writeResult(config, root, { ...scope, target: 'local' }, 'local-noop', { status: 'completed', alreadyCompleted: true }, '2026-12-07T08:00:00Z');
  const active = runReport(scope, 'running-recovery');
  Object.assign(active, { status: 'running', stage: 'Batch 03 CP-02', owner: { host: os.hostname(), pid: process.pid },
    startedAt: '2026-12-07T16:20:00Z', heartbeatAt: '2026-12-07T16:29:55Z' });
  writeRunReport(reportDirectory(config, root), active);
  const production = buildControlCenterSnapshot(config, 'production', root, now);
  assert.equal(production.agents.find(row => row.agent === 'fanCard')?.name, 'Fan Card Asset Agent');
  assert.equal(production.agents.find(row => row.agent === 'quiz')?.name, 'Quiz Agent');
  assert.equal(production.agents.some(r => r.agent === 'qa'), false);
  assert.equal(production.totals.failed, 1);
  assert.equal(production.totals.running, 1);
  assert.equal(production.agents[0]?.latest?.runId, 'live-failure');
  assert.equal(production.agents[0]?.current?.runId, 'running-recovery');
  const local = buildControlCenterSnapshot(config, 'local', root, now).agents.find(r => r.agent === 'weekly');
  assert.equal(local?.health, 'healthy');
  assert.equal(local?.latest?.status, 'no-op');
  const stale = buildControlCenterSnapshot(config, 'production', root, now + 46_000);
  assert.equal(stale.agents[0]?.state, 'unknown');
  assert.equal(stale.agents[0]?.latest?.runId, 'live-failure');
});

test('a verified idle watcher remains distinct from running and a missed slot is secondary to failure', t => {
  const { config, root } = makeFixture(t);
  config.scheduling = { enabled: true, dayOfWeek: 7, localTime: '03:00', timeZone: 'America/New_York', missedPolicy: 'manual-review' };
  const scope = { agent: 'weekly', target: 'production', mode: 'live', trigger: 'cli' } as const;
  const watcher = runReport(scope, 'idle-watcher', 'watcher');
  Object.assign(watcher, { status: 'running', owner: { host: os.hostname(), pid: process.pid },
    startedAt: '2026-12-01T16:00:00Z', heartbeatAt: '2026-12-07T16:29:55Z' });
  writeRunReport(reportDirectory(config, root), watcher);
  writeResult(config, root, scope, 'prior-failure', { status: 'failed' }, '2026-12-04T08:00:00Z');
  const row = buildControlCenterSnapshot(config, 'production', root, Date.parse('2026-12-07T16:30:00Z')).agents[0];
  assert.equal(row?.health, 'failed');
  assert.equal(row?.state, 'not-running');
  assert.equal(row?.watcher, true);
  assert.equal(row?.overdue, '2026-12-06T08:00:00.000Z');
});

test('refresh observes newly written historical reports and artifacts require the exact run target and mode', async t => {
  const { config, root, logs } = makeFixture(t);
  const server = await startDashboardServer(config, { port: 0, root });
  t.after(() => server.close());
  const overview = `${server.url}/api/control-center`;
  const before = await (await fetch(overview)).json() as ReturnType<typeof buildControlCenterSnapshot>;
  assert.equal(before.totals.healthy, 0);
  fs.writeFileSync(path.join(logs, 'autonomous_normal_new.json'), JSON.stringify({ id: 'new-legacy', mode:'normal', target:'production',
    status:'completed', startedAt:'2026-12-07T06:30:00-05:00', finishedAt:'2026-12-07T06:31:00-05:00', detail:'private path A:/secrets/token' }));
  const after = await (await fetch(overview)).json() as ReturnType<typeof buildControlCenterSnapshot>;
  const weekly = after.agents.find(row => row.agent === 'weekly');
  assert.equal(weekly?.latest?.startedAt, '2026-12-07T11:30:00.000Z');
  assert.equal(weekly?.health, 'healthy');
  const artifact = `${overview}/artifact?agent=weekly&id=new-legacy&format=errors`;
  assert.match(await (await fetch(`${artifact}&target=production&mode=live`)).text(), /No errors reported/);
  assert.equal((await fetch(`${artifact}&target=local&mode=live`)).status, 404);
  assert.equal((await fetch(`${artifact}&target=production&mode=test`)).status, 404);
  const report = await (await fetch(`${overview}/artifact?agent=weekly&id=new-legacy&format=json`)).text();
  assert.doesNotMatch(report, /secrets|private path/);
  assert.equal((await fetch(`${overview}/artifact?agent=weekly&id=..%2Fjournal.json&format=json`)).status, 400);

  await assert.rejects(trackRun(config, { agent:'weekly', target:'local', mode:'live', trigger:'cli' }, async () => {
    throw new Error('postgres://private:password@secret-host');
  }, 'run', root));
  const refreshed = await (await fetch(`${overview}?target=local`)).json() as ReturnType<typeof buildControlCenterSnapshot>;
  const failure = refreshed.agents.find(row => row.agent === 'weekly')?.latest;
  assert.equal(failure?.status, 'failed');
  assert.equal(failure?.artifacts.report, false);
  const missing = await (await fetch(`${overview}/artifact?agent=weekly&target=local&id=${failure?.runId}&format=report`)).text();
  assert.match(missing, /Domain report unavailable/);
  assert.doesNotMatch(missing, /secret-host|new-legacy/);
});

test('launch validation allowlists operations and protects localhost launch requests and reserved resources', async t => {
  assert.throws(() => launchCommand({ agent:'weekly', target:'production', mode:'live', action:'run' }), /PRODUCTION_CONFIRMATION_REQUIRED/);
  assert.throws(() => launchCommand({ agent:'weekly', target:'local', mode:'dry-run', action:'run' }), /UNSUPPORTED_LAUNCH_MODE/);
  assert.throws(() => launchCommand({ agent:'pulse', target:'local', mode:'dry-run', action:'watch' }), /LIVE_MODE_REQUIRED_FOR_ACTION/);
  assert.deepEqual(launchCommand({ agent:'quiz', target:'production', mode:'dry-run', action:'audit' }).args,
    ['quiz_management_agent:audit','--target','production']);
  assert.throws(() => launchCommand({ agent:'quiz', target:'production', mode:'live', action:'import', source:'approved.json' }),
    /PRODUCTION_CONFIRMATION_REQUIRED/);
  assert.throws(() => launchCommand({ agent:'quiz', target:'production', mode:'live', action:'import', confirmProduction:true }),
    /QUIZ_IMPORT_SOURCE_REQUIRED/);
  assert.throws(() => launchCommand({ agent:'quiz', target:'local', mode:'live', action:'import', confirmProduction:true, source:'approved.json' }),
    /QUIZ_EXPLICIT_PRODUCTION_REQUIRED/);
  assert.deepEqual(launchCommand({ agent:'marketing', target:'production', mode:'live', action:'run', confirmProduction:true }).args,
    ['marketing_agent:run', '--target', 'production']);
  assert.deepEqual(launchCommand({ agent:'movement', target:'local-test', mode:'live', action:'retry', workflow:'move-to-master' }).args,
    ['moving_master_skipped_new_agent:run','--target','local-test','--workflow','move-to-master','--retry-failed']);

  const { config, root, state } = makeFixture(t);
  const reservation = path.join(state, 'control_center', 'weekly.launch');
  fs.mkdirSync(path.dirname(reservation));
  fs.writeFileSync(reservation, 'reserved');
  const server = await startDashboardServer(config, { port: 0, root });
  t.after(() => server.close());
  const url = `${server.url}/api/control-center/launch`;
  const body = JSON.stringify({ agent:'weekly', target:'local', mode:'live', action:'run' });
  const post = (origin: string) => fetch(url, { method:'POST', headers:{ origin,'content-type':'application/json' }, body });
  assert.equal((await post('http://somewhere.invalid')).status, 403);
  const duplicate = await post(server.url);
  assert.equal(duplicate.status, 409);
  assert.match(await duplicate.text(), /LAUNCH_ALREADY_RESERVED/);
  assert.equal(fs.readFileSync(reservation, 'utf8'), 'reserved');
});

test('Marketing preview only reads prerequisites and records recovery presence without reading the journal', t => {
  const { config, root, state } = makeFixture(t);
  const renderer = path.join(root, 'renderer');
  fs.mkdirSync(renderer);
  const assets = path.join(renderer, 'assets.json');
  fs.writeFileSync(assets, '{}');
  fs.writeFileSync(path.join(renderer, 'renderer.js'), 'throw new Error("renderer must not run")');
  config.marketing = { enabled:true, contractVersion:'fixture', workerId:'fixture', pollSeconds:15,
    renderer:{ checkout:renderer, executable:process.execPath, args:['renderer.js'], assetManifest:assets, ffprobe:'ffprobe', timeoutMs:1000 } };
  const journal = path.join(state, 'marketing_agent', 'journal.json');
  fs.mkdirSync(path.dirname(journal)); fs.writeFileSync(journal, 'unreadable as JSON');
  const result = previewMarketing(config, root);
  assert.equal(result.state, 'preview-ready');
  assert.equal(result.pendingRecovery, true);
  assert.equal(fs.readFileSync(journal, 'utf8'), 'unreadable as JSON');
  assert.deepEqual(fs.readdirSync(path.dirname(journal)), ['journal.json']);
});

test('control center includes skippedNewAutoReview status, lock liveness, and launch commands', async t => {
  assert.throws(() => launchCommand({ agent: 'skippedNewAutoReview', target: 'production', mode: 'live', action: 'run' }), /PRODUCTION_CONFIRMATION_REQUIRED/);
  assert.deepEqual(
    launchCommand({ agent: 'skippedNewAutoReview', target: 'local', mode: 'dry-run', action: 'run' }).args,
    ['skipped_new_auto_review_agent:run', '--target', 'local', '--dry-run'],
  );
  assert.deepEqual(
    launchCommand({ agent: 'skippedNewAutoReview', target: 'production', mode: 'live', action: 'run', confirmProduction: true }).args,
    ['skipped_new_auto_review_agent:run', '--target', 'production'],
  );

  const { config, root, state } = makeFixture(t);
  const now = Date.parse('2026-12-08T12:00:00Z');
  writeResult(config, root, { agent: 'skippedNewAutoReview', target: 'local', mode: 'live', trigger: 'cli' }, 'snar-live-1', {
    status: 'completed',
    counts: { fetched: 5, processed: 5, deleted: 2, pending: 3, incompleteTransient: 0, failed: 0 },
  }, '2026-12-08T11:50:00Z');

  const agentState = path.join(state, 'skipped_new_auto_review_agent');
  fs.mkdirSync(agentState, { recursive: true });
  fs.writeFileSync(path.join(agentState, 'status.json'), JSON.stringify({ target: 'local', status: 'running' }));
  fs.writeFileSync(path.join(agentState, 'run.lock'), JSON.stringify({
    pid: process.pid,
    host: os.hostname(),
    runId: 'snar-active-1',
    acquiredAt: '2026-12-08T11:58:00Z',
    updatedAt: '2026-12-08T11:59:55Z',
  }));

  const localRow = buildControlCenterSnapshot(config, 'local', root, now).agents.find(r => r.agent === 'skippedNewAutoReview');
  assert.equal(localRow?.name, 'Skipped New Auto Review');
  assert.equal(localRow?.health, 'healthy');
  assert.equal(localRow?.state, 'running');
  assert.equal(localRow?.latest?.runId, 'snar-live-1');

  const otherTargetRow = buildControlCenterSnapshot(config, 'local-test', root, now).agents.find(r => r.agent === 'skippedNewAutoReview');
  assert.equal(otherTargetRow?.state, 'not-running');
  assert.equal(otherTargetRow?.executionIssue, null);

  fs.rmSync(path.join(agentState, 'status.json'));
  const unownedRow = buildControlCenterSnapshot(config, 'local-test', root, now).agents.find(r => r.agent === 'skippedNewAutoReview');
  assert.equal(unownedRow?.state, 'unknown');
  assert.equal(unownedRow?.executionIssue, 'Process ownership or heartbeat unverified');

  const server = await startDashboardServer(config, { port: 0, root });
  t.after(() => server.close());
  const payload = await (await fetch(`${server.url}/api/control-center?target=local`)).json() as any;
  assert.equal(payload.localCommands.skippedNewAutoReview, 'node backend/cli.ts skipped_new_auto_review_agent:run --target local --dry-run');
  assert.deepEqual(payload.launchOptions.skippedNewAutoReview, { actions: ['run'], modes: ['dry-run', 'live'], defaultMode: 'dry-run' });

  const html = await (await fetch(`${server.url}/`)).text();
  assert.match(html, /Check status/);
  const marketingStatusRes = await fetch(`${server.url}/api/control-center/marketing-status`);
  assert.equal(marketingStatusRes.status, 200);
  const marketingStatusPayload = await marketingStatusRes.json() as any;
  assert.equal(marketingStatusPayload.status.state, 'not-started');
  assert.equal(marketingStatusPayload.lockPresent, false);
  assert.equal(marketingStatusPayload.stopRequested, false);

  const autoReviewStatusRes = await fetch(`${server.url}/api/control-center/skipped-new-auto-review-status`);
  assert.equal(autoReviewStatusRes.status, 200);
  const autoReviewStatusPayload = await autoReviewStatusRes.json() as any;
  assert.equal(autoReviewStatusPayload.status, 'not-started');
  assert.equal(autoReviewStatusPayload.policyVersion, null);
  assert.equal(autoReviewStatusPayload.lastRun, null);
});

test('movement retry reconciles original failed run to completed with workflow breakdown and deduplicates no-op', t => {
  const { config, root, logs } = makeFixture(t);
  const scope = { agent: 'movement', target: 'production', mode: 'live', trigger: 'cli' } as const;
  const dir = reportDirectory(config, root);

  const origDomainFailed = {
    executionId: '20261208_002649',
    target: 'production',
    dryRun: false,
    status: 'FAILED',
    errorCode: 'WEEKLY_SYNC_LOCK_ACTIVE',
    startedAt: '2026-12-08T00:26:49.495-05:00',
    finishedAt: '2026-12-08T00:26:54.743-05:00',
    workflows: {
      workflow_a: { pendingDatabaseRecords: 31, exportedRecords: 31, successfullyMoved: 0, totalVerifiedSuccessful: 0, totalUnresolved: 31 },
      workflow_b: { pendingDatabaseRecords: 40, exportedRecords: 40, successfullyMoved: 0, totalVerifiedSuccessful: 0, totalUnresolved: 40 },
    },
    overall: { pendingDatabaseRecords: 71, exportedRecords: 71, successfullyMoved: 0, failedMovement: 71, totalVerifiedSuccessful: 0, totalUnresolved: 71, verifiedSuccessPercentage: 0 },
  };
  writeResult(config, root, scope, 'tracked-orig', origDomainFailed, '2026-12-08T05:26:49.495Z');

  const origDomainCompleted = {
    ...origDomainFailed,
    status: 'COMPLETED',
    errorCode: null,
    finishedAt: '2026-12-08T17:20:31.124-05:00',
    workflows: {
      workflow_a: { pendingDatabaseRecords: 31, exportedRecords: 31, successfullyMoved: 31, totalVerifiedSuccessful: 31, totalUnresolved: 0 },
      workflow_b: { pendingDatabaseRecords: 40, exportedRecords: 40, successfullyMoved: 40, totalVerifiedSuccessful: 40, totalUnresolved: 0 },
    },
    overall: { pendingDatabaseRecords: 71, exportedRecords: 71, successfullyMoved: 71, failedMovement: 0, totalVerifiedSuccessful: 71, totalUnresolved: 0, verifiedSuccessPercentage: 100 },
  };
  fs.writeFileSync(path.join(logs, 'moving_master_skipped_new_20261208_002649.json'), JSON.stringify(origDomainCompleted));

  const noopDomain = {
    executionId: '20261208_171958',
    target: 'production',
    dryRun: false,
    status: 'NO_OP',
    startedAt: '2026-12-08T17:19:58.247-05:00',
    finishedAt: '2026-12-08T17:20:34.735-05:00',
    previousExecutionRecovery: { detected: true, previousExecutionId: '20261208_002649', action: 'resumed', outcome: 'COMPLETED', preservedUnresolvedCount: 0 },
    overall: { pendingDatabaseRecords: 0, exportedRecords: 0, successfullyMoved: 0, failedMovement: 0, totalVerifiedSuccessful: 0, totalUnresolved: 0, verifiedSuccessPercentage: 0 },
  };
  writeResult(config, root, scope, 'tracked-noop', noopDomain, '2026-12-08T22:19:58.247Z');
  fs.writeFileSync(path.join(logs, 'moving_master_skipped_new_20261208_171958.json'), JSON.stringify(noopDomain));

  const reconciled = reconcileTrackedRuns(dir, 'movement', 'production', 'live', '20261208_002649', origDomainCompleted);
  assert.equal(reconciled, 1);

  const history = agentHistory(config, 'movement', 'production', root).reports;
  assert.equal(history.length, 2);
  assert.equal(history[0]?.runId, 'tracked-noop');
  assert.equal(history[0]?.status, 'no-op');
  assert.match(history[0]?.summary ?? '', /resumed 20261208_002649: COMPLETED/);
  assert.equal(history[1]?.runId, 'tracked-orig');
  assert.equal(history[1]?.status, 'succeeded');
  assert.equal(history[1]?.summary, '71/71 moved & verified (A: 31/31, B: 40/40)');
  const md = reportMarkdown(history[1]!);
  assert.match(md, /Overall: 71\/71 successfully moved and verified \(100%, 0 unresolved\)/);
  assert.match(md, /workflow_a: 31\/31 moved and verified/);
  assert.match(md, /workflow_b: 40\/40 moved and verified/);
});

test('weekly sync history shows only week-level pipeline runs and excludes per-batch logs', t => {
  const { config, root, logs } = makeFixture(t);
  const weeklyState = path.join(root, 'runtime', 'state', 'weekly_sync_agent');
  for (const [week, startedAt, finishedAt] of [
    ['2026-W49', '2026-12-01T15:00:00-05:00', '2026-12-01T16:00:00-05:00'],
    ['2026-W50', '2026-12-07T15:41:51-05:00', '2026-12-08T16:59:10-05:00'],
  ] as const) {
    const dir = path.join(weeklyState, week, 'normal__production__all');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'pipeline.json'), JSON.stringify({
      id: `pipe-${week}`,
      mode: 'normal',
      target: 'production',
      week,
      status: 'completed',
      startedAt,
      finishedAt,
      expected: { created: 288, updated: 25834, createdBySource: { master: 87, skipped_new: 201 } },
      actual: { created: 288, updated: 25834, createdBySource: { master: 87, skipped_new: 201 } },
      batches: [{ id: `batch-final-${week}`, batch: '01' }],
    }));
  }
  fs.writeFileSync(path.join(logs, 'autonomous_normal_old-batch-attempt.json'), JSON.stringify({
    id: 'old-batch-attempt',
    mode: 'normal',
    target: 'production',
    batch: '18',
    week: '2026-W50',
    status: 'discrepancy',
    startedAt: '2026-12-08T13:22:00-05:00',
    finishedAt: '2026-12-08T14:16:05-05:00',
  }));

  const history = agentHistory(config, 'weekly', 'production', root).reports;
  assert.deepEqual(history.map(r => r.runId), ['pipe-2026-W50', 'pipe-2026-W49']);
  assert.equal(history[0]?.summary, '2026-W50 · Completed successfully');
  assert.equal(history[1]?.summary, '2026-W49 · Completed successfully');
  const md = reportMarkdown(history[0]!);
  assert.match(md, /Created: 288 \/ 288 \(master: 87 \/ 87, skipped_new: 201 \/ 201\)/);
  assert.match(md, /actualCreatedMaster: 87/);
  assert.match(md, /actualCreatedSkippedNew: 201/);
});
