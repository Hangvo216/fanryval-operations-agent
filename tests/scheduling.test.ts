import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateSchedule } from '../backend/schedule-config.ts';
import { weeklyCalendar } from '../backend/scheduling.ts';
import { runScheduledSlot, scheduledSlot } from '../backend/autonomous-scheduler.ts';
import { scheduleCases } from './fixtures/schedule-cases.ts';
import type { AgentConfig } from '../backend/config.ts';
import type { Summary } from '../backend/autonomous.ts';

const preference = { enabled: true, dayOfWeek: 1, localTime: '13:00', timeZone: 'UTC', missedPolicy: 'manual-review' as const };
const at = '2026-11-30T13:00:00.000Z';
const now = Date.parse(at);

function fixture(t: test.TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-sched-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const root = path.join(directory, 'agent'), sync = path.join(directory, 'sync'), importer = path.join(directory, 'importer');
  for (const dir of [root, sync, importer]) fs.mkdirSync(dir);
  const config: AgentConfig = {
    schemaVersion: 1,
    sync: { checkout: sync, executable: process.execPath, args: [], entryPoint: 'weekly_sync.py' },
    importer: { checkout: importer, executable: process.execPath, args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 14782 },
    scheduling: preference,
  };
  return { root, config };
}

for (const item of scheduleCases) {
  test(`weekly scheduling: ${item.name}`, () => {
    const calendar = weeklyCalendar(item.preference, Date.parse(item.now))!;
    assert.equal(calendar.previous?.at, item.previous);
    assert.equal(calendar.previous?.week, item.week);
    assert.equal(calendar.previous?.resolution, item.resolution);
    assert.equal(calendar.next?.at, item.next);
  });
}

test('schedule config defaults remain disabled and unconfigured without choosing a calendar', () => {
  assert.deepEqual(validateSchedule({ enabled: false }), { enabled: false, dayOfWeek: null, localTime: null, timeZone: null, missedPolicy: 'manual-review' });
  assert.equal(validateSchedule(preference).enabled, true);
});

test('invalid, partial, credential-bearing, timezone and missed-policy fields fail closed', () => {
  for (const input of [
    { enabled: true }, { ...preference, dayOfWeek: 0 }, { ...preference, localTime: '24:00' },
    { ...preference, localTime: '1:00' }, { ...preference, timeZone: 'Invalid/SECRET' },
    { ...preference, timeZone: null }, { ...preference, missedPolicy: 'auto-catch-up' },
    { ...preference, missedPolicy: ['skip'] }, { ...preference, token: 'SECRET' },
  ]) {
    assert.throws(() => validateSchedule(input));
  }
});

test('scheduledSlot matches within 60 seconds and runScheduledSlot dispatches once per week', async t => {
  const { root, config } = fixture(t);
  assert.equal(scheduledSlot(config, now - 1000), null);
  assert.equal(scheduledSlot(config, now + 60_000), null);
  assert.equal(scheduledSlot(config, now + 30_000)?.week, '2026-W49');

  let calls = 0;
  const run = async (): Promise<Summary> => {
    calls++;
    return {
      id: 'run-1', mode: 'normal', target: 'local', status: 'completed',
      syncExecutionId: 'sync-1', expected: { created: 0, updated: 0 }, actual: { created: 0, updated: 0 },
      totalSteps: 1, code: null, startedAt: at, finishedAt: at,
    };
  };

  const first = await runScheduledSlot(config, run, now + 1000, root);
  assert.equal(first.status, 'dispatched');
  assert.equal(calls, 1);

  const second = await runScheduledSlot(config, run, now + 2000, root);
  assert.equal(second.status, 'already-dispatched');
  assert.equal(calls, 1);
});

test('runScheduledSlot retries failed runs up to maxAttempts and stops at retry-exhausted', async t => {
  const { root, config } = fixture(t);
  let calls = 0;
  const run = async (): Promise<Summary> => {
    calls++;
    return {
      id: `run-${calls}`, mode: 'normal', target: 'local', status: calls < 2 ? 'failed' : 'completed',
      syncExecutionId: null, expected: null, actual: null,
      totalSteps: 1, code: calls < 2 ? 'TRANSIENT' : null, startedAt: at, finishedAt: at,
    };
  };

  const first = await runScheduledSlot(config, run, now + 1000, root, 3);
  assert.equal(first.status, 'dispatched');
  assert.equal(calls, 1);

  const second = await runScheduledSlot(config, run, now + 2000, root, 3);
  assert.equal(second.status, 'dispatched');
  assert.equal(calls, 2);

  const third = await runScheduledSlot(config, run, now + 3000, root, 3);
  assert.equal(third.status, 'already-dispatched');
  assert.equal(calls, 2);
});
