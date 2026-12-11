import assert from 'node:assert/strict';
import { createHash, randomUUID, webcrypto } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runMarketing } from '../backend/marketing-agent.ts';
import {
  digest,
  MARKETING_CONTRACT,
  MAX_V1_OUTPUT_BYTES,
  objectKey,
  REQUIRED_V3_FONT_FILES,
  V2_CAPABILITY,
  V2_OUTPUT,
  V2_TEMPLATE,
  V3_CAPABILITY,
  V3_TEMPLATE,
  validateClaim,
  validateClaimJob,
} from '../backend/marketing-contract.ts';
import type { Claim, ClaimMedia, FrozenJob } from '../backend/marketing-contract.ts';
import { HttpMarketingControl } from '../backend/marketing-edge.ts';
import { LocalMarketingRenderer, validateMediaProbe } from '../backend/marketing-process.ts';
import { validateMarketingConfig } from '../backend/marketing-settings.ts';
import { marketingFixture } from './fixtures/marketing-fixture.ts';

const YCI_V2_FIXTURE = 'A:/CODING/music-history-youtube-channel-import/marketing/contract/examples/guess-song-v2.input.json';
const YCI_V3_FIXTURE = 'A:/CODING/music-history-youtube-channel-import/marketing/contract/examples/guess-song-v3.input.json';
const EXPECTED_YCI_V2_HASH = 'af85dd87294013bdabfebb470970ac9a3e31e72b8132a01c688901c0e038f0bc';
const EXPECTED_YCI_V3_HASH = '52d6becc985c0274314771020620a06fc38d08535c1dd9b201fccbb26a7cb557';

type V3Job = Extract<FrozenJob, { schema_version: 3 }>;
type V2Job = Extract<FrozenJob, { schema_version: 2 }>;

function readJson<T>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}
function v3Claim(job: V3Job = readJson<V3Job>(YCI_V3_FIXTURE)) {
  return validateClaim({
    job_id: job.job_id,
    input: job,
    attempt: 1,
    lease_token: randomUUID(),
    lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
    snapshot_sha256: digest(job),
  });
}
function tempRoot(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marketing-v3-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function workerFixture(t: test.TestContext, flags: { v2?: boolean; v3?: boolean }, ...jobs: Claim['input'][]) {
  const root = tempRoot(t);
  const f = marketingFixture(root, jobs);
  f.config.marketing = {
    enabled: true,
    blindSongV2: Boolean(flags.v2),
    blindSongV3: Boolean(flags.v3),
    edgeBaseUrl: 'http://127.0.0.1:54321/functions/v1/marketing-worker/v1',
    contractVersion: MARKETING_CONTRACT,
    workerId: 'local-worker',
    pollSeconds: 15,
    renderer: {
      checkout: path.join(root, 'renderer'),
      executable: process.execPath,
      args: ['fixture.ts'],
      ffprobe: 'ffprobe',
      timeoutMs: 1000,
    },
  };
  return f;
}

test('YCI V2 and V3 fixtures validate without mutation and match expected canonical SHA-256 digests', async () => {
  const sorted = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sorted);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, sorted(v)]),
      );
    }
    return value;
  };
  const v2Raw = readJson<V2Job>(YCI_V2_FIXTURE);
  const v3Raw = readJson<V3Job>(YCI_V3_FIXTURE);

  for (const [raw, expectedHash] of [
    [v2Raw, EXPECTED_YCI_V2_HASH],
    [v3Raw, EXPECTED_YCI_V3_HASH],
  ] as const) {
    const c = validateClaim({
      job_id: raw.job_id,
      input: raw,
      attempt: 1,
      lease_token: randomUUID(),
      lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
      snapshot_sha256: expectedHash,
    });
    const validated = validateClaimJob(c);
    assert.deepEqual(validated, raw);
    const wire = JSON.stringify(sorted(raw));
    const independent = Buffer.from(
      await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(wire)),
    ).toString('hex');
    assert.equal(digest(validated), expectedHash);
    assert.equal(independent, expectedHash);
    assert.match(wire, /Đ/u);
  }
});

