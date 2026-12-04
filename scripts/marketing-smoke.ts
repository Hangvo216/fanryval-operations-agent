import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runMarketing } from '../backend/marketing-agent.ts';
import { marketingFixture } from '../tests/fixtures/marketing-fixture.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-marketing-smoke-'));
try {
  const f = marketingFixture(root);
  const states = [(await runMarketing(f)).state, (await runMarketing(f)).state, (await runMarketing(f)).state];
  assert.deepEqual(states, ['succeeded', 'succeeded', 'idle']);
  assert.equal(f.control.objects.size, 2); assert.equal(f.renderer.peak, 1);
  console.log(JSON.stringify({ verification: 'fixture-only; no playable MP4s or real storage', states,
    renders: f.renderer.calls, finalized: f.control.jobs.filter(j => j.state === 'succeeded').length,
    peakConcurrentRenders: f.renderer.peak, productionAccess: false }, null, 2));
} finally { fs.rmSync(root, { recursive: true, force: true }); }
