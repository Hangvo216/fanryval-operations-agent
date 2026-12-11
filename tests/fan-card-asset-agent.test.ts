import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import type { AgentConfig } from '../backend/config.ts';
import { acquireScopeLock } from '../backend/checkpoint.ts';
import { launchCommand } from '../backend/control-center-launch.ts';
import { runFanCard } from '../backend/fan-card-asset-agent.ts';
import type { FanCardOptions } from '../backend/fan-card-asset-agent.ts';
import { hash, parseWire, validateJournal, validateLocal } from '../backend/fan-card-contract.ts';
import { digest } from '../backend/marketing-contract.ts';

const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/fan-card-review-v1.json', import.meta.url), 'utf8'));
const fixtureScript = fileURLToPath(new URL('./fixtures/fan-card-bridge.mjs', import.meta.url));
const batchId = golden.upload_manifest.batch_id as string;
const bytes = Buffer.from(golden.webp_base64, 'base64');
const save = (file: string, body: object) => fs.writeFileSync(file, JSON.stringify(body));
const reseal = (data: Record<string, unknown>, field: string) => {
  const { [field]: _, ...body } = data;
  data[field] = digest(body);
};

test('golden YCI and MH seals, Vietnamese note, and strict journal validation', () => {
  const { manifest } = validateLocal(golden.local_manifest, batchId);
  assert.deepEqual(manifest, golden.upload_manifest);
  assert.equal(hash(bytes), manifest.items[0]?.content_sha256);
  assert.deepEqual(validateJournal(parseWire(JSON.stringify(golden.journal)), manifest), golden.journal);
  assert.match(JSON.stringify(golden.journal), /[^\x00-\x7f]/);
  assert.throws(() => parseWire('{"nested":[{"a":1,"\\u0061":2}]}'), /DUPLICATE_JSON_KEY/);
  for (const [update, code] of [
    [(j: any) => { j.items[0].events[0].revision = 2; }, /JOURNAL_EVENT/],
    [(j: any) => { j.items[0].events.at(-1).undo_target_event_id = batchId; }, /JOURNAL_UNDO/],
    [(j: any) => { j.items[0].content_sha256 = '0'.repeat(64); }, /JOURNAL_ITEM/],
  ] as const) {
    const journal = structuredClone(golden.journal);
    update(journal);
    reseal(journal, 'journal_sha256');
    assert.throws(() => validateJournal(journal, manifest), code);
  }
  const injected = structuredClone(golden.local_manifest);
  injected.manifest.items[0].source_rel_path = 'private.webp';
  reseal(injected.manifest, 'manifest_sha256');
  reseal(injected, 'local_manifest_sha256');
  assert.throws(() => validateLocal(injected, batchId), /CONTRACT_FIELDS/);
});

test('Control Center uses explicit selection and confirmation', () => {
  assert.throws(() => launchCommand({ agent: 'fanCard', action: 'upload', mode: 'dry-run', target: 'local-test' }), /FOLDER_REQUIRED/);
  assert.throws(() => launchCommand({ agent: 'fanCard', action: 'finalize', mode: 'live', target: 'production', batchId }),
    /PRODUCTION_CONFIRMATION_REQUIRED/);
  assert.deepEqual(launchCommand({ agent: 'fanCard', action: 'upload', mode: 'dry-run', target: 'local-test',
    folder: 'staging/selected folder' }).args,
  ['fan_card_asset_agent:upload', '--target', 'local-test', '--folder', 'staging/selected folder', '--dry-run']);
});

