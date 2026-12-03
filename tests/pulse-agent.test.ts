import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { executePulseImport, getPulseStatus } from '../backend/pulse-agent.ts';
import type { PulseDriveFile } from '../backend/pulse-drive.ts';
import { excelToPulseCsv, PulseReadError } from '../backend/pulse-drive.ts';
import { validateConfig } from '../backend/config.ts';

const batchFor = (startsAt: string) => [{ row: 2, review_token: 'f'.repeat(32), payload: {
  id: 'd3189ff9-7102-4d15-a5e8-54509bfee624', headline: 'A post', starts_at: startsAt,
} }];
const uploaded = (id: string, name = id): PulseDriveFile => ({
  id, name, createdTime: '2026-12-02T18:00:00Z', format: /\.xlsx$/i.test(name) ? 'excel' : 'google-sheet',
});

test('Excel workbooks convert their first tab to CSV with Unicode, quotes, and empty trailing cells', async () => {
  const { utils, write } = await import('xlsx');
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['headline', 'post_body', 'starts_at'], ['Nhạc, mới', 'Two "lines"\nHere', '']]), 'Posts');
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['headline'], ['Ignored']]), 'Other');
  for (const bookType of ['xlsx', 'biff8'] as const) {
    const excel = write(workbook, { type: 'buffer', bookType });
    assert.equal((await excelToPulseCsv(excel)).toString('utf8'), 'headline,post_body,starts_at\n"Nhạc, mới","Two ""lines""\nHere",');
  }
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
  const options = fixture(t, [uploaded('z', 'copy.xlsx'), uploaded('a')]);
  let reviews = 0;
  let applies = 0;
  const run = (dryRun = false) => executePulseImport({ ...options, dryRun, async importer(request) {
    if (request.action === 'review') {
      reviews++;
      return { status: 'reviewed', batch: batchFor(request.startsAt) };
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
  options.drive.list = async () => [uploaded('a', 'renamed'), uploaded('z', 'copy.xlsx')];
  assert.equal((await run()).counts.skipped, 2);
  assert.equal(applies, 1);
  assert.equal(reviews, 2);
});

test('Pulse recognizes a committed batch after a lost response without applying it again', async t => {
  const options = fixture(t);
  const actions: string[] = [];
  let reviewed: ReturnType<typeof batchFor> | undefined;
  const run = () => executePulseImport({ ...options, async importer(request) {
    actions.push(request.action);
    if (request.action === 'review') {
      assert.match(request.startsAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      const delay = Date.parse(request.startsAt) - Date.now();
      assert.ok(delay >= 295_000 && delay <= 300_000);
      reviewed = batchFor(request.startsAt);
      return { status: 'reviewed', batch: reviewed };
    }
    assert.deepEqual(request.batch, reviewed);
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
  let reviewed: ReturnType<typeof batchFor> | undefined;
  let applies = 0;
  const run = () => executePulseImport({ ...options, async importer(request) {
    actions.push(request.action);
    if (request.action === 'review') {
      reviewed = batchFor(request.startsAt);
      return { status: 'reviewed', batch: reviewed };
    }
    assert.deepEqual(request.batch, reviewed);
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
    if (request.action === 'review') return { status: 'reviewed', batch: batchFor(request.startsAt) };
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
    if (request.action === 'review') return request.csv === 'a'
      ? { status: 'invalid', rows: [2] } : { status: 'reviewed', batch: batchFor(request.startsAt) };
    return request.action === 'apply' ? { status: 'applied', count: 1 } : { status: 'satisfied' };
  } });
  assert.equal(downloads, 3);
  assert.equal(report.status, 'attention-required');
  assert.equal(report.counts.failed, 1);
  assert.equal(report.counts.successful, 1);
  assert.deepEqual(report.files[0]?.invalidRows, [2]);
});

test('Pulse blocks an importer that reviewed a different starts_at', async t => {
  const options = fixture(t);
  const report = await executePulseImport({ ...options, async importer(request) {
    assert.equal(request.action, 'review');
    return { status: 'reviewed', batch: batchFor('2026-01-01T00:00:00.000Z') };
  } });
  assert.equal(report.files[0]?.code, 'PULSE_START_TIME_NOT_REVIEWED');
  assert.equal(report.counts.successful, 0);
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
