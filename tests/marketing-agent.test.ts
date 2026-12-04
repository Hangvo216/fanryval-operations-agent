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
import { HttpMarketingControl } from '../backend/marketing-control.ts';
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
test('HTTP adapter denies unauthorized workers and broad privileged credentials', async t => {
  const server = http.createServer((_request, response) => { response.writeHead(403); response.end('secret upstream response'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const cp = new HttpMarketingControl(base, 'fixture-scoped-token', 'fixture-worker');
  await assert.rejects(cp.health(), { code: 'WORKER_UNAUTHORIZED' });
  assert.throws(() => new HttpMarketingControl(base, 'sb_secret_fixture-token', 'fixture'), { code: 'SCOPED_WORKER_CREDENTIAL_REQUIRED' });
  const jwt = `x.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.x`;
  assert.throws(() => new HttpMarketingControl(base, jwt, 'fixture'), { code: 'SCOPED_WORKER_CREDENTIAL_REQUIRED' });
});
test('HTTP contract version mismatch fails closed', async t => {
  const server = http.createServer((_request, response) => response.end(JSON.stringify({ contract_version: 'different', queued: 0 })));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const cp = new HttpMarketingControl(`http://127.0.0.1:${(server.address() as any).port}`, 'fixture-scoped-token', 'fixture');
  await assert.rejects(cp.health(), { code: 'PROTOCOL_ERROR' });
  assert.ok(MARKETING_CONTRACT);
});

test('real HTTP client sends fenced requests and streams upload bytes through a loopback contract server', async t => {
  const f = fixture(t); let uploaded = 0; const calls: string[] = [];
  const server = http.createServer((request, response) => { void (async () => {
    try {
      if (request.method === 'PUT') {
        assert.equal(request.headers.authorization, undefined);
        assert.equal(request.headers['x-marketing-contract'], undefined);
        assert.equal(request.headers['content-type'], 'video/mp4');
        assert.equal(request.headers['x-upsert'], 'false');
        const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
        const bytes = Buffer.concat(chunks); const c = f.control.jobs[0].claim!;
        const media = f.control.objects.get(objectKey(c))!;
        assert.equal(bytes.length, media.file_size);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), media.sha256);
        calls.push('signed-put'); uploaded++; response.end('{}'); return;
      }
      assert.equal(request.headers.authorization, 'Bearer fixture-scoped-token');
      assert.equal(request.headers['x-marketing-contract'], MARKETING_CONTRACT);
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const action = request.url!.slice(1); calls.push(action);
      assert.equal(request.headers['content-type'], 'application/json');
      const body = JSON.parse(bytes.toString());
      const c = f.control.jobs[0].claim!;
      if (['heartbeat', 'upload', 'finalize', 'fail', 'cleanup'].includes(action)) {
        assert.equal(body.lease_token, c.lease_token); assert.equal(body.attempt, c.attempt); assert.equal(body.job_id, c.job_id);
      }
      let result: object;
      if (action === 'health') result = await f.control.health();
      else if (action === 'claim') result = { claim: await f.control.claim(body.claim_request_id) };
      else if (action === 'inspect') result = await f.control.inspect(body.claim_request_id);
      else if (action === 'heartbeat') result = { lease_expires_at: await f.control.heartbeat(c, body) };
      else if (action === 'upload') {
        await f.control.upload(c, body.object_key, '', body.media);
        result = { upload_mode: 'signed_storage_put', status: 'upload_granted', object_key: body.object_key, sha256: body.media.sha256,
          max_bytes: MAX_V1_OUTPUT_BYTES, upload_method: 'PUT', upload_headers: { 'content-type': 'video/mp4', 'x-upsert': 'false' },
          upload_url: `http://127.0.0.1:${(server.address() as any).port}/storage/v1/object/upload/sign/marketing-videos/${body.object_key}?token=fixture` };
      } else if (action === 'finalize') {
        await f.control.finalize(c, body.object_key, body.media); result = { status: 'succeeded', object_key: body.object_key };
      } else throw new Error('unexpected operation');
      response.end(JSON.stringify({ contract_version: MARKETING_CONTRACT, ...result }));
    } catch { response.writeHead(500); response.end('{}'); }
  })(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const control = new HttpMarketingControl(`http://127.0.0.1:${(server.address() as any).port}`, 'fixture-scoped-token', 'fixture');
  assert.equal((await runMarketing({ ...f, control })).state, 'succeeded');
  assert.equal(uploaded, 1);
  assert.deepEqual(calls, ['health', 'claim', 'heartbeat', 'upload', 'signed-put', 'finalize']);
});

test('all worker HTTP operations reject unauthorized identity without exposing upstream text', async t => {
  const server = http.createServer((_request, response) => { response.writeHead(401); response.end('private upstream detail'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const cp = new HttpMarketingControl(`http://127.0.0.1:${(server.address() as any).port}`, 'fixture-scoped-token', 'fixture');
  for (const action of ['health', 'claim', 'inspect', 'heartbeat', 'upload', 'finalize', 'fail', 'cleanup'])
    await assert.rejects(cp.request(action, {}), e => e instanceof AgentError && e.message === 'WORKER_UNAUTHORIZED');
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

test('signed PUT ambiguity is held, inspected and authorized as already uploaded before finalize', async t => {
  const f = fixture(t); let puts = 0; let authorizations = 0; let inspections = 0;
  const server = http.createServer((request, response) => { void (async () => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
    const reply = (body: object) => response.end(JSON.stringify({ contract_version: MARKETING_CONTRACT, ...body }));
    if (request.method === 'PUT') { puts++; request.socket.destroy(); return; }
    const body = JSON.parse(Buffer.concat(chunks).toString()); const c = f.control.jobs[0].claim!;
    switch (request.url) {
      case '/health': reply(await f.control.health()); break;
      case '/claim': reply({ claim: await f.control.claim(body.claim_request_id) }); break;
      case '/inspect': inspections++; reply(await f.control.inspect(body.claim_request_id)); break;
      case '/heartbeat': reply({ lease_expires_at: await f.control.heartbeat(c, body) }); break;
      case '/upload': {
        authorizations++;
        await f.control.upload(c, body.object_key, '', body.media);
        reply({ upload_mode: 'signed_storage_put', status: puts ? 'already_uploaded' : 'upload_granted',
          object_key: body.object_key, sha256: body.media.sha256, max_bytes: MAX_V1_OUTPUT_BYTES,
          upload_method: 'PUT', upload_headers: { 'content-type': 'video/mp4', 'x-upsert': 'false' },
          upload_url: `http://127.0.0.1:${(server.address() as any).port}/storage/v1/object/upload/sign/marketing-videos/${body.object_key}?token=fixture` }); break;
      }
      case '/finalize': await f.control.finalize(c, body.object_key, body.media); reply({ status: 'succeeded', object_key: body.object_key }); break;
      default: response.writeHead(500); response.end('{}');
    }
  })().catch(() => { response.writeHead(500); response.end('{}'); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const control = new HttpMarketingControl(`http://127.0.0.1:${(server.address() as any).port}`, 'fixture-scoped-token', 'fixture');
  assert.equal((await runMarketing({ ...f, control })).state, 'held');
  assert.equal((await runMarketing({ ...f, control })).state, 'succeeded');
  assert.equal(inspections, 1); assert.equal(authorizations, 2); assert.equal(puts, 1); assert.equal(f.renderer.calls, 1);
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
