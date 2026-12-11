import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentConfig } from '../backend/config.ts';
import { runFanCard } from '../backend/fan-card-asset-agent.ts';
import type { FanCardOptions } from '../backend/fan-card-asset-agent.ts';
import { hash } from '../backend/fan-card-contract.ts';

const smoke = process.env.FAN_CARD_DISPOSABLE_ROOT;
const pythonFixture = fileURLToPath(new URL('./fixtures/fan-card-real-yci.py', import.meta.url));
const required = (key: string) => {
  const value = process.env[key];
  assert(value, 'Missing disposable fixture setting ' + key);
  return value;
};

test('disposable YCI + MH smoke with real Storage, moderator RPC, import, move, publish and cleanup', {
  skip: !smoke && 'Requires a separately provisioned disposable YCI and MH project',
  timeout: 240_000,
}, async () => {
  const disposable = fs.realpathSync(smoke!);
  const configFile = fs.readFileSync(path.join(disposable, 'supabase/config.toml'), 'utf8');
  const dedicated = process.env.FAN_CARD_DISPOSABLE_PLAYWRIGHT === '1';
  assert.match(configFile, dedicated ? /^project_id = "music-history-playwright"$/m : /^project_id = "ag-fan-card-smoke-[a-z0-9-]+"$/m);
  const api = new URL(required('SUPABASE_URL')), database = new URL(required('TEST_DATABASE_URL'));
  assert.equal(api.hostname, '127.0.0.1');
  assert.equal(database.hostname, '127.0.0.1');
  if (dedicated) assert.equal(api.port, '57421');
  else assert.match(api.port, /^58\d{3}$/);
  assert.equal(Number(database.port), Number(api.port) + 1);
  assert(configFile.includes('port = ' + api.port) && configFile.includes('port = ' + database.port));
  const mhSource = required('FAN_CARD_MH_SOURCE'), yciSource = required('FAN_CARD_YCI_SOURCE');
  const python = required('FAN_CARD_PYTHON');
  const pyArgs = /^py(?:\.exe)?$/i.test(path.basename(python)) ? ['-3'] : [];
  const modules = createRequire(path.join(mhSource, 'package.json'));
  const { createClient } = modules('@supabase/supabase-js');
  const { Client } = modules('pg');
  const authOptions = { persistSession: false, autoRefreshToken: false };
  const service = createClient(api.origin, required('SUPABASE_SERVICE_ROLE_KEY'), { auth: authOptions });
  const anon = required('SUPABASE_ANON_KEY');
  const db = new Client({ connectionString: database.href });
  await db.connect();
  assert.equal((await db.query("select to_regclass('private.cutout_review_batches') is not null as installed")).rows[0].installed, true);
  assert.equal((await db.query('select count(*)::int as count from private.cutout_review_batches')).rows[0].count, 0,
    'The disposable gateway must start with an empty cutout queue');
  const settings = (await db.query("select show_in_admin, show_in_mod from public.management_tabs where tab_key='review_cutout'")).rows[0];
  const users: string[] = [];
  const batches: string[] = [];
  let artistId: string | undefined;
  const testKey = randomUUID();
  const root = fs.mkdtempSync(path.join(disposable, 'run-'));
  const folder = 'staging/review-v2';
  const evidence: Record<string, unknown> = { fixture: testKey };
  async function account(role: string) {
    const email = randomUUID() + '@fan-card-smoke.invalid';
    const password = randomUUID() + 'aB1!';
    const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
    assert.equal(created.error, null, created.error?.code);
    const id = created.data.user.id as string;
    users.push(id);
    await db.query("select set_config('request.allow_role_change', 'on', false)");
    assert.equal((await db.query('update public.user_profiles set role=$1 where id=$2', [role, id])).rowCount, 1);
    const client = createClient(api.origin, anon, { auth: authOptions });
    const signed = await client.auth.signInWithPassword({ email, password });
    assert.equal(signed.error, null, signed.error?.code);
    return { id, client };
  }
  async function rpc(caller: Awaited<ReturnType<typeof account>>, action: string, body: object) {
    const { data, error } = await caller.client.rpc('review_cutout_user', { p_action: action, p_body: body });
    assert.equal(error, null, action + ': ' + error?.code);
    return data;
  }
  try {
    await db.query("update public.management_tabs set show_in_admin=true, show_in_mod=true where tab_key='review_cutout'");
    const artist = await db.query("insert into public.artists(name, slug) values ('Synthetic Fan Card Smoke', 'amee') on conflict do nothing returning id");
    artistId = artist.rows[0]?.id;
    const admin = await account('admin');
    const mods = [await account('mod'), await account('mod'), await account('mod')];
    for (const mode of ['mixed', 'reject'] as const) {
      const workspace = path.join(root, mode + '-workspace'), mhCheckout = path.join(root, mode + '-mh');
      const destination = path.join(mhCheckout, 'public/fan-card-assets/amee');
      fs.mkdirSync(destination, { recursive: true });
      const preserved = path.join(destination, 'cutout1.webp');
      const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/fan-card-review-v1.json', import.meta.url), 'utf8'));
      fs.writeFileSync(preserved, Buffer.from(golden.webp_base64, 'base64'));
      const before = hash(fs.readFileSync(preserved));
      execFileSync(python, [...pyArgs, pythonFixture, workspace, mode], { cwd: yciSource, windowsHide: true,
        env: Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LOCALAPPDATA']
          .filter(key => process.env[key]).map(key => [key, process.env[key]])) });
      const config: AgentConfig = { schemaVersion: 1, sync: { checkout: yciSource, executable: python, args: pyArgs, entryPoint: 'weekly_sync.py' },
        importer: { checkout: mhSource, executable: process.execPath, args: [],
          prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
        storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
        scheduling: { enabled: false }, server: { port: 4781 }, fanCard: { 'local-test': { workspace, mhCheckout,
          supabaseOrigin: api.origin, reviewOrigin: 'http://127.0.0.1:5176' } } };
      const batchId = randomUUID();
      batches.push(batchId);
      const execute = async (operation: FanCardOptions['operation'], options: Partial<FanCardOptions> = {}) => {
        const result = await runFanCard(config, { operation, target: 'local-test', root, batchId, ...options });
        assert('batchId' in result);
        return result;
      };
      const expected = mode === 'mixed' ? 3 : 1;
      const plan = await execute('preflight', { folder });
      assert.equal(plan.status, 'dry-run', JSON.stringify(plan));
      assert(plan.counts);
      assert.equal(plan.counts.eligible, expected);
      if (mode === 'mixed') {
        assert.equal(plan.counts.skippedReasons.unregistered_needs_intake, 1);
        assert.equal(Object.values(plan.counts.skippedReasons).reduce((sum, count) => sum + count, 0), 2);
      }
      assert.equal((await execute('upload', { folder })).status, 'completed');
      assert.equal((await execute('upload', { folder })).status, 'completed');
      const status = await execute('status');
      assert.equal(status.remote?.verified, expected);
      assert.equal(status.remote?.pending, expected);
      if (mode === 'mixed') {
        const duplicate = await execute('upload', { folder, batchId: randomUUID() });
        assert.equal(duplicate.status, 'failed');
        assert.equal(duplicate.errorCode, 'FAN_CARD_DUPLICATE_ACTIVE_ITEM');
      }
      assert.equal((await execute('finalize')).errorCode, 'FAN_CARD_REVIEW_INCOMPLETE');
      const ids = mods.map(mod => mod.id);
      const batch = { batch_id: batchId };
      assert.equal((await rpc(admin, 'distribute', { ...batch, moderator_ids: ids })).assigned, expected);
      const { items } = await rpc(admin, 'items', batch);
      assert.equal(new Set(items.map((item: any) => item.assigned_to)).size, expected);
      const projection = await admin.client.rpc('review_cutout_inspection_user', { p_batch_id: batchId, p_sort: 'worst_face_sharpness' });
      assert.equal(projection.error, null, projection.error?.code);
      assert.equal(projection.data.coverage.artists[0].keep, mode === 'mixed' ? 1 : 0);
      assert.deepEqual(projection.data.items.map((item: any) => item.metrics?.face_native_lap_var ?? null),
        mode === 'mixed' ? [4, 9, null] : [9]);
      assert(projection.data.items.filter((item: any) => item.metrics).every((item: any) => item.metrics.primary_face_w === 4));
      const first = items[0];
      const original = mods.find(mod => mod.id === first.assigned_to)!;
      const reassigned = mods.find(mod => mod.id !== first.assigned_to)!;
      assert.equal((await rpc(admin, 'assign', { ...batch, moderator_id: reassigned.id,
        items: [{ asset_id: first.asset_id, item_revision: first.item_revision }] })).assigned, 1);
      const previousScope = await original.client.rpc('review_cutout_inspection_user', { p_batch_id: batchId });
      assert(previousScope.error?.code === '42501' || previousScope.data.items.every((item: any) => item.asset_id !== first.asset_id));
      const currentScope = await reassigned.client.rpc('review_cutout_inspection_user', { p_batch_id: batchId });
      assert.equal(currentScope.error, null);
      assert(currentScope.data.items.some((item: any) => item.asset_id === first.asset_id));
      const decide = (mod: typeof admin, asset_id: string, item_revision: number, decision: string,
        reason_codes: string[] = [], note: string | null = null, undo_target_event_id: string | null = null) =>
        rpc(mod, 'decide', { ...batch, asset_id, item_revision, decision, reason_codes, note, undo_target_event_id, request_id: randomUUID() });
      const skip = await decide(reassigned, first.asset_id, first.item_revision + 1, 'skip');
      assert.equal((await execute('finalize')).errorCode, 'FAN_CARD_REVIEW_INCOMPLETE');
      await decide(reassigned, first.asset_id, first.item_revision + 2, 'undo', [], null, skip.review_event_id);
      await decide(reassigned, first.asset_id, first.item_revision + 3, mode === 'mixed' ? 'keep' : 'reject',
        mode === 'mixed' ? [] : ['other'], mode === 'mixed' ? null : 'Ảnh thử nghiệm');
      for (const item of items.slice(1)) {
        await decide(mods.find(mod => mod.id === item.assigned_to)!, item.asset_id, item.item_revision,
          'reject', ['other'], 'Ảnh thử nghiệm');
      }
      const waiting = await execute('finalize');
      assert.equal(waiting.status, 'partial', JSON.stringify(waiting));
      assert.equal(waiting.remote?.state, 'published', JSON.stringify(waiting));
      assert.equal(waiting.remote?.removed, 0);
      const artifactRoot = path.join(root, 'runtime/state/fan_card_asset_agent/batches', batchId);
      const publishedBytes = fs.readFileSync(path.join(artifactRoot, 'publish-evidence.json'));
      const review = fs.readFileSync(path.join(artifactRoot, 'journal.json'), 'utf8');
      assert.match(review, /Ảnh thử nghiệm/);
      const reviewJournal = JSON.parse(review);
      assert.deepEqual(reviewJournal.items[0].events.map((event: any) => event.decision), ['skip', 'undo', mode === 'mixed' ? 'keep' : 'reject']);
      assert(reviewJournal.items[0].events.every((event: any) => event.reviewer_id === reassigned.id));
      const objects = await db.query('select object_key from private.cutout_review_items where batch_id=$1', [batchId]);
      assert.equal(objects.rowCount, expected);
      // Advance only this synthetic batch's grant deadline. Production waits for expiry.
      assert.equal((await db.query('update private.cutout_review_batches set last_upload_grant_until=now() where batch_id=$1', [batchId])).rowCount, 1);
      if (mode === 'mixed') {
        const firstKey = objects.rows[0].object_key as string;
        assert.equal((await service.storage.from('fan-card-cutout-review').remove([firstKey])).error, null);
        assert((await service.storage.from('fan-card-cutout-review').info(firstKey)).error);
        const [asset_id, digestFile] = firstKey.split('/').slice(1);
        // Model one verified deletion persisted by the actual MH RPC before a stopped cleanup page.
        const marked = await service.rpc('review_cutout_worker', { p_worker_id: required('FAN_CARD_E2E_WORKER_ID'),
          p_action: 'cleanup_mark', p_body: { ...batch, manifest_sha256: plan.manifestSha256,
            asset_id, content_sha256: digestFile!.slice(0, -5),
            journal_sha256: waiting.remote?.journal_sha256 } });
        assert.equal(marked.error, null, marked.error?.code);
        assert.equal((await execute('status')).remote?.removed, 1);
      }
      const finished = await execute('finalize');
      assert.equal(finished.status, 'completed', JSON.stringify(finished));
      assert.equal(finished.remote?.state, 'cleaned');
      assert.equal(finished.remote?.removed, expected);
      assert.deepEqual(fs.readFileSync(path.join(artifactRoot, 'publish-evidence.json')), publishedBytes);
      assert.equal(hash(fs.readFileSync(preserved)), before);
      const names = fs.readdirSync(destination);
      assert.deepEqual(names, mode === 'mixed' ? ['cutout1.webp', 'cutout2.webp'] : ['cutout1.webp']);
      if (mode === 'mixed') {
        const keep = reviewJournal.items.find((item: any) => item.final_decision === 'keep');
        assert.equal(hash(fs.readFileSync(path.join(destination, 'cutout2.webp'))), keep.content_sha256);
      }
      assert.equal((await db.query('select 1 from private.cutout_review_items where batch_id=$1', [batchId])).rowCount, 0);
      for (const { object_key } of objects.rows) assert((await service.storage.from('fan-card-cutout-review').info(object_key)).error);
      const receipt = (await db.query('select inspection_document, inspection_sha256 from private.cutout_review_batches where batch_id=$1',
        [batchId])).rows[0];
      assert.equal(receipt.inspection_document, null);
      assert.match(receipt.inspection_sha256, /^[0-9a-f]{64}$/);
      evidence[mode] = { batchId, plan, status, projection: projection.data, cleaned: finished.remote, publicFiles: names };
    }
    fs.writeFileSync(path.join(root, 'smoke-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
    console.log('Synthetic evidence: ' + path.join(root, 'smoke-evidence.json'));
  } finally {
    try {
      await db.query("update public.management_tabs set show_in_admin=$1, show_in_mod=$2 where tab_key='review_cutout'",
        [settings.show_in_admin, settings.show_in_mod]);
      const objects = await db.query('select object_key from private.cutout_review_items where batch_id=any($1::uuid[])', [batches]);
      if (objects.rows.length) assert.equal((await service.storage.from('fan-card-cutout-review')
        .remove(objects.rows.map(({ object_key }: { object_key: string }) => object_key))).error, null);
      await db.query('delete from private.cutout_review_batches where batch_id=any($1::uuid[])', [batches]);
      for (const id of users) assert.equal((await service.auth.admin.deleteUser(id)).error, null);
      if (artistId) {
        await db.query('delete from public.artist_fandoms where artist_id=$1', [artistId]);
        await db.query('delete from public.badge_definitions where target_artist_id=$1', [artistId]);
        await db.query('delete from public.artists where id=$1', [artistId]);
      }
    } finally {
      await db.end();
    }
  }
});