async function fixture(t: TestContext, reject = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fan-card-agent-'));
  const yci = path.join(root, 'yci'), workspace = path.join(root, 'workspace'), mhCheckout = path.join(root, 'destination');
  const folder = path.join(workspace, 'staging');
  const destination = path.join(mhCheckout, 'public', 'fan-card-assets');
  const local = structuredClone(golden.local_manifest);
  const journal = structuredClone(golden.journal);
  const source = 'staging/selected.webp';
  local.sources[0].source_rel_path = source;
  reseal(local, 'local_manifest_sha256');
  if (reject) {
    journal.items[0].events = [{ ...journal.items[0].events[0], decision: 'reject', reason_codes: ['other'],
      note: 'Ảnh thử nghiệm', undo_target_event_id: null }];
    journal.items[0].final_decision = 'reject';
    reseal(journal, 'journal_sha256');
  }
  const item = local.manifest.items[0];
  const key = `${batchId}/${item.asset_id}/${item.content_sha256}.webp`;
  for (const dir of [path.join(yci, 'scripts'), folder, path.join(destination, item.artist_key)]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(yci, 'scripts', 'fan_card_review_bridge.py'), '');
  const sourceFile = path.join(workspace, source);
  fs.writeFileSync(sourceFile, bytes);
  const savedFixture = path.join(workspace, 'fixture.json');
  save(savedFixture, { local, journal, source, folder, counters: { import: 0, move: 0, publish: 0 },
    interruptImport: !reject, interruptMove: !reject, interruptPublish: !reject });
  const preserved = path.join(destination, item.artist_key, 'cutout1.webp');
  const published = path.join(destination, item.artist_key, 'cutout2.webp');
  fs.writeFileSync(preserved, 'unrelated existing bytes');
  const behavior = { reviewed: false, grantWrongPath: false, sealInterrupted: !reject, cleanupInterrupted: !reject, drained: reject };
  let state = 'uploading', verified = false, object: Buffer | undefined;
  let importSha: string | null = null, publishSha: string | null = null;
  let puts = 0, creates = 0, cleanupCalls = 0;
  const secretKey = 'sb_secret_' + 'Z'.repeat(31);
  const status = () => ({ batch_id: batchId, manifest_sha256: local.manifest.manifest_sha256, state,
    updated_at: '2026-12-10T22:00:00.000Z', total: 1, verified: Number(verified), removed: Number(state === 'cleaned'),
    journal_sha256: ['uploading', 'open'].includes(state) ? null : journal.journal_sha256,
    import_sha256: importSha, publish_sha256: publishSha, pending: Number(!behavior.reviewed),
    keep: Number(behavior.reviewed && !reject), reject: Number(behavior.reviewed && reject) });
  let origin: string;
  let serverAssertion: unknown;
  const server = http.createServer(async (req, res) => {
    const send = (code: number, data: object) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    try {
      const request = new URL(req.url!, origin);
      if (req.method === 'OPTIONS') {
        assert.equal(request.pathname, '/rest/v1/rpc/review_cutout_worker');
        assert.equal(req.headers.apikey, secretKey);
        assert.equal(req.headers.authorization, 'Bearer ' + secretKey);
        res.writeHead(204);
        res.end();
        return;
      }
      assert.equal(req.headers.apikey, secretKey);
      assert.equal(req.headers.authorization, 'Bearer ' + secretKey);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      if (request.pathname === `/storage/v1/object/info/fan-card-cutout-review/${key}` && req.method === 'GET') {
        return object ? send(200, { name: key }) : send(404, { statusCode: '404', error: 'not_found' });
      }
      if (request.pathname === `/storage/v1/object/fan-card-cutout-review/${key}` && req.method === 'POST') {
        assert.equal(req.headers['x-upsert'], 'false');
        assert.deepEqual(raw, bytes);
        puts++;
        object = raw;
        return send(503, { error: 'UNAVAILABLE' }); // The bytes made it despite a lost response.
      }
      if (request.pathname === `/storage/v1/object/fan-card-cutout-review/${key}` && req.method === 'GET') {
        if (!object) return send(404, { statusCode: '404', error: 'not_found' });
        res.writeHead(200, { 'content-type': 'image/webp' });
        res.end(object);
        return;
      }
      if (request.pathname === '/storage/v1/object/fan-card-cutout-review' && req.method === 'DELETE') {
        const body = JSON.parse(raw.toString());
        assert.deepEqual(body, { prefixes: [key] });
        if (behavior.cleanupInterrupted) { behavior.cleanupInterrupted = false; return send(503, { error: 'DELETE_RETRY' }); }
        object = undefined;
        return send(200, [{ name: key }]);
      }
      assert.equal(request.pathname, '/rest/v1/rpc/review_cutout_worker');
      const rpcBody = JSON.parse(raw.toString());
      const operation = rpcBody.p_action as string;
      const data = rpcBody.p_body;
      assert.equal(data.batch_id, batchId);
      switch (operation) {
        case 'create':
          creates++;
          assert.deepEqual(data.manifest, local.manifest);
          return send(200, status());
        case 'status': return send(200, status());
        case 'describe_upload':
          assert.equal(data.asset_id, item.asset_id);
          assert.equal(data.content_sha256, item.content_sha256);
          return send(200, { object_key: behavior.grantWrongPath ? 'wrong' : key, byte_size: item.byte_size, verified, repair_id: null });
        case 'grant_upload':
          return send(200, { object_key: key, byte_size: item.byte_size, verified, repair_id: null });
        case 'mark_verified':
          assert.deepEqual(object, bytes);
          verified = true;
          return send(200, { object_key: key, byte_size: item.byte_size, verified: true, repair_id: null });
        case 'activate':
          assert(verified);
          state = 'open';
          return send(200, status());
        case 'seal':
          assert(behavior.reviewed);
          state = 'sealed';
          if (behavior.sealInterrupted) { behavior.sealInterrupted = false; return send(503, { message: 'UNAVAILABLE' }); }
          return send(200, journal);
        case 'journal': return send(200, journal);
        case 'record_import':
          assert.equal(state, 'sealed');
          assert.equal(data.items[0].local_review_id, 41);
          assert.equal(data.items[0].decision, reject ? 'reject' : 'keep');
          importSha = digest(data);
          state = 'imported';
          return send(200, { receipt_sha256: importSha, state });
        case 'record_publish':
          assert.equal(state, 'imported');
          assert.equal(data.items[0].published_sha256, reject ? null : item.content_sha256);
          assert.equal(fs.existsSync(published), !reject);
          publishSha = digest(data);
          state = 'published';
          return send(200, { receipt_sha256: publishSha, state });
        case 'cleanup_plan':
          assert(importSha && publishSha);
          cleanupCalls++;
          if (!behavior.drained) return send(200, { state, retry_at: '2030-01-01T00:00:00Z', items: [] });
          if (state === 'cleaned') return send(200, { state: 'cleaned', items: [] });
          return send(200, { state: 'published', items: [{ asset_id: item.asset_id, content_sha256: item.content_sha256, object_key: key }] });
        case 'cleanup_mark':
          assert.equal(object, undefined);
          state = 'cleaned';
          return send(200, { state: 'cleaned', items: [] });
        default: throw Error('Unexpected call ' + operation);
      }
    } catch (error) { serverAssertion = error; send(500, { message: 'UNAVAILABLE' }); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  origin = `http://127.0.0.1:${port}`;
  const original = { database: process.env.TEST_DATABASE_URL, secret: process.env.CUTOUT_REVIEW_SECRET_KEY_LOCAL_TEST };
  process.env.TEST_DATABASE_URL = `postgresql://fixture@127.0.0.1:${port + 1}/postgres`;
  process.env.CUTOUT_REVIEW_SECRET_KEY_LOCAL_TEST = secretKey;
  t.after(async () => {
    for (const [key, value] of Object.entries({ TEST_DATABASE_URL: original.database, CUTOUT_REVIEW_SECRET_KEY_LOCAL_TEST: original.secret })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(root, { recursive: true, force: true });
    if (serverAssertion) throw serverAssertion;
  });
  const config: AgentConfig = { schemaVersion: 1,
    sync: { checkout: yci, executable: process.execPath, args: [fixtureScript], entryPoint: 'weekly_sync.py' },
    importer: { checkout: path.join(root, 'actual-mh'), executable: process.execPath, args: [],
      prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' }, scheduling: { enabled: false }, server: { port: 4781 },
    fanCard: { 'local-test': { workspace, mhCheckout, supabaseOrigin: origin, reviewOrigin: 'http://127.0.0.1:5176' } },
  };
  const run = async (operation: FanCardOptions['operation'], options: Partial<FanCardOptions> = {}) => {
    const result = await runFanCard(config, { root, target: 'local-test', batchId, operation, ...options });
    assert('batchId' in result);
    return result;
  };
  return { run, config, root, behavior, sourceFile, savedFixture, preserved, published,
    calls: () => ({ puts, creates, cleanupCalls }), credentials: [secretKey] };
}

test('orchestration reconciles exact uploads, stage interruption and partial cleanup', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run('upload'), /FOLDER_REQUIRED/);
  await assert.rejects(f.run('upload', { folder: '..' }), /UNSAFE_FOLDER/);
  const location = f.config.fanCard!['local-test']!;
  const correctOrigin = location.supabaseOrigin;
  location.supabaseOrigin = 'http://127.0.0.1:54321';
  await assert.rejects(f.run('preflight', { folder: 'staging' }), /WRONG_TARGET/);
  location.supabaseOrigin = correctOrigin;
  const lock = acquireScopeLock(path.join(f.root, 'runtime/state/fan_card_asset_agent/locks', batchId + '.lock'), 'fixture-owner');
  await assert.rejects(f.run('upload', { folder: 'staging' }), /CONCURRENT_RUN_IN_PROGRESS/);
  lock.release();
  const dryRun = await f.run('preflight', { folder: 'staging' });
  assert.equal(dryRun.status, 'dry-run');
  assert.equal((dryRun as any).counts.eligible, 1);
  assert.equal(f.calls().creates, 0);
  f.behavior.grantWrongPath = true;
  assert.equal((await f.run('upload', { folder: 'staging' })).status, 'partial');
  assert.equal(f.calls().puts, 0);
  f.behavior.grantWrongPath = false;
  assert.equal((await f.run('upload', { folder: 'staging' })).status, 'completed');
  assert.equal((await f.run('upload', { folder: 'staging' })).status, 'completed');
  assert.equal(f.calls().puts, 1);
  assert.equal((await f.run('status') as any).remote.pending, 1);
  assert.equal((await f.run('finalize')).status, 'partial');
  assert.equal(f.calls().cleanupCalls, 0);
  f.behavior.reviewed = true;
  fs.writeFileSync(f.sourceFile, 'different bytes');
  assert.equal((await f.run('finalize') as any).errorCode, 'FAN_CARD_BYTES_CHANGED');
  fs.writeFileSync(f.sourceFile, bytes);
  const sealed = await f.run('finalize');
  assert.equal(sealed.status, 'failed');
  assert.equal(sealed.stage, 'seal');
  const pendingImport = JSON.parse(fs.readFileSync(f.savedFixture, 'utf8'));
  save(f.savedFixture, { ...pendingImport, stale: true });
  const stale = await f.run('finalize');
  assert.equal(stale.status, 'failed');
  assert.equal(stale.stage, 'import');
  assert.equal(f.calls().cleanupCalls, 0);
  save(f.savedFixture, pendingImport);
  for (const stage of ['import', 'organize', 'publish']) {
    const result = await f.run('finalize');
    assert.equal(result.status, 'failed', JSON.stringify(result));
    assert.equal(result.stage, stage, JSON.stringify(result));
    assert.equal(f.calls().cleanupCalls, 0);
  }
  const wait = await f.run('finalize');
  assert.equal(wait.status, 'partial', JSON.stringify(wait));
  assert.equal((wait as any).remote.state, 'published');
  assert.equal((wait as any).retryAt, '2030-01-01T00:00:00Z');
  f.behavior.drained = true;
  const before = JSON.parse(fs.readFileSync(f.savedFixture, 'utf8')).counters;
  fs.writeFileSync(f.published, 'destination conflict');
  assert.equal((await f.run('finalize') as any).errorCode, 'FAN_CARD_BYTES_CHANGED');
  assert.equal(f.calls().cleanupCalls, 1);
  fs.writeFileSync(f.published, bytes);
  assert.equal((await f.run('finalize')).status, 'failed');
  assert.equal((await f.run('finalize')).status, 'completed');
  assert.deepEqual(JSON.parse(fs.readFileSync(f.savedFixture, 'utf8')).counters, before);
  assert.deepEqual(fs.readFileSync(f.published), bytes);
  assert.equal(fs.readFileSync(f.preserved, 'utf8'), 'unrelated existing bytes');
  for (const file of fs.readdirSync(path.join(f.root, 'runtime'), { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    const data = fs.readFileSync(path.join(file.parentPath, file.name), 'utf8');
    assert(f.credentials.every(secret => !data.includes(secret)));
  }
});

test('a zero-Keep batch produces no public cutout and still cleans up', async t => {
  const f = await fixture(t, true);
  assert.equal((await f.run('upload', { folder: 'staging' })).status, 'completed');
  f.behavior.reviewed = true;
  const final = await f.run('finalize');
  assert.equal(final.status, 'completed', JSON.stringify(final));
  assert.equal((final as any).remote.keep, 0);
  assert(!fs.existsSync(f.published));
  assert.equal(fs.readFileSync(f.preserved, 'utf8'), 'unrelated existing bytes');
});