test('rejects invalid V3 text_layers, hook alias mismatches, version mismatches, and snapshot mutations', () => {
  const invalidMutators: ((job: any) => void)[] = [
    job => { delete job.text_layers.cta_brand_label; },
    job => { job.text_layers.unknown_layer = { ...job.text_layers.hook_artist }; },
    job => { job.text_layers.hook_artist.extra = 1; },
    job => { job.text_layers.hook_artist.font_family = 'comic-sans'; },
    job => { job.text_layers.hook_artist.font_weight = 400; }, // oswald only allows 700
    job => { job.text_layers.round_label.font_weight = 900; }, // inter only allows 400..700
    job => { job.text_layers.hook_artist.font_size = 23; }, // below min 24
    job => { job.text_layers.hook_artist.font_size = 97; }, // above max 96
    job => { job.text_layers.hook_artist.font_size = 48.5; }, // non-integer
    job => { job.text_layers.hook_artist.color = '#123'; },
    job => { job.text_layers.hook_artist.text = 'not editable'; },
    job => { job.text_layers.hook_text.text = 'not editable'; },
    job => { job.text_layers.round_difficulty.text = 'not editable'; },
    job => { job.text_layers.round_options.text = 'not editable'; },
    job => { job.text_layers.cta_primary.text = 'not editable'; },
    job => { job.text_layers.round_label.text = '   '; },
    job => { job.text_layers.round_prompt.text = 'https://evil.example/x'; },
    job => { job.text_layers.round_countdown.text = 'a'.repeat(61); },
    job => { job.text_layers.cta_game_label.text = 'bad\x00char'; },
    job => { job.text_layers.cta_brand_label.text = 'a'.repeat(121); },
    job => { job.text_layers.round_label.positions.pop(); },
    job => { job.text_layers.round_label.positions[0] = { x: 1.1, y: 0.5 }; },
    job => { delete job.text_layers.round_label.positions; job.text_layers.round_label.position = null; },
    job => { delete job.text_layers.hook_artist.position; job.text_layers.hook_artist.positions = [null, null, null]; },
    job => { job.text_layers.cta_primary.position = { x: -0.01, y: 0.5 }; },
    job => { job.text_layers.hook_text.color = '#ffffff'; }, // mismatches hook_color
    job => { job.text_layers.hook_text.position = { x: 0.9, y: 0.9 }; }, // mismatches hook_position
    job => { delete job.text_layers; },
    job => { job.video_type = 'artist_quiz'; },
    job => { job.timing.cta_frames = 60; },
  ];

  for (const mutate of invalidMutators) {
    const c = v3Claim();
    mutate(c.input);
    c.snapshot_sha256 = digest(c.input);
    assert.throws(() => validateClaimJob(c), { code: 'INVALID_INPUT' });
  }

  // Snapshot mutation without updating snapshot_sha256
  const mutated = v3Claim();
  (mutated.input as V3Job).text_layers.round_prompt.text = 'CHANGED';
  assert.throws(() => validateClaimJob(mutated), { code: 'INVALID_INPUT' });

  // Version / template mismatches
  const wrongTemplate = v3Claim();
  (wrongTemplate.input as any).template_version = V2_TEMPLATE;
  wrongTemplate.snapshot_sha256 = digest(wrongTemplate.input);
  assert.throws(() => validateClaimJob(wrongTemplate), { code: 'UNSUPPORTED_TEMPLATE' });

  const unsupportedSchema = v3Claim();
  (unsupportedSchema.input as any).schema_version = 4;
  assert.throws(() => validateClaimJob(unsupportedSchema), { code: 'UNSUPPORTED_SCHEMA' });
});

