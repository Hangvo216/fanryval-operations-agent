import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { operationalSupervisorAdapter, parseSupervisorLaunch, parseSupervisorStatus, supervisorAdapter, supervisorCommand } from '../backend/supervisor.ts';
import type { SupervisorDiagnostics } from '../backend/supervisor-process.ts';
import type { AgentConfig } from '../backend/config.ts';

const week = '2026-W49', eid = 'fixture-execution';
const diagnostics = (exitCode = 0): SupervisorDiagnostics => ({
  exitCode, signal: null, outcome: 'closed', stdoutBytes: 10,
  stderrBytes: 0, stderrSha256: 'a'.repeat(64), warningLines: 0, errorLines: 0,
});
const identity = () => ({
  schema_version: 1, execution_id: eid, run_id: week, claim_token: 'secret-never-project',
  pid: 123, host: 'fixture', started_at: '2026-12-01T11:00:00.123456-05:00', invocation: 'full',
});
const ready = () => ({
  schema_version: 1, state: 'available', available: true, recovery_required: false,
  owner: null, claim_sha256: null, checkpoint: null,
});
const completed = () => ({
  ...ready(), state: 'completed',
  last_execution: { ...identity(), state: 'completed', exit_code: 0, recovery_required: false, ended_at: '2026-12-01T12:00:00+00:00' },
  checkpoint: { run_id: week, last_execution_id: eid, status: 'complete', batches: {} },
});
const launch = () => ({
  schema_version: 1, accepted: true, state: 'completed', execution_id: eid,
  run_id: week, exit_code: 0, recovery_required: false, weekly_status: 'complete',
});

function fixture(t: test.TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-sup-'));
  t.after(() => {
    assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const sync = path.join(directory, 'sync'), importer = path.join(directory, 'importer');
  [sync, importer].forEach(dir => fs.mkdirSync(dir));
  const config: AgentConfig = {
    schemaVersion: 1,
    sync: { checkout: sync, executable: process.execPath, args: [], entryPoint: 'weekly_sync.py' },
    importer: { checkout: importer, executable: process.execPath, args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 4781 },
    scheduling: { enabled: false },
  };
  return { config };
}

test('supervisorCommand builds status and launch commands', t => {
  const { config } = fixture(t);
  assert.deepEqual(supervisorCommand(config, 'status').args, ['-B', 'weekly_sync.py', '--status-json']);
  assert.deepEqual(supervisorCommand(config, 'launch').args, ['-B', 'weekly_sync.py', '--launch-json']);
});

test('parseSupervisorStatus validates completed and running payloads without exposing claim tokens', () => {
  const parsed = parseSupervisorStatus(completed());
  assert.equal(parsed.state, 'completed');
  assert.equal(parsed.lastExecutionId, eid);
  assert.equal(parsed.checkpointExecutionId, eid);
  assert.equal(parsed.checkpointStatus, 'complete');
  assert.doesNotMatch(JSON.stringify(parsed), /secret-never-project/);

  const running = parseSupervisorStatus({
    schema_version: 1, state: 'running', available: false, recovery_required: false,
    owner: { ...identity(), state: 'running' }, claim_sha256: 'b'.repeat(64), checkpoint: null,
  });
  assert.equal(running.condition, 'in-progress');
  assert.equal(running.ownerExecutionId, eid);
});

test('parseSupervisorLaunch validates accepted and rejected launches', () => {
  const ok = parseSupervisorLaunch(launch(), diagnostics(0));
  assert.equal(ok.accepted, true);
  assert.equal(ok.executionId, eid);
  assert.equal(ok.weeklyStatus, 'complete');

  const rejected = parseSupervisorLaunch({
    schema_version: 1, accepted: false, state: 'launch_rejected', exit_code: 1,
    status: ready(),
  }, diagnostics(1));
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.state, 'launch_rejected');
});

test('supervisorAdapter keeps live launch disabled unless injected, while operationalSupervisorAdapter enables launch', async t => {
  const { config } = fixture(t);
  const disabled = supervisorAdapter(config);
  assert.equal(disabled.launchEnabled, false);
  await assert.rejects(disabled.launch(), /LIVE_SUPERVISOR_LAUNCH_DISABLED/);

  const operational = operationalSupervisorAdapter(config);
  assert.equal(operational.launchEnabled, true);
});
