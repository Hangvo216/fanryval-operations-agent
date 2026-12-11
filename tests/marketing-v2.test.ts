import assert from 'node:assert/strict';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runMarketing } from '../backend/marketing-agent.ts';
import { digest, MARKETING_CONTRACT, MAX_V1_OUTPUT_BYTES, objectKey, validateClaim, validateClaimJob, V2_CAPABILITY } from '../backend/marketing-contract.ts';
import type { Claim, ClaimMedia } from '../backend/marketing-contract.ts';
import { HttpMarketingControl } from '../backend/marketing-edge.ts';
import { validateMediaProbe } from '../backend/marketing-process.ts';
import { marketingFixture } from './fixtures/marketing-fixture.ts';

function fixture(version: 1 | 2) {
  return JSON.parse(fs.readFileSync(new URL(`./fixtures/mh-blind-song-v${version}.json`, import.meta.url), 'utf8'));
}
function claim(version: 1 | 2) {
  const data = fixture(version);
  return validateClaim({ job_id: data.job.job_id, input: data.job, attempt: 1, lease_token: randomUUID(),
    lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
    ...(version === 2 ? { snapshot_sha256: data.mh_snapshot_sha256 } : {}) });
}
function tempRoot(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-v2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function v2Worker(t: test.TestContext, ...jobs: Claim['input'][]) {
  const root = tempRoot(t);
  const f = marketingFixture(root, jobs);
  f.config.marketing = { enabled: true, blindSongV2: true, edgeBaseUrl: 'http://127.0.0.1:54321/functions/v1/marketing-worker/v1',
    contractVersion: MARKETING_CONTRACT, workerId: 'local-worker', pollSeconds: 15,
    renderer: { checkout: path.join(root, 'renderer'), executable: process.execPath, args: ['fixture.ts'], ffprobe: 'ffprobe', timeoutMs: 1000 } };
  return f;
}

test('MH fixtures validate and independent digests preserve both V1 domains and the single V2 domain', async () => {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
        .map(([key, member]) => [key, sorted(member)]));
    }
    return value;
  };
  // PostgreSQL jsonb orders object keys by byte length then bytes and adds separators with spaces.
  const jsonb = (value: unknown): string => {
    if (Array.isArray(value)) return '[' + value.map(jsonb).join(', ') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort((a, b) => Buffer.byteLength(a) - Buffer.byteLength(b)
        || Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .map(key => JSON.stringify(key) + ': ' + jsonb((value as Record<string, unknown>)[key])).join(', ') + '}';
    }
    return JSON.stringify(value);
  };
  for (const version of [1, 2] as const) {
    const source = fixture(version);
    const job = validateClaimJob(claim(version));
    assert.deepEqual(job, source.job);
    const wire = JSON.stringify(sorted(source.job));
    const independent = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(wire))).toString('hex');
    assert.equal(digest(job), independent);
    assert.equal(independent, source.renderer_snapshot_sha256);
    assert.match(wire, /Đ/u);
    if (version === 2) {
      assert.match(wire, /"x":1e-7/);
      assert.equal(independent, source.mh_snapshot_sha256);
    } else {
      assert.equal(createHash('sha256').update(jsonb(job)).digest('hex'), source.mh_snapshot_sha256);
      assert.notEqual(independent, source.mh_snapshot_sha256);
    }
  }
});

test('rejects altered frozen V2 semantics, invalid fields and mismatched versions', () => {
  type V2 = Extract<Claim['input'], { schema_version: 2 }>;
  const altered: ((job: V2) => void)[] = [
    job => { job.challenges[0].options.reverse(); job.challenges[0].correct_option_index = 3; },
    job => { job.challenges[0].options[1].title += ' '; },
  ];
  const invalid: ((job: V2) => void)[] = [
    job => { job.challenges[0].options.pop(); },
    job => { job.challenges[0].options[1] = job.challenges[0].options[0]; },
    job => { job.challenges[0].correct_option_index = 1; },
    job => { job.challenges[0].audio.id = 'unbound-clip'; },
    job => { job.timing.reveal_frames[0] = 60; },
    job => { job.hook_color = '#123'; },
    job => { job.hook_position = { x: 2, y: 0 }; },
  ];
  for (const mutate of [...altered, ...invalid]) {
    const c = claim(2);
    mutate(c.input as V2);
    if (invalid.includes(mutate)) c.snapshot_sha256 = digest(c.input);
    assert.throws(() => validateClaimJob(c), { code: 'INVALID_INPUT' });
  }
  assert.throws(() => validateClaimJob({ ...claim(2), snapshot_sha256: '0'.repeat(64) }), { code: 'INVALID_INPUT' });
  const unbound = claim(2);
  delete unbound.snapshot_sha256;
  assert.throws(() => validateClaimJob(unbound), { code: 'INVALID_INPUT' });
  const unsupported = claim(2);
  Object.assign(unsupported.input, { template_version: claim(1).input.template_version });
  assert.throws(() => validateClaimJob(unsupported), { code: 'UNSUPPORTED_TEMPLATE' });
});