test('verifyV3Installation enforces all 27 bundled WOFF2 fonts and V3 contract files', t => {
  const root = tempRoot(t);
  const checkout = path.join(root, 'yci');
  fs.mkdirSync(path.join(checkout, 'node_modules/tsx/dist'), { recursive: true });
  fs.mkdirSync(path.join(checkout, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(checkout, 'contract'), { recursive: true });
  fs.mkdirSync(path.join(checkout, 'public/fonts'), { recursive: true });
  fs.writeFileSync(path.join(checkout, 'node_modules/tsx/dist/cli.mjs'), '// cli');
  fs.writeFileSync(path.join(checkout, 'renderer/single-job-cli.ts'), '// entry');
  fs.writeFileSync(
    path.join(checkout, 'renderer/job-contract.ts'),
    "import '../contract/template-guess-song-v2.json';\nimport '../contract/template-guess-song-v3.json';\n",
  );
  fs.writeFileSync(path.join(checkout, 'renderer/single-job.ts'), 'export const schemaVersion = 3;');
  fs.writeFileSync(
    path.join(checkout, 'contract/template-guess-song-v2.json'),
    JSON.stringify({ schema_version: 2, template_version: V2_TEMPLATE, composition: 'GuessTheSongV2', output: V2_OUTPUT }),
  );
  fs.writeFileSync(
    path.join(checkout, 'contract/template-guess-song-v3.json'),
    JSON.stringify({ schema_version: 3, template_version: V3_TEMPLATE, composition: 'GuessTheSongV3', output: V2_OUTPUT }),
  );

  assert.equal(REQUIRED_V3_FONT_FILES.length, 27);
  for (const f of REQUIRED_V3_FONT_FILES) {
    fs.writeFileSync(path.join(checkout, 'public/fonts', f), 'woff2-bytes');
  }

  const renderer = new LocalMarketingRenderer({
    checkout,
    executable: process.execPath,
    args: ['node_modules/tsx/dist/cli.mjs', 'renderer/single-job-cli.ts'],
    ffprobe: 'ffprobe',
    timeoutMs: 1000,
  });

  // Passes when all 27 fonts are present (requires ffmpeg/ffprobe + approved_clips dir on host)
  if (fs.existsSync('A:/CODING/data/blind_song/approved_clips')) {
    renderer.verifyV3Installation();
  }

  // Fails when 1 font file is empty
  const firstFont = path.join(checkout, 'public/fonts', REQUIRED_V3_FONT_FILES[0]);
  fs.writeFileSync(firstFont, '');
  assert.throws(() => renderer.verifyV3Installation(), { code: 'MARKETING_RENDERER_NOT_READY' });

  // Fails when 1 font file is missing
  fs.rmSync(firstFont);
  assert.throws(() => renderer.verifyV3Installation(), { code: 'MARKETING_RENDERER_NOT_READY' });
});

test('Edge negotiates V2/V3 capabilities, sends V3 upload/finalize payloads, and settings require edgeBaseUrl for V3', async t => {
  const baseConfig = {
    enabled: true,
    blindSongV2: false,
    blindSongV3: true,
    contractVersion: MARKETING_CONTRACT,
    workerId: 'local-worker',
    pollSeconds: 15,
    renderer: {
      checkout: path.resolve('a:/tmp/checkout'),
      executable: process.execPath,
      args: ['node_modules/tsx/dist/cli.mjs', 'renderer/single-job-cli.ts'],
      ffprobe: 'ffprobe',
      timeoutMs: 1000,
    },
  };
  assert.throws(() => validateMarketingConfig(baseConfig), { code: 'INVALID_MARKETING_CONFIG' });
  validateMarketingConfig({ ...baseConfig, edgeBaseUrl: 'http://127.0.0.1:54321/functions/v1/marketing-worker/v1' });

  const endpoint = 'http://127.0.0.1:54321';
  const base = `${endpoint}/functions/v1/marketing-worker/v1`;
  const token = 'fake_token_for_local_test_only';
  const workerId = 'local-worker';
  const file = path.join(tempRoot(t), 'output.mp4');
  fs.writeFileSync(file, 'synthetic v3 mp4 bytes');
  const c = v3Claim();
  const key = objectKey(c);
  const media: ClaimMedia = {
    ...V3_CAPABILITY,
    snapshot_sha256: c.snapshot_sha256,
    width: 1080,
    height: 1920,
    fps: 30,
    duration_seconds: 29,
    frames: 870,
    file_size: fs.statSync(file).size,
    sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
  };

  const seenCapabilities: unknown[] = [];
  let finalizeBody: any = null;
  let uploadBody: any = null;
  const origFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = origFetch; });
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    if (init?.method === 'PUT') return new Response(null, { status: 200 });
    const action = url.pathname.split('/').at(-1);
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (action === 'claim') {
      seenCapabilities.push(body.capabilities);
      return Response.json({ contract_version: MARKETING_CONTRACT, claim: c });
    }
    if (action === 'upload') {
      uploadBody = body;
      return Response.json({
        contract_version: MARKETING_CONTRACT,
        upload_mode: 'signed_storage_put',
        status: 'upload_granted',
        object_key: key,
        sha256: media.sha256,
        max_bytes: MAX_V1_OUTPUT_BYTES,
        upload_url: `${endpoint}/storage/v1/object/upload/sign/marketing-videos/${key}`,
        upload_method: 'PUT',
        upload_headers: { 'content-type': 'video/mp4', 'x-upsert': 'false' },
      });
    }
    if (action === 'finalize') {
      finalizeBody = body;
      return Response.json({ contract_version: MARKETING_CONTRACT, status: 'succeeded', object_key: key });
    }
    throw new Error(`Unexpected action: ${action}`);
  }) as typeof fetch;

  const v3Only = new HttpMarketingControl(base, token, workerId, [V3_CAPABILITY]);
  const mixed = new HttpMarketingControl(base, token, workerId, [V2_CAPABILITY, V3_CAPABILITY]);
  await v3Only.claim(randomUUID());
  await mixed.claim(randomUUID());
  assert.deepEqual(seenCapabilities, [[V3_CAPABILITY], [V2_CAPABILITY, V3_CAPABILITY]]);

  await mixed.upload(c, key, file, media);
  await mixed.finalize(c, key, media);
  assert.equal(uploadBody.worker_id, workerId);
  assert.equal(uploadBody.media.schema_version, 3);
  assert.equal(uploadBody.media.template_version, V3_TEMPLATE);
  assert.equal(uploadBody.media.snapshot_sha256, EXPECTED_YCI_V3_HASH);
  assert.equal(finalizeBody.worker_id, workerId);
  assert.equal(finalizeBody.media.schema_version, 3);
  assert.equal(finalizeBody.media.template_version, V3_TEMPLATE);
});

