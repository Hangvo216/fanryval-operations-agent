import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executePulseImport, getPulseStatus } from '../backend/pulse-agent.ts';
import type { PulseDriveFile } from '../backend/pulse-drive.ts';
import { PulseReadError } from '../backend/pulse-drive.ts';
import { validateConfig } from '../backend/config.ts';

const batch = [{ row: 2, review_token: 'f'.repeat(32), payload: { id: 'd3189ff9-7102-4d15-a5e8-54509bfee624', headline: 'A post' } }];
const uploaded = (id: string, name = `${id}.csv`): PulseDriveFile => ({
  id, name, createdTime: '2026-12-02T18:00:00Z', md5Checksum: '', size: '',
});

function fixture(t: test.TestContext, listing = [uploaded('a')]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-pulse-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'agent');
  fs.mkdirSync(root);
  const config = validateConfig({
    schemaVersion: 1,
    sync: { checkout: path.join(dir, 'sync'), executable: path.join(dir, 'python.exe'), args: [], entryPoint: 'weekly_sync.py' },
    importer: { checkout: path.join(dir, 'importer'), executable: process.execPath, args: [],
      prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 4781 },
    scheduling: { enabled: false },
    pulseImport: { folderId: 'folder' },
  });
  const drive = { list: async () => [...listing], download: async () => Buffer.from('headline\nA post') };
  return { config, root, target: 'local-test' as const, drive, retryDelayMs: 1 };
}

test('Pulse skips identical uploads and renamed processed files, and dry run leaves the ledger empty', async t => {
  const options = fixture(t, [uploaded('z'), uploaded('a')]);
  let reviews = 0;
  let applies = 0;
  const run = (dryRun = false) => executePulseImport({ ...options, dryRun, async importer(request) {
    if (request.action === 'review') {
      reviews++;
      return { status: 'reviewed', batch };
    }
    if (request.action === 'apply') {
      applies++;
      return { status: 'applied', count: 1 };
    }
    return { status: 'satisfied' };
  } });

  const preview = await run(true);
  assert.deepEqual(preview.files.map(file => [file.fileId, file.status]), [['a', 'ready'], ['z', 'skipped']]);
  assert.equal(applies, 0);
  assert.equal(getPulseStatus(options.config, options.target, options.root).status, 'not-started');
  const applied = await run();
  assert.equal(applied.counts.successful, 1);
  assert.equal(applied.counts.skipped, 1);
  options.drive.list = async () => [uploaded('a', 'renamed.csv'), uploaded('z')];
  assert.equal((await run()).counts.skipped, 2);
  assert.equal(applies, 1);
  assert.equal(reviews, 2);
});

test('Pulse recognizes a committed batch after a lost response without applying it again', async t => {
  const options = fixture(t);
  const actions: string[] = [];
  const run = () => executePulseImport({ ...options, async importer(request) {
    actions.push(request.action);
    if (request.action === 'review') return { status: 'reviewed', batch };
    assert.deepEqual(request.batch, batch);
    if (request.action === 'apply') throw new PulseReadError('PULSE_IMPORTER_TIMEOUT');
    return { status: 'satisfied' };
  } });
  assert.equal((await run()).counts.unresolved, 1);
  assert.equal(getPulseStatus(options.config, options.target, options.root).pending[0]?.attempts, 1);
  assert.equal((await run()).files[0]?.code, 'RECOVERED_VERIFIED_STATE');
  assert.deepEqual(actions, ['review', 'apply', 'inspect']);
});

test('Pulse replays an unconfirmed apply only after inspecting the original batch', async t => {
  const options = fixture(t);
  const actions: string[] = [];
  let applies = 0;
  const run = () => executePulseImport({ ...options, async importer(request) {
    actions.push(request.action);
    if (request.action === 'review') return { status: 'reviewed', batch };
    assert.deepEqual(request.batch, batch);
    if (request.action === 'inspect') return { status: applies === 1 ? 'unchanged' : 'satisfied' };
    applies++;
    return applies === 1 ? { status: 'unknown', code: 'PULSE_APPLY_UNCONFIRMED' } : { status: 'applied', count: 1 };
  } });
  assert.equal((await run()).counts.unresolved, 1);
  assert.equal((await run()).counts.successful, 1);
  assert.deepEqual(actions, ['review', 'apply', 'inspect', 'apply', 'inspect']);
});

test('Pulse holds an acknowledged import with mismatched readback and blocks matching reuploads', async t => {
  const options = fixture(t, [uploaded('a'), uploaded('copy')]);
  let applies = 0;
  const run = (retryFailed = false) => executePulseImport({ ...options, retryFailed, async importer(request) {
    if (request.action === 'review') return { status: 'reviewed', batch };
    if (request.action === 'inspect') return { status: 'changed' };
    applies++;
    return { status: 'applied', count: 1 };
  } });
  assert.deepEqual((await run()).files.map(file => file.code), ['PULSE_READBACK_MISMATCH', 'IDENTICAL_CONTENT_AWAITING_RECOVERY']);
  assert.equal((await run(true)).counts.unresolved, 2);
  assert.equal(applies, 1);
});

test('Pulse continues after an invalid file and retries transient reads', async t => {
  const options = fixture(t, [uploaded('a'), uploaded('b')]);
  let downloads = 0;
  const report = await executePulseImport({ ...options, drive: { ...options.drive, async download(file) {
    if (++downloads === 1) throw new PulseReadError('PULSE_DRIVE_UNAVAILABLE');
    return Buffer.from(file.id);
  } }, async importer(request) {
    if (request.action === 'review') return request.csv === 'a' ? { status: 'invalid', rows: [2] } : { status: 'reviewed', batch };
    return request.action === 'apply' ? { status: 'applied', count: 1 } : { status: 'satisfied' };
  } });
  assert.equal(downloads, 3);
  assert.equal(report.status, 'attention-required');
  assert.equal(report.counts.failed, 1);
  assert.equal(report.counts.successful, 1);
  assert.deepEqual(report.files[0]?.invalidRows, [2]);
});

test('Pulse rejects overlapping runs against the same target', async t => {
  const options = fixture(t, []);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const owner = executePulseImport({ ...options, drive: { ...options.drive, async list() {
    await gate;
    return [];
  } } });
  try { await assert.rejects(executePulseImport(options), { code: 'CONCURRENT_RUN_IN_PROGRESS' }); }
  finally { release(); await owner; }
});
