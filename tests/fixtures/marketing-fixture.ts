import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AgentError, requireValue, validateConfig } from '../../backend/config.ts';
import { digest, objectKey, OUTPUT, TEMPLATE, validateMarketingJob } from '../../backend/marketing-contract.ts';
import type { Claim, FrozenJob, Media, Progress, RenderResult } from '../../backend/marketing-contract.ts';
import type { ControlPlane, Inspection } from '../../backend/marketing-control.ts';
import { fileHash, resultFile } from '../../backend/marketing-process.ts';
import type { Renderer } from '../../backend/marketing-process.ts';

export function sampleJob(video_type: 'guess_song' | 'artist_quiz'): FrozenJob {
  return validateMarketingJob({ schema_version: 1, job_id: video_type === 'guess_song' ? '10000000-0000-4000-8000-000000000001' : '10000000-0000-4000-8000-000000000002',
    template_version: TEMPLATE, video_type, artist: { id: 'synthetic-artist', display_name: 'Synthetic Test Artist' },
    challenges: [0, 1, 2].map(i => video_type === 'guess_song' ? {
      song_id: `renderer-fixture-song-${i + 1}`, clip_id: `synthetic-clip-${i + 1}`, clip_version: 'sine-v1', difficulty: ['EASY', 'MEDIUM', 'HARD'][i],
      answer: `Synthetic Tone ${i + 1}`, audio: { id: `synthetic-clip-${i + 1}`, version: 'sine-v1', sha256: '0'.repeat(64) },
    } : { question_id: `synthetic-question-${i + 1}`, question_version: 'v1', difficulty: ['EASY', 'MEDIUM', 'HARD'][i],
      question: `Which option is number ${i + 1}?`, options: ['One', 'Two', 'Three', 'Four'], correct_option_index: i }),
    hook: 'Can you answer all three?', closing_cta: 'Play on FanRyval', preset: 'minimal',
    assets: { portrait: null, background: null }, output: { ...OUTPUT }, promotion_cleared: true });
}
type JobState = { input: FrozenJob; state: 'queued' | 'running' | 'succeeded' | 'failed'; attempt: number; available: number; claim?: Claim; key?: string };