test('Edge sends exact capability, replays V1 on an old handler, and preserves signed upload/finalize fencing', async t => {
  const endpoint = 'http://127.0.0.1:54321';
  const file = path.join(tempRoot(t), 'output.mp4');
  fs.writeFileSync(file, 'synthetic bytes');
  const c = claim(2);
  const key = objectKey(c);
  const worker_id = 'local-worker';
  const media: ClaimMedia = { ...V2_CAPABILITY, snapshot_sha256: c.snapshot_sha256, width: 1080, height: 1920, fps: 30,
    duration_seconds: 29, frames: 870, file_size: fs.statSync(file).size, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') };
  const base = endpoint + '/functions/v1/marketing-worker/v1';
  const token = 'fake_token_for_local_test_only';
  const legacy = new HttpMarketingControl(base, token, worker_id);
  const worker = new HttpMarketingControl(base, token, worker_id, true);
  const requestId = randomUUID();
  const responses = (data: object, status = 200) => Response.json({ contract_version: MARKETING_CONTRACT, ...data }, { status });
  let putCount = 0, grantCount = 0, claims = 0;
  t.mock.method(globalThis, 'fetch', async (target: string | URL, request: RequestInit) => {
    if (request.method === 'PUT') {
      putCount++;
      assert.equal(new Headers(request.headers).get('content-length'), String(media.file_size));
      assert.equal(new Headers(request.headers).get('authorization'), null);
      assert.equal(await new Response(request.body as ReadableStream).text(), 'synthetic bytes');
      return new Response(null, { status: putCount === 1 ? 403 : 200 });
    }
    assert.equal(new Headers(request.headers).get('x-marketing-contract'), MARKETING_CONTRACT);
    assert.equal(new Headers(request.headers).get('authorization'), 'Bearer ' + token);
    const body = JSON.parse(String(request.body));
    switch (new URL(target).pathname.split('/').at(-1)) {
      case 'claim':
        claims++;
        assert.deepEqual(body, { worker_id, claim_request_id: requestId, max_attempts: 3, lease_seconds: 60,
          ...(claims > 1 ? { capabilities: [V2_CAPABILITY] } : {}) });
        // Legacy handlers ignore the extra field and can still return V1.
        return responses({ claim: claims === 3 ? c : claim(1) });
      case 'inspect':
        assert.deepEqual(body, { worker_id, claim_request_id: requestId });
        return responses({ status: 'active', claim: c });
      case 'heartbeat':
        return responses({ error: 'LEASE_LOST' }, 409);
      case 'upload':
      case 'finalize': {
        assert.deepEqual(body, { worker_id, job_id: c.job_id, attempt: c.attempt, lease_token: c.lease_token, object_key: key, media });
        if (new URL(target).pathname.endsWith('/finalize')) return responses({ status: 'succeeded', object_key: key });
        grantCount++;
        return responses({ upload_mode: 'signed_storage_put', status: grantCount === 3 ? 'already_uploaded' : 'upload_granted',
          object_key: key, sha256: media.sha256, max_bytes: MAX_V1_OUTPUT_BYTES,
          upload_url: endpoint + '/storage/v1/object/upload/sign/marketing-videos/' + key + '?token=opaque',
          upload_method: 'PUT', upload_headers: { 'content-type': 'video/mp4', 'x-upsert': 'false' } });
      }
      default: assert.fail('Unexpected request');
    }
  });
  assert.equal((await legacy.claim(requestId))?.input.schema_version, 1);
  assert.equal((await worker.claim(requestId))?.input.schema_version, 1);
  assert.deepEqual(await worker.claim(requestId), c);
  assert.deepEqual(await worker.inspect(requestId), { status: 'active', claim: c });
  await assert.rejects(worker.heartbeat(c, { stage: 'rendering', progress: 10 }), { code: 'LEASE_LOST' });
  await assert.rejects(worker.upload(c, key, file, media), { code: 'CONNECTIVITY' });
  await worker.upload(c, key, file, media);
  await worker.upload(c, key, file, media);
  await worker.finalize(c, key, media);
  assert.equal(putCount, 2);
});

test('mixed V2 and V1 queue recovers upload and finalize acknowledgement loss from the journal', async t => {
  const v2 = claim(2);
  const f = v2Worker(t, v2.input, claim(1).input);
  const { root } = f;
  f.control.uploadInterrupt = 1;
  f.control.finalizeInterrupt = 1;
  assert.equal((await runMarketing(f)).state, 'held');
  const journal = JSON.parse(fs.readFileSync(path.join(root, 'runtime/state/marketing_agent/journal.json'), 'utf8'));
  assert.equal(journal.job_identity.snapshot_sha256, v2.snapshot_sha256);
  assert.equal(journal.job_identity.digest_domain, 'mh-renderer-v2');
  assert.equal((await runMarketing(f)).state, 'held');
  assert.equal((await runMarketing(f)).state, 'succeeded');
  assert.equal(f.renderer.calls, 1);
  assert.equal((await runMarketing(f)).state, 'succeeded');
  const [versioned, legacy] = [...f.control.objects.values()] as ClaimMedia[];
  assert.equal(versioned.frames, 870);
  assert.equal(versioned.snapshot_sha256, v2.snapshot_sha256);
  assert.deepEqual(Object.keys(legacy).sort(), ['duration_seconds', 'file_size', 'fps', 'height', 'sha256', 'width']);
  const events = fs.readFileSync(path.join(root, 'runtime/logs/marketing_agent/events.jsonl'), 'utf8');
  assert.doesNotMatch(events, /lease_token|correct_option_index|Gameplay Only Song/);
  assert.match(events, /mh-renderer-v2/);
});

test('V2 publication retries are bounded and remote retries keep the original snapshot', async t => {
  const v2 = claim(2);
  const f = v2Worker(t, v2.input);
  f.control.uploadInterrupt = 3;
  for (let i = 0; i < 3; i++) assert.equal((await runMarketing(f)).state, 'held');
  const failed = await runMarketing(f);
  assert.equal(failed.state, 'failed');
  assert.deepEqual(f.control.failures, [{ code: 'CONNECTIVITY', retry: 15 }]);
  assert.equal(f.renderer.calls, 1);
  assert.equal((await runMarketing(f)).state, 'idle');
  f.control.now += 15_000;
  const retry = await runMarketing(f);
  assert.equal(retry.state, 'succeeded');
  assert.equal(retry.attempt, 2);
  assert.equal(retry.jobId, v2.job_id);
  assert.equal(f.control.jobs[0].claim?.snapshot_sha256, v2.snapshot_sha256);
});

test('V2 recovers a claim before render and fences a stale lease during render', async t => {
  const v2 = claim(2);
  const f = v2Worker(t, v2.input);
  const originalClaim = f.control.claim.bind(f.control);
  t.mock.method(f.control, 'claim', async (requestId: string) => {
    await originalClaim(requestId);
    throw new Error('simulated worker interruption after server claim');
  });
  assert.equal((await runMarketing(f)).state, 'held');
  assert.equal(f.renderer.calls, 0);
  f.renderer.beforeRender = signal => new Promise(resolve => {
    f.control.now += 61_000;
    signal.addEventListener('abort', () => resolve(), { once: true });
  });
  const replay = await runMarketing({ ...f, heartbeatMs: 5 });
  assert.equal(replay.state, 'held');
  assert.equal(replay.code, 'LEASE_LOST');
  assert.equal(replay.attempt, 1);
  assert.equal(f.control.objects.size, 0);
  assert.equal(f.control.failures.length, 0);
  assert.equal((await runMarketing(f)).state, 'reconciled');
});

test('V2 media must have 870 decoded frames and the specified codec, geometry, audio and durations', () => {
  const video = { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1080, height: 1920,
    avg_frame_rate: '30/1', r_frame_rate: '30/1', nb_frames: '870', nb_read_frames: '870', duration: '29' };
  const audio = { codec_type: 'audio', codec_name: 'aac' };
  const format = { format_name: 'mov,mp4', duration: '29.08' };
  validateMediaProbe({ streams: [video, audio], format }, 'guess_song', 2);
  for (const change of [{ nb_read_frames: '869' }, { nb_read_frames: undefined }, { width: 720 }, { duration: '28.9' },
    { avg_frame_rate: '29/1' }, { pix_fmt: 'yuvj420p' }]) {
    assert.throws(() => validateMediaProbe({ streams: [{ ...video, ...change }, audio], format }, 'guess_song', 2), { code: 'MEDIA_INVALID' });
  }
  assert.throws(() => validateMediaProbe({ streams: [video], format }, 'guess_song', 2), { code: 'MEDIA_INVALID' });
  assert.throws(() => validateMediaProbe({ streams: [video, audio], format: { ...format, duration: '29.101' } }, 'guess_song', 2),
    { code: 'MEDIA_INVALID' });
});
