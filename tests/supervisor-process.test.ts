import assert from 'node:assert/strict';
import test from 'node:test';
import { runSupervisorProcess } from '../backend/supervisor-process.ts';

test('runSupervisorProcess parses valid JSON stdout and collects diagnostics', async () => {
  const result = await runSupervisorProcess({
    executable: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify({ ok: true })); process.stderr.write("warning: sample\\n");'],
    cwd: process.cwd(),
  }, 5_000);
  assert.equal(result.diagnostics.outcome, 'closed');
  assert.equal(result.diagnostics.exitCode, 0);
  assert.deepEqual(result.json, { ok: true });
  assert.equal(result.diagnostics.warningLines, 1);
  assert.equal(result.diagnostics.errorLines, 0);
});

test('runSupervisorProcess preserves JSON on nonzero exit', async () => {
  const result = await runSupervisorProcess({
    executable: process.execPath,
    args: ['-e', 'process.stdout.write(JSON.stringify({ accepted: false })); process.exitCode = 1;'],
    cwd: process.cwd(),
  }, 5_000);
  assert.equal(result.diagnostics.outcome, 'closed');
  assert.equal(result.diagnostics.exitCode, 1);
  assert.deepEqual(result.json, { accepted: false });
});

test('runSupervisorProcess returns null json on invalid JSON stdout', async () => {
  const result = await runSupervisorProcess({
    executable: process.execPath,
    args: ['-e', 'process.stdout.write("not-json");'],
    cwd: process.cwd(),
  }, 5_000);
  assert.equal(result.diagnostics.outcome, 'closed');
  assert.equal(result.json, null);
});

test('runSupervisorProcess records timeout outcome', async () => {
  const result = await runSupervisorProcess({
    executable: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 5000);'],
    cwd: process.cwd(),
  }, 100);
  assert.equal(result.diagnostics.outcome, 'timeout');
  assert.equal(result.json, null);
});