// Controlled executable contract, not a server implementation or database proof.
export class FakeMarketingControl implements ControlPlane {
  jobs: JobState[];
  requests = new Map<string, Claim | null>();
  objects = new Map<string, Media>();
  failures: { code: string; retry: number | null }[] = [];
  heartbeats: Progress[] = [];
  now = Date.now();
  online = true;
  authorized = true;
  uploadInterrupt = 0;
  finalizeInterrupt = 0;
  renders = 0;
  constructor(jobs = [sampleJob('guess_song'), sampleJob('artist_quiz')]) {
    this.jobs = jobs.map(input => ({ input: structuredClone(input), state: 'queued', attempt: 0, available: 0 }));
  }
  access() { if (!this.online) throw new AgentError('CONNECTIVITY'); if (!this.authorized) throw new AgentError('WORKER_UNAUTHORIZED'); }
  owned(c: Claim) {
    this.access(); const j = this.jobs.find(j => j.input.job_id === c.job_id);
    requireValue(j && j.state === 'running' && j.claim?.lease_token === c.lease_token && j.attempt === c.attempt
      && Date.parse(j.claim.lease_expires_at) > this.now, 'LEASE_LOST'); return j;
  }
  async health() { this.access(); return { queued: this.jobs.filter(j => j.state === 'queued').length,
    running: this.jobs.filter(j => j.state === 'running').length, observed_at: new Date(this.now).toISOString() }; }
  async claim(requestId: string) {
    this.access(); if (this.requests.has(requestId)) return structuredClone(this.requests.get(requestId)!);
    for (const j of this.jobs) if (j.state === 'running' && Date.parse(j.claim!.lease_expires_at) <= this.now) j.state = j.attempt < 3 ? 'queued' : 'failed';
    const j = this.jobs.find(j => j.state === 'queued' && j.available <= this.now);
    if (!j) { this.requests.set(requestId, null); return null; }
    j.attempt++; j.state = 'running';
    j.claim = { job_id: j.input.job_id, attempt: j.attempt, lease_token: randomUUID().replaceAll('-', ''),
      lease_expires_at: new Date(Math.max(this.now, Date.now()) + 60_000).toISOString(), input: structuredClone(j.input),
      ...(j.input.schema_version === 2 || j.input.schema_version === 3 ? { snapshot_sha256: digest(j.input) } : {}) };
    this.requests.set(requestId, j.claim); return structuredClone(j.claim);
  }
  async inspect(requestId: string): Promise<Inspection> {
    this.access(); const c = this.requests.get(requestId); if (!c) return { status: 'absent' };
    const j = this.jobs.find(j => j.input.job_id === c.job_id)!;
    if (j.state === 'succeeded' && j.claim?.lease_token === c.lease_token) return { status: 'succeeded' };
    try { this.owned(c); return { status: 'active', claim: structuredClone(j.claim!) }; } catch { return { status: 'lost' }; }
  }
  async heartbeat(c: Claim, progress: Progress) {
    const j = this.owned(c); this.heartbeats.push(progress);
    j.claim!.lease_expires_at = new Date(Math.max(this.now, Date.now()) + 60_000).toISOString(); return j.claim!.lease_expires_at;
  }
  async upload(c: Claim, key: string, _file: string, media: Media) {
    this.owned(c); requireValue(key === objectKey(c), 'WORKER_UNAUTHORIZED');
    const old = this.objects.get(key); requireValue(!old || digest(old) === digest(media), 'PROTOCOL_ERROR');
    this.objects.set(key, structuredClone(media));
    if (this.uploadInterrupt-- > 0) throw new AgentError('CONNECTIVITY');
  }
  async finalize(c: Claim, key: string, media: Media) {
    const j = this.owned(c);
    requireValue(key === objectKey(c) && digest(this.objects.get(key)) === digest(media), 'PROTOCOL_ERROR');
    j.state = 'succeeded'; j.key = key;
    if (this.finalizeInterrupt-- > 0) throw new AgentError('CONNECTIVITY');
  }
  async fail(c: Claim, code: string, retry: number | null) {
    const j = this.owned(c); this.failures.push({ code, retry });
    requireValue(retry === null || c.attempt < 3 && retry >= 15, 'PROTOCOL_ERROR');
    j.state = retry === null ? 'failed' : 'queued'; j.available = this.now + (retry ?? 0) * 1000;
  }
  async cleanup(c: Claim, key: string) {
    this.access(); requireValue(key === objectKey(c), 'WORKER_UNAUTHORIZED');
    const j = this.jobs.find(j => j.input.job_id === c.job_id);
    if (j?.key !== key) this.objects.delete(key);
  }
}
export class FakeMarketingRenderer implements Renderer {
  calls = 0; active = 0; peak = 0; fail: string | null = null;
  beforeRender?: (signal: AbortSignal) => Promise<void>;
  async render(job: FrozenJob, workspace: string, signal: AbortSignal, progress: (p: Progress) => void): Promise<RenderResult> {
    this.calls++; this.active++; this.peak = Math.max(this.peak, this.active);
    try {
      await this.beforeRender?.(signal);
      if (signal.aborted) throw new AgentError('LEASE_LOST');
      if (this.fail) throw new AgentError(this.fail);
      fs.mkdirSync(workspace, { recursive: true });
      const file = path.join(workspace, 'output.mp4');
      // Deliberately not playable media. The fake verifier never claims ffprobe validation.
      fs.writeFileSync(file, `FAKE-MP4-CONTRACT-FIXTURE:${job.job_id}`);
      progress({ stage: 'rendering', progress: 50 });
      return { schema_version: job.schema_version, status: 'succeeded', renderer_version: job.template_version, output_path: 'output.mp4',
        job_id: job.job_id, attempt_id: path.basename(workspace), frames: job.output.frames, video_codec: 'h264', pixel_format: 'yuv420p',
        audio_codec: job.video_type === 'guess_song' ? 'aac' : null,
        width: 1080, height: 1920, fps: 30, duration_seconds: job.output.duration_seconds, file_size: fs.statSync(file).size, sha256: await fileHash(file) };
    } finally { this.active--; }
  }
  async verify(job: FrozenJob, workspace: string, r: unknown, signal: AbortSignal) {
    if (signal.aborted) throw new AgentError('LEASE_LOST');
    const result = resultFile(workspace, r, job);
    requireValue(await fileHash(result.file) === result.result.sha256, 'MEDIA_INVALID'); return result;
  }
}
export function marketingFixture(root: string, jobs?: FrozenJob[]) {
  fs.mkdirSync(root, { recursive: true });
  const config = validateConfig({ schemaVersion: 1,
    sync: { checkout: path.join(root, 'owner-sync'), executable: path.join(root, 'python.exe'), args: [], entryPoint: 'weekly_sync.py' },
    importer: { checkout: path.join(root, 'owner-ui'), executable: process.execPath, args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' }, server: { port: 4781 }, scheduling: { enabled: false } });
  return { root, config, control: new FakeMarketingControl(jobs), renderer: new FakeMarketingRenderer() };
}
