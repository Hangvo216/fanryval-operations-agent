import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { atomicWriteFile } from './checkpoint.ts';
import { AgentError, isWithin, requireValue, resolvePhysical } from './config.ts';
import { digest, failureCodes, MARKETING_CONTRACT, MAX_V1_OUTPUT_BYTES, OUTPUT, record, REQUIRED_V3_FONT_FILES, sha256, TEMPLATE, V2_CAPABILITY, V2_OUTPUT, V3_CAPABILITY } from './marketing-contract.ts';
import type { FrozenJob, Progress, RenderResult } from './marketing-contract.ts';

export interface MarketingRendererConfig {
  checkout: string; executable: string; args: string[]; ffprobe: string; assetManifest?: string;
  timeoutMs: number; v2AssetManifest?: string;
}
export interface Renderer {
  verifyV2Installation?(): void;
  verifyV3Installation?(): void;
  render(job: FrozenJob, workspace: string, signal: AbortSignal, progress: (p: Progress) => void): Promise<RenderResult>;
  verify(job: FrozenJob, workspace: string, result: unknown, signal: AbortSignal): Promise<{ result: RenderResult; file: string }>;
}
interface ProcessOptions { executable: string; args: string[]; cwd: string; timeoutMs: number; signal: AbortSignal; log?: string; onLine?: (s: string) => void }