test('mixed V2/V3 dispatch never downgrades V3, and V3 recovers after ambiguous upload/finalize and lease loss', async t => {
  const v2Job = readJson<V2Job>(YCI_V2_FIXTURE);
  const v3Job = readJson<V3Job>(YCI_V3_FIXTURE);

  // V2-only worker rejects V3 claim with UNSUPPORTED_SCHEMA
  const v2Only = workerFixture(t, { v2: true, v3: false }, v3Job);
  const rejected = await runMarketing({ config: v2Only.config, root: v2Only.root, control: v2Only.control, renderer: v2Only.renderer });
  assert.equal(rejected.state, 'failed');
  assert.equal(rejected.code, 'UNSUPPORTED_SCHEMA');
  assert.equal(v2Only.renderer.calls, 0);

  // Mixed V2+V3 worker processes V3 then V2 cleanly
  const mixed = workerFixture(t, { v2: true, v3: true }, v3Job, v2Job);
  const r1 = await runMarketing({ config: mixed.config, root: mixed.root, control: mixed.control, renderer: mixed.renderer });
  assert.equal(r1.state, 'succeeded');
  assert.equal(r1.rendererVersion, V3_TEMPLATE);
  const r2 = await runMarketing({ config: mixed.config, root: mixed.root, control: mixed.control, renderer: mixed.renderer });
  assert.equal(r2.state, 'succeeded');
  assert.equal(r2.rendererVersion, V2_TEMPLATE);

  // V3 ambiguous upload + finalize recovery without re-rendering
  const rec = workerFixture(t, { v2: true, v3: true }, v3Job);
  rec.control.uploadInterrupt = 1;
  rec.control.finalizeInterrupt = 1;
  const held1 = await runMarketing({ config: rec.config, root: rec.root, control: rec.control, renderer: rec.renderer });
  assert.equal(held1.state, 'held');
  assert.equal(rec.renderer.calls, 1);
  const held2 = await runMarketing({ config: rec.config, root: rec.root, control: rec.control, renderer: rec.renderer });
  assert.equal(held2.state, 'held');
  assert.equal(rec.renderer.calls, 1);
  const done = await runMarketing({ config: rec.config, root: rec.root, control: rec.control, renderer: rec.renderer });
  assert.equal(done.state, 'succeeded');
  assert.equal(rec.renderer.calls, 1);

  // V3 bounded 3 ambiguous publication failures -> fenced retry on 4th run
  const bounded = workerFixture(t, { v2: false, v3: true }, v3Job);
  bounded.control.uploadInterrupt = 3;
  for (let i = 0; i < 3; i++) {
    const h = await runMarketing({ config: bounded.config, root: bounded.root, control: bounded.control, renderer: bounded.renderer });
    assert.equal(h.state, 'held');
  }
  const failedRetry = await runMarketing({ config: bounded.config, root: bounded.root, control: bounded.control, renderer: bounded.renderer });
  assert.equal(failedRetry.state, 'failed');
  assert.equal(bounded.control.failures[0]?.code, 'CONNECTIVITY');
  assert.ok((bounded.control.failures[0]?.retry ?? 0) >= 15);
});

test('validateMediaProbe enforces V3 870-frame, 29s, H.264/yuv420p, AAC specification', () => {
  const validProbe = {
    streams: [
      { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1080, height: 1920,
        avg_frame_rate: '30/1', r_frame_rate: '30/1', nb_read_frames: '870', duration: '29.000000' },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '29.000000' },
  };
  validateMediaProbe(validProbe, 'guess_song', 3);
  const badFrames = structuredClone(validProbe);
  badFrames.streams[0].nb_read_frames = '660';
  assert.throws(() => validateMediaProbe(badFrames, 'guess_song', 3), { code: 'MEDIA_INVALID' });
});
