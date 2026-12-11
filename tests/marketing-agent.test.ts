import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { runMarketing, marketingStatus, stopMarketing } from '../backend/marketing-agent.ts';
import { AgentError } from '../backend/config.ts';
import { digest, MARKETING_CONTRACT, MAX_V1_OUTPUT_BYTES, objectKey, validateMarketingJob } from '../backend/marketing-contract.ts';
import { DatabaseMarketingControl, resolveMarketingStorageConfig, SupabaseMarketingStorage } from '../backend/marketing-control.ts';
import type { MarketingStorage, PgClientLike, StorageErrorLogEntry } from '../backend/marketing-control.ts';
import { LocalMarketingRenderer, marketingProcess, rendererFailure, resultFile, validateMediaProbe } from '../backend/marketing-process.ts';
import { marketingFixture, sampleJob } from './fixtures/marketing-fixture.ts';

function fixture(t: test.TestContext, both = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-agent-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return marketingFixture(root, both ? undefined : [sampleJob('guess_song')]);
}
const journalPath = (root: string) => path.join(root, 'runtime/state/marketing_agent/journal.json');

test('both formats render sequentially; duplicate polls cannot duplicate publication; status has no secrets', async t => {
  const f = fixture(t, true);
  assert.equal((await runMarketing(f)).state, 'succeeded');
  assert.equal((await runMarketing(f)).state, 'succeeded');
  assert.equal((await runMarketing(f)).state, 'idle');
  assert.equal(f.renderer.calls, 2); assert.equal(f.renderer.peak, 1);
  assert.deepEqual(f.control.jobs.map(j => j.state), ['succeeded', 'succeeded']);
  assert.equal(f.control.objects.size, 2);
  const status = marketingStatus(f.config, f.root);
  assert.equal(status.status.lastSuccess !== null, true);
  assert.equal(status.liveness, 'unverified');
  const logs = fs.readFileSync(path.join(f.root, 'runtime/logs/marketing_agent/events.jsonl'), 'utf8');
  assert.doesNotMatch(logs, /lease_token|Synthetic Tone|correct_option_index/);
});
test('atomic claim fixture handles concurrent claims and idempotent request identifiers', async t => {
  const f = fixture(t);
  const [a, b] = await Promise.all([f.control.claim('a'), f.control.claim('b')]);
  assert.ok(a); assert.equal(b, null);
  assert.deepEqual(await f.control.claim('a'), a);
  assert.equal(f.control.jobs[0].attempt, 1);
});
test('exclusive worker slot rejects a second process while an attempt is rendering', async t => {
  const f = fixture(t); let release!: () => void; let started!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  f.renderer.beforeRender = async () => { started(); await gate; };
  const first = runMarketing(f); await ready;
  await assert.rejects(runMarketing(f), { code: 'MARKETING_WORKER_LOCKED' });
  release(); assert.equal((await first).state, 'succeeded');
  assert.equal(f.control.jobs[0].attempt, 1);
});
test('offline worker leaves queued jobs untouched and reports unknown queue counts', async t => {
  const f = fixture(t); f.control.online = false;
  const result = await runMarketing(f);
  assert.equal(result.state, 'held'); assert.equal(result.connected, false); assert.equal(result.queueHealth, null);
  assert.equal(f.control.jobs[0].state, 'queued'); assert.equal(f.control.requests.size, 0);
});
test('render infrastructure retries use bounded attempts and server backoff', async t => {
  const f = fixture(t); f.renderer.fail = 'RENDER_TIMEOUT';
  assert.equal((await runMarketing(f)).state, 'failed');
  assert.equal((await runMarketing(f)).state, 'idle');
  f.control.now += 15_000;
  await runMarketing(f); f.control.now += 30_000; await runMarketing(f);
  assert.deepEqual(f.control.failures.map(f => f.retry), [15, 30, null]);
  assert.equal(f.control.jobs[0].state, 'failed'); assert.equal(f.renderer.calls, 3);
});
test('permanent missing asset failures never upload or retry', async t => {
  const f = fixture(t); f.renderer.fail = 'ASSET_NOT_FOUND';
  const result = await runMarketing(f);
  assert.equal(result.code, 'ASSET_NOT_FOUND'); assert.equal(f.control.failures[0].retry, null);
  assert.equal(f.control.jobs[0].state, 'failed'); assert.equal(f.control.objects.size, 0);
});
test('invalid frozen snapshot is fenced as a terminal failure before renderer invocation', async t => {
  const f = fixture(t); f.control.jobs[0].input.promotion_cleared = false as unknown as true;
  assert.equal((await runMarketing(f)).code, 'RIGHTS_NOT_CLEARED');
  assert.equal(f.renderer.calls, 0); assert.equal(f.control.jobs[0].state, 'failed');
});
test('heartbeat failure aborts render and holds journal without publishing', async t => {
  const f = fixture(t); let beats = 0;
  const realBeat = f.control.heartbeat.bind(f.control);
  f.control.heartbeat = async (...args) => { if (++beats > 1) throw new AgentError('LEASE_LOST'); return realBeat(...args); };
  f.renderer.beforeRender = signal => new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  const result = await runMarketing({ ...f, heartbeatMs: 5 });
  assert.equal(result.state, 'held'); assert.equal(result.code, 'LEASE_LOST');
  assert.equal(f.control.objects.size, 0); assert.equal(fs.existsSync(journalPath(f.root)), true);
});
test('expired claims and stale attempts cannot upload or finalize a new claim', async t => {
  const f = fixture(t); const old = (await f.control.claim('old'))!;
  f.control.now += 61_000; const current = (await f.control.claim('new'))!;
  assert.equal(current.attempt, 2);
  await assert.rejects(f.control.upload(old, objectKey(old), '', {} as any), { code: 'LEASE_LOST' });
  await assert.rejects(f.control.finalize(old, objectKey(old), {} as any), { code: 'LEASE_LOST' });
});
test('interrupted upload resumes verified local artifact without rerendering after restart', async t => {
  const f = fixture(t); f.control.uploadInterrupt = 1;
  assert.equal((await runMarketing(f)).state, 'held');
  assert.equal(f.control.jobs[0].state, 'running');
  assert.equal((await runMarketing(f)).state, 'succeeded');
  assert.equal(f.renderer.calls, 1); assert.equal(f.control.objects.size, 1);
  const progresses = f.control.heartbeats.map(p => p.progress);
  assert.deepEqual([...progresses].sort((a, b) => a - b), progresses);
});
test('lost finalization acknowledgement reconciles remote success before any rerender', async t => {
  const f = fixture(t); f.control.finalizeInterrupt = 1;
  assert.equal((await runMarketing(f)).state, 'held');
  assert.equal(f.control.jobs[0].state, 'succeeded');
  assert.equal((await runMarketing(f)).state, 'succeeded');
  assert.equal(f.renderer.calls, 1); assert.equal(fs.existsSync(journalPath(f.root)), false);
});
test('lost claim acknowledgement resumes original remote claim using persisted request id', async t => {
  const f = fixture(t); const claim = f.control.claim.bind(f.control); let lost = true;
  f.control.claim = async id => { const value = await claim(id); if (lost) { lost = false; throw new AgentError('CONNECTIVITY'); } return value; };
  assert.equal((await runMarketing(f)).state, 'held');
  assert.equal((await runMarketing(f)).state, 'succeeded');
  assert.equal(f.control.jobs[0].attempt, 1); assert.equal(f.renderer.calls, 1);
});
test('expired interrupted upload is cleaned without deleting a winning newer object', async t => {
  const f = fixture(t); f.control.uploadInterrupt = 1; await runMarketing(f);
  const oldKey = [...f.control.objects.keys()][0]; f.control.now += 61_000;
  const current = (await f.control.claim('new'))!;
  f.control.objects.set(objectKey(current), {} as any);
  assert.equal((await runMarketing(f)).state, 'reconciled');
  assert.equal(f.control.objects.has(oldKey), false); assert.equal(f.control.objects.has(objectKey(current)), true);
  assert.equal(f.renderer.calls, 1);
});
test('stop request prevents further claims and process isolation failures retain the lock', async t => {
  const f = fixture(t); stopMarketing(f.config, f.root);
  assert.equal((await runMarketing(f)).state, 'stopped'); assert.equal(f.control.requests.size, 0);
  fs.rmSync(path.join(f.root, 'runtime/state/marketing_agent/stop.request'));
  f.renderer.fail = 'PROCESS_ISOLATION_REQUIRED';
  assert.equal((await runMarketing(f)).state, 'held');
  await assert.rejects(runMarketing(f), { code: 'MARKETING_WORKER_LOCKED' });
});
test('strict snapshots reject paths, extra fields, duplicate answers, mutable references and bad output', () => {
  for (const mutate of [
    (j: any) => { j.command = 'something'; }, (j: any) => { j.output.frames = 661; },
    (j: any) => { j.assets.portrait = { id: '../escape', version: 'v1', sha256: '0'.repeat(64) }; },
    (j: any) => { j.challenges[0].audio.url = 'https://untrusted.invalid/asset'; },
    (j: any) => { j.challenges = j.challenges.slice(1); },
  ]) { const j = sampleJob('guess_song'); mutate(j); assert.throws(() => validateMarketingJob(j)); }
  const q = sampleJob('artist_quiz'); (q.challenges[0] as any).options[1] = 'One';
  assert.throws(() => validateMarketingJob(q));
});
test('output traversal and mismatched media size/checksum are rejected', async t => {
  const f = fixture(t); const workspace = path.join(f.root, 'workspace');
  const r = await f.renderer.render(sampleJob('guess_song'), workspace, new AbortController().signal, () => {});
  assert.throws(() => resultFile(workspace, { ...r, output_path: '../escape.mp4' }));
  assert.throws(() => resultFile(workspace, { ...r, file_size: 42 }));
  await assert.rejects(f.renderer.verify(sampleJob('guess_song'), workspace, { ...r, sha256: '0'.repeat(64) }, new AbortController().signal), { code: 'MEDIA_INVALID' });
  fs.truncateSync(path.join(workspace, 'output.mp4'), MAX_V1_OUTPUT_BYTES + 1);
  assert.throws(() => resultFile(workspace, { ...r, file_size: MAX_V1_OUTPUT_BYTES + 1 }), { code: 'MEDIA_INVALID' });
});
test('safe subprocess timeout kills and waits for the local process tree', async t => {
  const f = fixture(t); const script = path.join(f.root, 'sleep fixture.js');
  fs.writeFileSync(script, 'setInterval(() => {}, 1000)');
  await assert.rejects(marketingProcess({ executable: process.execPath, args: [script], cwd: f.root,
    timeoutMs: 50, signal: new AbortController().signal }), { code: 'RENDER_TIMEOUT' });
});
test('DatabaseMarketingControl enforces restricted service_role RPC calls and maps authorization/lease errors', async t => {
  const f = fixture(t);
  const queries: string[] = [];
  const makeClient = (error?: { code: string; message: string }): PgClientLike => ({
    async connect() {},
    async query(sql: string) {
      queries.push(sql);
      if (sql.includes('marketing_worker_') && error) throw error;
      if (sql.includes('marketing_worker_health')) return { rows: [{ result: { queued: 1, running: 0, observed_at: new Date().toISOString() } }] };
      return { rows: [] };
    },
    async end() {},
  });
  const okControl = new DatabaseMarketingControl({ config: f.config, workerId: 'fixture-worker', databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', createClient: async () => makeClient() });
  const health = await okControl.health();
  assert.equal(health.queued, 1);
  assert.ok(queries.includes('SET LOCAL ROLE service_role'));
  assert.ok(queries.some(q => q.includes("set_config('request.jwt.claim.role', 'service_role', true)")));

  const unauthControl = new DatabaseMarketingControl({ config: f.config, workerId: 'fixture-worker', databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', createClient: async () => makeClient({ code: '42501', message: 'Not authorized' }) });
  await assert.rejects(unauthControl.health(), { code: 'WORKER_UNAUTHORIZED' });

  const leaseLostControl = new DatabaseMarketingControl({ config: f.config, workerId: 'fixture-worker', databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', createClient: async () => makeClient({ code: 'P0409', message: 'LEASE_LOST' }) });
  await assert.rejects(leaseLostControl.health(), { code: 'LEASE_LOST' });
  assert.throws(() => new DatabaseMarketingControl({ config: f.config, workerId: 'bad worker!', databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres' }), { code: 'INVALID_WORKER_ID' });
});

test('DatabaseMarketingControl runs fenced RPC lifecycle and uploads/verifies private storage', async t => {
  const f = fixture(t);
  const calls: string[] = [];
  const stored = new Map<string, { size: number; sha256: string }>();
  const storage: MarketingStorage = {
    async statAndHash(key) { return stored.get(key) ?? null; },
    async upload(key, file) {
      const bytes = fs.readFileSync(file);
      stored.set(key, { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
      calls.push('storage-upload');
    },
    async remove(key) { stored.delete(key); calls.push('storage-remove'); },
  };
  const createClient = async (): Promise<PgClientLike> => ({
    async connect() {},
    async query(sql: string, params: unknown[] = []) {
      const c = f.control.jobs[0].claim!;
      if (sql.includes('marketing_worker_health')) { calls.push('health'); return { rows: [{ result: await f.control.health() }] }; }
      if (sql.includes('marketing_worker_claim')) { calls.push('claim'); return { rows: [{ result: { claim: await f.control.claim(String(params[1])) } }] }; }
      if (sql.includes('marketing_worker_heartbeat')) {
        calls.push('heartbeat');
        return { rows: [{ result: { lease_expires_at: await f.control.heartbeat(c, { stage: String(params[4]), progress: Number(params[5]) }) } }] };
      }
      if (sql.includes('marketing_worker_authorize_upload')) {
        calls.push('authorize-upload');
        await f.control.upload(c, String(params[4]), '', JSON.parse(String(params[5])));
        return { rows: [{ result: { object_key: String(params[4]) } }] };
      }
      if (sql.includes('marketing_worker_finalize')) {
        calls.push('finalize');
        await f.control.finalize(c, String(params[4]), JSON.parse(String(params[5])));
        return { rows: [{ result: { status: 'succeeded', object_key: String(params[4]) } }] };
      }
      return { rows: [] };
    },
    async end() {},
  });
  const control = new DatabaseMarketingControl({ config: f.config, workerId: 'fixture', databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', createClient, storage });
  assert.equal((await runMarketing({ ...f, control })).state, 'succeeded');
  assert.equal(stored.size, 1);
  assert.deepEqual(calls, ['health', 'claim', 'heartbeat', 'authorize-upload', 'storage-upload', 'finalize']);
});

test('ffprobe validation enforces both formats, audio, container, frame count and timing', () => {
  const video = { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1080, height: 1920,
    avg_frame_rate: '30/1', r_frame_rate: '30/1', nb_frames: '660', duration: '22' };
  const probe = { streams: [video], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '22' } };
  validateMediaProbe(probe, 'artist_quiz');
  assert.throws(() => validateMediaProbe(probe, 'guess_song'), { code: 'MEDIA_INVALID' });
  validateMediaProbe({ ...probe, streams: [video, { codec_type: 'audio', codec_name: 'aac' }] }, 'guess_song');
  for (const change of [{ nb_frames: '659' }, { avg_frame_rate: '0/0' }, { r_frame_rate: '60/1' }, { duration: '22.1' }, { width: 720 }, { codec_name: 'vp9' }, { pix_fmt: 'yuvj420p' }])
    assert.throws(() => validateMediaProbe({ ...probe, streams: [{ ...video, ...change }] }, 'artist_quiz'), { code: 'MEDIA_INVALID' });
  assert.throws(() => validateMediaProbe({ ...probe, format: { format_name: 'webm', duration: '22' } }, 'artist_quiz'));
});

test('renderer adapter uses actual CLI arguments, parses progress/results, and reuses a completed workspace', async t => {
  const f = fixture(t); const job = sampleJob('guess_song');
  const workspace = path.join(f.root, job.job_id, '20000000-0000-4000-8000-000000000001');
  fs.mkdirSync(path.dirname(workspace));
  const script = path.join(f.root, 'adapter fixture.cjs');
  fs.writeFileSync(script, `
    const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
    const args = process.argv.slice(2); const get = name => args[args.indexOf(name)+1];
    const job = JSON.parse(fs.readFileSync(get('--input'))); const dir = get('--workspace');
    if (get('--attempt-id') !== path.basename(dir) || !get('--asset-manifest')) process.exit(2);
    if (process.env.MARKETING_WORKER_TOKEN) process.exit(3);
    fs.mkdirSync(dir); const data = Buffer.from('fake-renderer-output'); fs.writeFileSync(path.join(dir,'output.mp4'), data);
    const common = {schema_version:1, renderer_version:job.template_version, job_id:job.job_id, attempt_id:get('--attempt-id')};
    console.log(JSON.stringify({...common,event:'progress',stage:'rendering',progress:50}));
    const result = {...common,event:'result',status:'succeeded',output:{path:'output.mp4',width:1080,height:1920,fps:30,frames:660,video_codec:'h264',pixel_format:'yuv420p',audio_codec:'aac',duration_seconds:22,size_bytes:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex')}};
    fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(result)); console.log(JSON.stringify(result));
  `);
  const renderer = new LocalMarketingRenderer({ checkout: f.root, executable: process.execPath, args: [script],
    assetManifest: path.join(f.root, 'manifest.json'), ffprobe: process.execPath, timeoutMs: 5000 });
  const progress: number[] = [];
  const first = await renderer.render(job, workspace, new AbortController().signal, p => progress.push(p.progress));
  assert.equal(first.output_path, 'output.mp4'); assert.deepEqual(progress, [42]);
  fs.rmSync(script);
  assert.deepEqual(await renderer.render(job, workspace, new AbortController().signal, () => {}), first);
  assert.equal(rendererFailure('UNKNOWN_CONTENT'), 'ASSET_NOT_FOUND');
  assert.equal(rendererFailure('ASSET_CHECKSUM_MISMATCH'), 'ASSET_MISMATCH');
});

test('changing configuration cannot reconcile a journal against a different control-plane scope', async t => {
  const f = fixture(t); f.control.uploadInterrupt = 1; await runMarketing(f);
  const file = journalPath(f.root); const journal = JSON.parse(fs.readFileSync(file, 'utf8'));
  journal.scope = 'different-scope'; fs.writeFileSync(file, JSON.stringify(journal));
  assert.equal((await runMarketing(f)).code, 'MARKETING_RECOVERY_SCOPE_CHANGED');
  assert.equal(f.renderer.calls, 1); assert.equal(f.control.jobs[0].state, 'running');
});

test('attempt object key matches canonical raw-token SHA-256, independently of JSON hashing', () => {
  const claim = { job_id: sampleJob('guess_song').job_id, attempt: 2, lease_token: 'canonical-lease-token' } as any;
  const hash = createHash('sha256').update(claim.lease_token, 'utf8').digest('hex').slice(0, 24);
  assert.equal(objectKey(claim), `${claim.job_id}/2-${hash}/video.mp4`);
  assert.notEqual(hash, digest(claim.lease_token).slice(0, 24));
});

test('storage upload ambiguity is held, inspected and reconciled as already uploaded before finalize', async t => {
  const f = fixture(t); let uploads = 0; let authorizations = 0; let inspections = 0;
  const stored = new Map<string, { size: number; sha256: string }>();
  const storage: MarketingStorage = {
    async statAndHash(key) { return stored.get(key) ?? null; },
    async upload(key, file) {
      uploads++;
      const bytes = fs.readFileSync(file);
      stored.set(key, { size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
      if (uploads === 1) throw new AgentError('CONNECTIVITY');
    },
    async remove(key) { stored.delete(key); },
  };
  const createClient = async (): Promise<PgClientLike> => ({
    async connect() {},
    async query(sql: string, params: unknown[] = []) {
      const c = f.control.jobs[0].claim!;
      if (sql.includes('marketing_worker_health')) return { rows: [{ result: await f.control.health() }] };
      if (sql.includes('marketing_worker_claim')) return { rows: [{ result: { claim: await f.control.claim(String(params[1])) } }] };
      if (sql.includes('marketing_worker_inspect')) { inspections++; return { rows: [{ result: await f.control.inspect(String(params[1])) }] }; }
      if (sql.includes('marketing_worker_heartbeat')) return { rows: [{ result: { lease_expires_at: await f.control.heartbeat(c, { stage: String(params[4]), progress: Number(params[5]) }) } }] };
      if (sql.includes('marketing_worker_authorize_upload')) {
        authorizations++;
        await f.control.upload(c, String(params[4]), '', JSON.parse(String(params[5])));
        return { rows: [{ result: { object_key: String(params[4]) } }] };
      }
      if (sql.includes('marketing_worker_finalize')) {
        await f.control.finalize(c, String(params[4]), JSON.parse(String(params[5])));
        return { rows: [{ result: { status: 'succeeded', object_key: String(params[4]) } }] };
      }
      return { rows: [] };
    },
    async end() {},
  });
  const control = new DatabaseMarketingControl({ config: f.config, workerId: 'fixture', databaseUrl: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres', createClient, storage });
  assert.equal((await runMarketing({ ...f, control })).state, 'held');
  assert.equal((await runMarketing({ ...f, control })).state, 'succeeded');
  assert.equal(inspections, 1); assert.equal(authorizations, 2); assert.equal(uploads, 1); assert.equal(f.renderer.calls, 1);
});

test('renderer rejects duplicate results and a result that differs from persisted evidence', async t => {
  const f = fixture(t); const job = sampleJob('artist_quiz');
  const script = path.join(f.root, 'invalid-result.cjs');
  const renderer = new LocalMarketingRenderer({ checkout: f.root, executable: process.execPath, args: [script],
    assetManifest: path.join(f.root, 'manifest.json'), ffprobe: 'ffprobe', timeoutMs: 5000 });
  for (const duplicate of [true, false]) {
    const workspace = path.join(f.root, job.job_id, duplicate ? '20000000-0000-4000-8000-000000000001' : '20000000-0000-4000-8000-000000000002');
    fs.mkdirSync(path.dirname(workspace), { recursive: true });
    fs.writeFileSync(script, `
      const fs = require('node:fs'); const path = require('node:path');
      const args = process.argv.slice(2); const dir = args[args.indexOf('--workspace')+1]; fs.mkdirSync(dir);
      const r = {event:'result',schema_version:1,renderer_version:'fanryval-marketing-v1.0.0',job_id:'${job.job_id}',attempt_id:path.basename(dir),status:'succeeded',output:{path:'output.mp4',size_bytes:12}};
      fs.writeFileSync(path.join(dir,'result.json'), JSON.stringify(${duplicate} ? r : {...r,output:{...r.output,size_bytes:99}}));
      console.log(JSON.stringify(r)); if (${duplicate}) console.log(JSON.stringify(r));
    `);
    await assert.rejects(renderer.render(job, workspace, new AbortController().signal, () => {}), { code: 'INVALID_RESULT' });
  }
});

test('resolveMarketingStorageConfig requires sb_secret_ key and rejects legacy JWTs', t => {
  const f = fixture(t);
  fs.mkdirSync(f.config.importer.checkout, { recursive: true });
  const envFile = path.join(f.config.importer.checkout, '.env.production.local');
  const prevUrl = process.env.SUPABASE_URL;
  const prevViteUrl = process.env.VITE_SUPABASE_URL;
  const prevSecret = process.env.SUPABASE_SECRET_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.VITE_SUPABASE_URL;
  delete process.env.SUPABASE_SECRET_KEY;
  t.after(() => {
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl; else delete process.env.SUPABASE_URL;
    if (prevViteUrl !== undefined) process.env.VITE_SUPABASE_URL = prevViteUrl; else delete process.env.VITE_SUPABASE_URL;
    if (prevSecret !== undefined) process.env.SUPABASE_SECRET_KEY = prevSecret; else delete process.env.SUPABASE_SECRET_KEY;
  });

  fs.writeFileSync(envFile, 'SUPABASE_URL=https://example.supabase.co\nSUPABASE_SERVICE_ROLE_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.a.b\n');
  assert.throws(() => resolveMarketingStorageConfig(f.config, 'production'), { code: 'STORAGE_CREDENTIAL_REQUIRED' });

  fs.writeFileSync(envFile, 'SUPABASE_URL=https://example.supabase.co\nSUPABASE_SECRET_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.a.b\n');
  assert.throws(() => resolveMarketingStorageConfig(f.config, 'production'), { code: 'STORAGE_CREDENTIAL_REQUIRED' });

  fs.writeFileSync(envFile, 'SUPABASE_URL=https://example.supabase.co\nSUPABASE_SECRET_KEY=sb_secret_test_key_123456\n');
  assert.deepEqual(resolveMarketingStorageConfig(f.config, 'production'), {
    supabaseUrl: 'https://example.supabase.co',
    secretKey: 'sb_secret_test_key_123456',
  });
});

test('SupabaseMarketingStorage sends apikey header without Bearer JWT, validates private bucket, and logs sanitized errors', async t => {
  const f = fixture(t);
  const requests: { method: string; url: string; apikey?: string; authorization?: string }[] = [];
  let mode: 'ok' | 'public-bucket' | 'missing-bucket' | 'unauthorized' | 'rate-limit' = 'ok';
  const server = http.createServer((req, res) => {
    requests.push({
      method: req.method ?? '',
      url: req.url ?? '',
      apikey: typeof req.headers.apikey === 'string' ? req.headers.apikey : undefined,
      authorization: typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
    });
    if (mode === 'unauthorized') {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized', message: 'Rejected sb_secret_test_key_123456' }));
      return;
    }
    if (mode === 'rate-limit') {
      res.writeHead(429, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'TooManyRequests', message: 'Slow down' }));
      return;
    }
    if (req.url === '/storage/v1/bucket/marketing-videos') {
      if (mode === 'missing-bucket') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Bucket not found' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'marketing-videos', name: 'marketing-videos', public: mode === 'public-bucket' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end('ok');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const { port } = server.address() as { port: number };

  const prevUrl = process.env.SUPABASE_URL;
  const prevSecret = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_URL = `http://127.0.0.1:${port}`;
  process.env.SUPABASE_SECRET_KEY = 'sb_secret_test_key_123456';
  t.after(() => {
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl; else delete process.env.SUPABASE_URL;
    if (prevSecret !== undefined) process.env.SUPABASE_SECRET_KEY = prevSecret; else delete process.env.SUPABASE_SECRET_KEY;
  });

  const logs: StorageErrorLogEntry[] = [];
  const storage = new SupabaseMarketingStorage(f.config, 'local', entry => logs.push(entry));
  await storage.verifyBucketAccess();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].apikey, 'sb_secret_test_key_123456');
  assert.equal(requests[0].authorization, undefined);

  mode = 'public-bucket';
  await assert.rejects(storage.verifyBucketAccess(), { code: 'STORAGE_BUCKET_UNAVAILABLE' });
  assert.equal(logs.at(-1)?.retryable, false);

  mode = 'missing-bucket';
  await assert.rejects(storage.verifyBucketAccess(), { code: 'STORAGE_BUCKET_UNAVAILABLE' });
  assert.equal(logs.at(-1)?.status, 404);
  assert.equal(logs.at(-1)?.retryable, false);

  mode = 'unauthorized';
  await assert.rejects(storage.verifyBucketAccess(), { code: 'WORKER_UNAUTHORIZED' });
  assert.equal(logs.at(-1)?.status, 401);
  assert.equal(logs.at(-1)?.retryable, false);
  assert.doesNotMatch(logs.at(-1)?.detail ?? '', /sb_secret_test_key_123456/);
  assert.match(logs.at(-1)?.detail ?? '', /\[redacted-key\]/);

  mode = 'rate-limit';
  await assert.rejects(storage.verifyBucketAccess(), { code: 'CONNECTIVITY' });
  assert.equal(logs.at(-1)?.status, 429);
  assert.equal(logs.at(-1)?.retryable, true);
});

test('runMarketing validates storage before rendering and holds without invoking renderer on bucket failure', async t => {
  const f = fixture(t);
  (f.control as any).verifyStorage = async () => { throw new AgentError('STORAGE_BUCKET_UNAVAILABLE'); };
  const result = await runMarketing(f);
  assert.equal(result.state, 'held');
  assert.equal(result.code, 'STORAGE_BUCKET_UNAVAILABLE');
  assert.equal(f.renderer.calls, 0);
});