// A stopped process is not considered quiescent until close is observed. On
// Windows terminate the descendant tree; on POSIX use a dedicated process group.
export async function marketingProcess(o: ProcessOptions): Promise<string> {
  if (o.signal.aborted) throw new AgentError('LEASE_LOST');
  return new Promise((resolve, reject) => {
    let output = '', pending = '', total = 0, logBytes = 0, finished = false, reason: string | null = null;
    let treeTerminated = false, childClosed = false;
    const decoder = new StringDecoder('utf8');
    const log = o.log ? fs.openSync(o.log, 'a', 0o600) : null;
    const child = spawn(o.executable, o.args, { cwd: o.cwd, shell: false, windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
      // Do not pass worker/DB/Drive credentials into the renderer or ffprobe.
      env: Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LOCALAPPDATA'].filter(k => process.env[k]).map(k => [k, process.env[k]!])) });
    let isolationTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (code?: string) => {
      if (finished) return; finished = true; clearTimeout(timer); clearTimeout(isolationTimer); o.signal.removeEventListener('abort', abort);
      if (log !== null) fs.closeSync(log);
      if (code) reject(new AgentError(code)); else resolve(output);
    };
    const stop = (code: string) => {
      if (reason || finished) return; reason = code;
      if (child.pid) {
        if (process.platform === 'win32') {
          const killer = spawn(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
          killer.on('error', () => {});
          killer.on('close', code => { treeTerminated = code === 0; if (treeTerminated && childClosed) finish(reason!); });
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); treeTerminated = true; }
          catch (e: any) { treeTerminated = e.code === 'ESRCH'; }
        }
      }
      isolationTimer = setTimeout(() => finish('PROCESS_ISOLATION_REQUIRED'), 10_000);
    };
    const abort = () => stop('LEASE_LOST');
    const timer = setTimeout(() => stop('RENDER_TIMEOUT'), o.timeoutMs);
    o.signal.addEventListener('abort', abort, { once: true });
    if (o.signal.aborted) abort();
    child.stdout.on('data', (b: Buffer) => {
      if (finished) return; total += b.length;
      if (total > 1024 * 1024) { stop('INVALID_RESULT'); return; }
      const decoded = decoder.write(b); output += decoded; pending += decoded;
      const lines = pending.split('\n'); pending = lines.pop()!;
      try { for (const line of lines) if (line.trim()) o.onLine?.(line); } catch { stop('INVALID_RESULT'); }
    });
    child.stderr.on('data', (b: Buffer) => {
      if (!finished && log !== null && logBytes < 256 * 1024) {
        const bounded = b.subarray(0, 256 * 1024 - logBytes);
        try { fs.writeSync(log, bounded); logBytes += bounded.length; } catch { stop('RENDER_FAILED'); }
      }
    });
    child.on('error', () => finish('RENDER_START_FAILED'));
    child.on('close', code => {
      childClosed = true;
      if (reason) { if (treeTerminated) finish(reason); return; }
      const tail = decoder.end(); output += tail; pending += tail;
      try { if (pending.trim()) o.onLine?.(pending); } catch { finish('INVALID_RESULT'); return; }
      // Structured failure on stdout can accompany a nonzero exit.
      if (code !== 0) {
        try {
          const event = JSON.parse(output.trim().split('\n').at(-1)!);
          const code = rendererFailure(event.error?.code);
          if (event.status === 'failed') { finish(code); return; }
        } catch { /* sanitized generic failure */ }
        finish('RENDER_FAILED');
      } else finish();
    });
  });
}
export function resultFile(workspace: string, result: unknown, job?: FrozenJob): { result: RenderResult; file: string } {
  record(result);
  const spec = job?.output ?? OUTPUT;
  const enhanced = job?.schema_version === 2 || job?.schema_version === 3;
  requireValue(result.status === 'succeeded' && result.schema_version === (job?.schema_version ?? 1)
    && result.renderer_version === (job?.template_version ?? TEMPLATE)
    && result.output_path === 'output.mp4', 'INVALID_RESULT');
  const file = resolvePhysical(path.join(workspace, result.output_path));
  requireValue(isWithin(fs.realpathSync(workspace), file) && fs.statSync(file).isFile(), 'INVALID_RESULT');
  const stat = fs.statSync(file);
  requireValue(stat.size > 0 && stat.size <= MAX_V1_OUTPUT_BYTES && result.file_size === stat.size && result.width === 1080
    && result.height === 1920 && typeof result.fps === 'number'
    && (enhanced ? Math.abs(result.fps - spec.fps) < 0.001 : result.fps === spec.fps)
    && typeof result.duration_seconds === 'number' && Math.abs(result.duration_seconds - spec.duration_seconds) <= 0.1
    && result.frames === spec.frames && result.video_codec === 'h264' && result.pixel_format === 'yuv420p'
    && (result.audio_codec === 'aac' || (!enhanced && result.audio_codec === null))
    && typeof result.sha256 === 'string' && sha256.test(result.sha256), 'MEDIA_INVALID');
  return { result: result as unknown as RenderResult, file };
}
export async function fileHash(file: string) {
  const hash = createHash('sha256'); for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
export class LocalMarketingRenderer implements Renderer {
  config: MarketingRendererConfig;
  constructor(config: MarketingRendererConfig) { this.config = config; }
  verifyV2Installation() {
    try {
      const { checkout, executable, args, v2AssetManifest } = this.config;
      // The current YCI CLI has no discovery command. Verify its installed entrypoint and contract.
      requireValue(args.length === 2 && path.resolve(checkout, args[0]) === path.resolve(checkout, 'node_modules/tsx/dist/cli.mjs')
        && path.resolve(checkout, args[1]) === path.resolve(checkout, 'renderer/single-job-cli.ts'), 'MARKETING_RENDERER_NOT_READY');
      for (const file of [executable, ...args.map(arg => path.resolve(checkout, arg)), ...(v2AssetManifest ? [v2AssetManifest] : [])]) {
        requireValue(fs.statSync(file).isFile(), 'MARKETING_RENDERER_NOT_READY');
      }
      const program = (name: string) => name + (process.platform === 'win32' ? '.exe' : '');
      const folders = (process.env.PATH ?? '').split(path.delimiter).filter(folder => path.isAbsolute(folder));
      const installed = (name: string) => folders.some(folder =>
        fs.statSync(path.join(folder, program(name)), { throwIfNoEntry: false })?.isFile());
      requireValue(installed('ffmpeg') && installed('ffprobe')
        && (!path.isAbsolute(this.config.ffprobe) || fs.statSync(this.config.ffprobe).isFile()), 'MARKETING_RENDERER_NOT_READY');
      const template = JSON.parse(fs.readFileSync(path.join(checkout, 'contract/template-guess-song-v2.json'), 'utf8'));
      requireValue(template.schema_version === V2_CAPABILITY.schema_version && template.template_version === V2_CAPABILITY.template_version
        && template.composition === 'GuessTheSongV2'
        && digest(template.output) === digest(V2_OUTPUT)
        && fs.readFileSync(path.join(checkout, 'renderer/job-contract.ts'), 'utf8').includes('../contract/template-guess-song-v2.json')
        && fs.readFileSync(path.join(checkout, 'renderer/single-job.ts'), 'utf8').includes('schemaVersion')
        && fs.statSync('A:/CODING/data/blind_song/approved_clips').isDirectory(), 'MARKETING_RENDERER_NOT_READY');
    } catch {
      throw new AgentError('MARKETING_RENDERER_NOT_READY');
    }
  }
  verifyV3Installation() {
    this.verifyV2Installation();
    try {
      const { checkout } = this.config;
      const template = JSON.parse(fs.readFileSync(path.join(checkout, 'contract/template-guess-song-v3.json'), 'utf8'));
      requireValue(template.schema_version === V3_CAPABILITY.schema_version && template.template_version === V3_CAPABILITY.template_version
        && template.composition === 'GuessTheSongV3'
        && digest(template.output) === digest(V2_OUTPUT)
        && fs.readFileSync(path.join(checkout, 'renderer/job-contract.ts'), 'utf8').includes('../contract/template-guess-song-v3.json'), 'MARKETING_RENDERER_NOT_READY');
      const fontsDir = path.join(checkout, 'public/fonts');
      requireValue(fs.statSync(fontsDir).isDirectory(), 'MARKETING_RENDERER_NOT_READY');
      for (const fontFile of REQUIRED_V3_FONT_FILES) {
        const stat = fs.statSync(path.join(fontsDir, fontFile));
        requireValue(stat.isFile() && stat.size > 0, 'MARKETING_RENDERER_NOT_READY');
      }
    } catch {
      throw new AgentError('MARKETING_RENDERER_NOT_READY');
    }
  }
  private correlated(job: FrozenJob, workspace: string, event: any) {
    return event?.schema_version === job.schema_version && event.renderer_version === job.template_version
      && event.job_id === job.job_id && event.attempt_id === path.basename(workspace);
  }
  result(job: FrozenJob, workspace: string, event: any): RenderResult {
      requireValue(event?.event === 'result' && this.correlated(job, workspace, event), 'INVALID_RESULT');
      if (event.status === 'failed') throw new AgentError(rendererFailure(event.error?.code));
      requireValue(event.status === 'succeeded' && event.output, 'INVALID_RESULT');
      return { status: 'succeeded', schema_version: job.schema_version, renderer_version: job.template_version, output_path: event.output.path,
        job_id: event.job_id, attempt_id: event.attempt_id, frames: event.output.frames,
        video_codec: event.output.video_codec, pixel_format: event.output.pixel_format, audio_codec: event.output.audio_codec,
        duration_seconds: event.output.duration_seconds, width: event.output.width, height: event.output.height,
        fps: event.output.fps, file_size: event.output.size_bytes, sha256: event.output.sha256 };
  }
  savedResult(job: FrozenJob, workspace: string) {
    const saved = path.join(workspace, 'result.json');
    requireValue(fs.existsSync(saved) && fs.statSync(saved).size <= 64 * 1024, 'INVALID_RESULT');
    try { return this.result(job, workspace, JSON.parse(fs.readFileSync(saved, 'utf8'))); }
    catch (e) { if (e instanceof AgentError) throw e; throw new AgentError('INVALID_RESULT'); }
  }
  async render(job: FrozenJob, workspace: string, signal: AbortSignal, progress: (p: Progress) => void) {
    const enhanced = job.schema_version === 2 || job.schema_version === 3;
    if (fs.existsSync(workspace)) {
      if (enhanced && !fs.existsSync(path.join(workspace, 'result.json'))) throw new AgentError('RENDER_FAILED');
      return this.savedResult(job, workspace);
    }
    const inputPath = `${workspace}.input.json`;
    atomicWriteFile(inputPath, JSON.stringify(job));
    requireValue(digest(JSON.parse(fs.readFileSync(inputPath, 'utf8'))) === digest(job), 'INVALID_INPUT');
    // Renderer owns exclusive creation of <job_id>/<attempt_uuid>.
    const manifest = enhanced ? this.config.v2AssetManifest : this.config.assetManifest;
    let lastProgress = -1;
    const output = await marketingProcess({ executable: this.config.executable,
      args: [...this.config.args, '--input', inputPath,
        ...(manifest ? ['--asset-manifest', manifest] : []),
        '--workspace', workspace, '--attempt-id', path.basename(workspace), '--timeout-ms', String(this.config.timeoutMs)],
      // Let the renderer perform its own bounded cancellation/cleanup first.
      cwd: this.config.checkout, timeoutMs: this.config.timeoutMs + 15_000, signal, log: `${workspace}.stderr.log`,
      onLine: line => {
        const event = JSON.parse(line);
        if (event.event !== 'progress') return;
        const correlated = this.correlated(job, workspace, event);
        if (enhanced) {
          requireValue(correlated && Number.isInteger(event.progress) && event.progress >= lastProgress
            && event.progress >= 0 && event.progress <= 100, 'INVALID_RESULT');
          lastProgress = event.progress;
        }
        if (correlated && typeof event.progress === 'number' && Number.isFinite(event.progress))
          progress({ stage: 'rendering', progress: Math.min(85, Math.max(0, Math.floor(event.progress * 0.85))) });
      } });
    try {
      const events = output.trim().split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
      const results = events.filter(event => event.event === 'result');
      requireValue(results.length === 1 && events.at(-1) === results[0]
        && events.every(event => ['progress', 'result'].includes(event.event)
          && this.correlated(job, workspace, event)), 'INVALID_RESULT');
      const result = this.result(job, workspace, results[0]);
      requireValue(digest(results[0]) === digest(JSON.parse(fs.readFileSync(path.join(workspace, 'result.json'), 'utf8'))), 'INVALID_RESULT');
      requireValue(digest(result) === digest(this.savedResult(job, workspace)), 'INVALID_RESULT');
      return result;
    }
    catch (e) { if (e instanceof AgentError) throw e; throw new AgentError('INVALID_RESULT'); }
  }
  async verify(job: FrozenJob, workspace: string, value: unknown, signal: AbortSignal) {
    const enhanced = job.schema_version === 2 || job.schema_version === 3;
    requireValue(digest(value) === digest(this.savedResult(job, workspace)), 'INVALID_RESULT');
    const input = JSON.parse(fs.readFileSync(path.join(workspace, 'input.json'), 'utf8'));
    const provenance = JSON.parse(fs.readFileSync(path.join(workspace, 'provenance.json'), 'utf8'));
    requireValue(digest(input) === digest(job) && provenance.contract_version === MARKETING_CONTRACT
      && provenance.snapshot_sha256 === digest(job), 'INVALID_INPUT');
    const verified = resultFile(workspace, value, job);
    requireValue(await fileHash(verified.file) === verified.result.sha256, 'MEDIA_INVALID');
    const output = await marketingProcess({ executable: this.config.ffprobe, args: ['-v', 'error', ...(enhanced ? ['-count_frames'] : []),
      '-show_streams', '-show_format', '-of', 'json', verified.file], cwd: workspace,
      timeoutMs: enhanced ? 120_000 : 30_000, signal });
    let probe: unknown;
    try { probe = JSON.parse(output); } catch { throw new AgentError('MEDIA_INVALID'); }
    validateMediaProbe(probe, job.video_type, job.schema_version);
    const p = probe as any; const v = p.streams.find((s: any) => s.codec_type === 'video');
    const audio = p.streams.find((s: any) => s.codec_type === 'audio');
    const [numerator, denominator] = String(v.avg_frame_rate).split('/').map(Number);
    requireValue((enhanced
      ? verified.result.duration_seconds === Number(p.format.duration) && verified.result.fps === numerator / denominator
      : Math.abs(Number(p.format.duration) - verified.result.duration_seconds) <= 0.001)
      && verified.result.audio_codec === (audio?.codec_name ?? null)
      && verified.result.frames === Number(enhanced ? v.nb_read_frames : v.nb_frames), 'MEDIA_INVALID');
    return verified;
  }
}

export function rendererFailure(code: unknown): string {
  if (typeof code !== 'string') return 'RENDER_FAILED';
  if (failureCodes.has(code)) return code;
  if (code === 'PROCESS_CLEANUP_FAILED') return 'PROCESS_ISOLATION_REQUIRED';
  if (code === 'INVALID_MEDIA' || code === 'OUTPUT_TOO_LARGE') return 'MEDIA_INVALID';
  if (code === 'RENDER_INTERRUPTED') return 'RENDER_FAILED';
  if (code === 'UNKNOWN_ASSET' || code === 'UNKNOWN_CONTENT' || code === 'ASSET_MISSING') return 'ASSET_NOT_FOUND';
  if (/^(ASSET_|CONTENT_)/.test(code)) return 'ASSET_MISMATCH';
  if (/^(INVALID_|UNSAFE_|UNSUPPORTED_|WORKSPACE_)/.test(code)) return 'INVALID_INPUT';
  if (code === 'DEPENDENCY_MISSING' || code === 'LOCAL_IO_ERROR' || code === 'MEDIA_PROBE_FAILED') return 'RENDER_START_FAILED';
  return 'RENDER_FAILED';
}

export function validateMediaProbe(probe: any, type: 'guess_song' | 'artist_quiz', schema: 1 | 2 | 3 = 1) {
  const enhanced = schema === 2 || schema === 3;
  const spec = enhanced ? V2_OUTPUT : OUTPUT;
  requireValue(Array.isArray(probe?.streams), 'MEDIA_INVALID');
  const videos = probe.streams.filter((s: any) => s?.codec_type === 'video');
  const audio = probe.streams.filter((s: any) => s?.codec_type === 'audio');
  const v = videos[0];
  const validRate = (rate: unknown) => {
    if (typeof rate !== 'string' || !/^\d+\/\d+$/.test(rate)) return false;
    const [n, d] = rate.split('/').map(Number); return d > 0 && Math.abs(n / d - 30) < 0.001;
  };
  requireValue(videos.length === 1 && v.codec_name === 'h264' && v.pix_fmt === 'yuv420p' && v.width === 1080 && v.height === 1920
    && validRate(v.avg_frame_rate) && validRate(v.r_frame_rate)
    && Number(enhanced ? v.nb_read_frames : v.nb_frames) === spec.frames
    && Math.abs(Number(v.duration) - spec.duration_seconds) <= 1 / 30 + (schema === 1 ? 0.001 : 0)
    && String(probe.format?.format_name).split(',').includes('mp4') && Math.abs(Number(probe.format?.duration) - spec.duration_seconds) <= 0.1
    && (type === 'guess_song' ? audio.length === 1 && audio[0].codec_name === 'aac' : audio.length === 0), 'MEDIA_INVALID');
}
