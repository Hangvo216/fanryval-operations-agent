import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWriteFile } from './checkpoint.ts';
import { localTimestamp } from './week.ts';
import { AgentError, isWithin, projectRoot, requireValue, resolvePhysical, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';
import { digest, failureCode, objectKey, retryableCodes, retryDelay, uuid, validateClaim, validateMarketingJob } from './marketing-contract.ts';
import type { Claim, Media, Progress, RenderResult } from './marketing-contract.ts';
import { HttpMarketingControl } from './marketing-control.ts';
import type { ControlPlane } from './marketing-control.ts';
import { LocalMarketingRenderer } from './marketing-process.ts';
import type { Renderer } from './marketing-process.ts';
import { reportStage } from './run-report.ts';

interface Journal { scope: string; request_id: string; render_attempt_id?: string; claim?: Claim; result?: RenderResult; failure?: { code: string; retry: number | null }; phase: string }
export interface MarketingStatus {
  state: string; connected: boolean | null; observedAt: string; lastHeartbeat: string | null; lastSuccess: string | null;
  durationMs: number; rendererVersion: string | null;
  queueHealth: { queued: number; running: number; observed_at: string } | null;
  jobId: string | null; attempt: number | null; stage: string | null; progress: number | null; code: string | null;
}
export interface MarketingOptions {
  config: AgentConfig; root?: string; control?: ControlPlane; renderer?: Renderer;
  signal?: AbortSignal; heartbeatMs?: number;
}
function paths(config: AgentConfig, root = projectRoot) {
  const p = storagePaths(config, root);
  const state = resolvePhysical(path.join(p.stateDirectory, 'marketing_agent'));
  const logs = resolvePhysical(path.join(p.logDirectory, 'marketing_agent'));
  requireValue(isWithin(p.stateDirectory, state) && isWithin(p.logDirectory, logs), 'UNSAFE_STORAGE_PATH');
  return { state, logs, lock: path.join(state, 'worker.lock'), journal: path.join(state, 'journal.json'),
    status: path.join(state, 'status.json'), stop: path.join(state, 'stop.request') };
}
function save(file: string, value: unknown) { atomicWriteFile(file, `${JSON.stringify(value, null, 2)}\n`); }
function read<T>(file: string): T | null {
  if (!fs.existsSync(file)) return null;
  requireValue(fs.statSync(file).size <= 256 * 1024, 'INVALID_MARKETING_STATE');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { throw new AgentError('INVALID_MARKETING_STATE'); }
}
export function marketingStatus(config: AgentConfig, root = projectRoot) {
  const p = paths(config, root);
  const status = read<MarketingStatus>(p.status);
  // Never present persisted activity as proof of process liveness.
  return { status: status ?? { state: 'not-started', connected: null, queueHealth: null, lastHeartbeat: null, lastSuccess: null },
    lockPresent: fs.existsSync(p.lock), stopRequested: fs.existsSync(p.stop), liveness: 'unverified' };
}
export function stopMarketing(config: AgentConfig, root = projectRoot) {
  save(paths(config, root).stop, { requestedAt: localTimestamp() });
  return { status: 'stop-requested', behavior: 'Finish the active attempt, then stop polling.' };
}

/** Local readiness preview. It observes metadata and never contacts the worker gateway. */
export function previewMarketing(config: AgentConfig, root = projectRoot) {
  const settings = config.marketing;
  requireValue(settings?.enabled && settings.baseUrl, 'MARKETING_INTEGRATION_DISABLED');
  requireValue(['localhost', '127.0.0.1', '[::1]'].includes(new URL(settings.baseUrl).hostname), 'MARKETING_LOCAL_ORIGIN_REQUIRED');
  new HttpMarketingControl(settings.baseUrl, process.env.MARKETING_WORKER_TOKEN ?? '', settings.workerId);
  const renderer = settings.renderer;
  const entries = renderer.args.filter(arg => !arg.startsWith('-') && /\.(?:ts|mjs|js)$/.test(arg));
  const files = [renderer.executable, renderer.assetManifest, ...entries.map(arg => path.resolve(renderer.checkout, arg)),
    ...(path.isAbsolute(renderer.ffprobe) ? [renderer.ffprobe] : [])];
  requireValue(fs.statSync(renderer.checkout, { throwIfNoEntry: false })?.isDirectory()
    && files.every(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile()), 'MARKETING_RENDERER_NOT_READY');
  const p = paths(config, root);
  return { state: 'preview-ready', pendingRecovery: fs.existsSync(p.journal), workerLockPresent: fs.existsSync(p.lock),
    stopRequested: fs.existsSync(p.stop), configuredFilesFound: files.length };
}
function mediaOf(r: RenderResult): Media {
  return { width: r.width, height: r.height, fps: r.fps, duration_seconds: r.duration_seconds, file_size: r.file_size, sha256: r.sha256 };
}

export async function runMarketing(o: MarketingOptions): Promise<MarketingStatus> {
  const p = paths(o.config, o.root);
  fs.mkdirSync(p.state, { recursive: true }); fs.mkdirSync(p.logs, { recursive: true });
  // Do not reclaim by age or PID: renderer descendants may outlive the worker.
  try { fs.mkdirSync(p.lock); } catch (e: any) { if (e.code === 'EEXIST') throw new AgentError('MARKETING_WORKER_LOCKED'); throw e; }
  save(path.join(p.lock, 'owner.json'), { pid: process.pid, startedAt: localTimestamp() });
  let retainLock = false;
  const scope = digest(o.config.marketing ?? 'injected-contract-fixture');
  let journal = read<Journal>(p.journal);
  const previous = read<MarketingStatus>(p.status);
  const started = Date.now();
  const s: MarketingStatus = { state: 'polling', connected: null, observedAt: localTimestamp(),
    lastHeartbeat: previous?.lastHeartbeat ?? null, lastSuccess: previous?.lastSuccess ?? null,
    queueHealth: null, jobId: null, attempt: null, stage: null, progress: null, code: null,
    durationMs: 0, rendererVersion: null };
  const emit = (state = s.state) => {
    reportStage(s.stage ?? state);
    s.state = state; s.observedAt = localTimestamp(); s.durationMs = Date.now() - started; save(p.status, s);
    // Strict projection: no claim tokens, snapshots, answer keys or upstream text.
    fs.appendFileSync(path.join(p.logs, 'events.jsonl'), `${JSON.stringify(s)}\n`, { mode: 0o600 });
  };
  const clearJournal = () => { fs.rmSync(p.journal, { force: true }); journal = null; };
  const workspaceFor = (c: Claim) => {
    requireValue(journal?.render_attempt_id && uuid.test(journal.render_attempt_id), 'INVALID_MARKETING_STATE');
    const intended = path.join(p.state, 'attempts', c.job_id, journal.render_attempt_id);
    const workspace = resolvePhysical(intended);
    requireValue(workspace === intended && workspace !== p.state && isWithin(p.state, workspace), 'UNSAFE_STORAGE_PATH');
    for (const ext of ['.input.json', '.stderr.log']) requireValue(resolvePhysical(`${workspace}${ext}`) === `${workspace}${ext}`, 'UNSAFE_STORAGE_PATH');
    return workspace;
  };
  const cleanLocal = (c: Claim) => {
    const workspace = workspaceFor(c);
    // Only a fully resolved, contained attempt directory can be removed.
    if (fs.existsSync(workspace)) fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(`${workspace}.input.json`, { force: true });
    fs.rmSync(`${workspace}.stderr.log`, { force: true });
  };
  try {
    if (fs.existsSync(p.stop) || o.signal?.aborted) { emit('stopped'); return s; }
    let control = o.control; let renderer = o.renderer;
    if (!control || !renderer) {
      const cfg = o.config.marketing;
      requireValue(cfg?.enabled && cfg.baseUrl, 'MARKETING_INTEGRATION_DISABLED');
      control ??= new HttpMarketingControl(cfg.baseUrl, process.env.MARKETING_WORKER_TOKEN ?? '', cfg.workerId);
      renderer ??= new LocalMarketingRenderer(cfg.renderer);
    }
    const cp = control; const render = renderer;
    requireValue(!journal || journal.scope === scope, 'MARKETING_RECOVERY_SCOPE_CHANGED');
    s.queueHealth = await cp.health(o.signal); s.connected = true;
    if (journal) {
      requireValue(typeof journal.request_id === 'string' && uuid.test(journal.request_id), 'INVALID_MARKETING_STATE');
      const remote = await cp.inspect(journal.request_id, o.signal);
      if (remote.status === 'succeeded') {
        if (journal.claim) {
          const c = validateClaim(journal.claim); s.jobId = c.job_id; s.attempt = c.attempt; cleanLocal(c);
        }
        s.rendererVersion = journal.result?.renderer_version ?? null; s.progress = 100; s.stage = 'complete';
        s.lastSuccess = localTimestamp(); clearJournal(); emit('succeeded'); return s;
      }
      if (remote.status === 'lost' || remote.status === 'absent') {
        if (journal.claim) {
          const c = validateClaim(journal.claim);
          await cp.cleanup(c, objectKey(c), o.signal); cleanLocal(c);
        }
        clearJournal(); emit('reconciled'); return s;
      }
      requireValue(remote.status === 'active', 'PROTOCOL_ERROR');
      const c = validateClaim(remote.claim);
      if (journal.claim) requireValue(c.job_id === journal.claim.job_id && c.attempt === journal.claim.attempt
        && c.lease_token === journal.claim.lease_token && digest(c.input) === digest(journal.claim.input), 'PROTOCOL_ERROR');
      journal.claim = c; save(p.journal, journal);
    } else {
      journal = { scope, request_id: randomUUID(), render_attempt_id: randomUUID(), phase: 'claiming' }; save(p.journal, journal);
      const claim = await cp.claim(journal.request_id, o.signal);
      if (claim === null) { clearJournal(); emit('idle'); return s; }
      journal.claim = validateClaim(claim); journal.phase = 'claimed'; save(p.journal, journal);
    }
    const j = journal;
    requireValue(j?.claim, 'INVALID_CLAIM');
    const c = j.claim;
    s.jobId = c.job_id; s.attempt = c.attempt; s.stage = 'validating';
    s.progress = previous?.jobId === c.job_id && previous.attempt === c.attempt && typeof previous.progress === 'number'
      ? Math.min(98, Math.max(0, previous.progress)) : 0;
    emit('running');
    const controller = new AbortController();
    const signal = o.signal ? AbortSignal.any([controller.signal, o.signal]) : controller.signal;
    let leaseDeadline = Date.parse(c.lease_expires_at);
    let leaseTimer: ReturnType<typeof setTimeout>;
    let beatTimer: ReturnType<typeof setTimeout> | undefined;
    let beating: Promise<void> = Promise.resolve(); let closed = false;
    const armDeadline = () => {
      clearTimeout(leaseTimer);
      if (leaseDeadline <= Date.now()) controller.abort();
      else leaseTimer = setTimeout(() => controller.abort(), leaseDeadline - Date.now());
    };
    armDeadline();
    const check = () => { if (signal.aborted || Date.now() >= leaseDeadline) throw new AgentError('LEASE_LOST'); };
    const beat = async () => {
      check(); const expiry = await cp.heartbeat(c, { stage: s.stage ?? 'validating', progress: s.progress ?? 0 }, signal);
      requireValue(Number.isFinite(Date.parse(expiry)) && Date.parse(expiry) > Date.now(), 'LEASE_LOST');
      if (closed) return;
      c.lease_expires_at = expiry; leaseDeadline = Date.parse(expiry); armDeadline();
      s.lastHeartbeat = localTimestamp(); emit();
    };
    const scheduleBeat = () => {
      beatTimer = setTimeout(() => {
        beating = beat().catch(() => { controller.abort(); }).finally(() => { if (!closed && !signal.aborted) scheduleBeat(); });
      }, o.heartbeatMs ?? 10_000);
    };
    let workspace: string | undefined;
    try {
      await beat(); scheduleBeat();
      workspace = workspaceFor(c);
      if (j.failure) {
        await cp.fail(c, j.failure.code, j.failure.retry, signal); s.code = j.failure.code;
        clearJournal(); emit('failed'); return s;
      }
      const job = validateMarketingJob(c.input);
      requireValue(job.job_id === c.job_id, 'INVALID_INPUT');
      fs.mkdirSync(path.dirname(workspace), { recursive: true });
      if (!j.result) {
        j.phase = 'rendering'; save(p.journal, j); s.stage = 'rendering'; emit();
        j.result = await render.render(job, workspace, signal, progress => {
          if (signal.aborted) return;
          s.progress = Math.max(s.progress ?? 0, Math.min(85, Math.max(0, progress.progress))); emit();
        });
        check(); j.phase = 'verifying'; save(p.journal, j);
      }
      s.stage = 'verifying'; s.progress = Math.max(s.progress ?? 0, 87); emit();
      const verified = await render.verify(job, workspace, j.result, signal); check();
      s.rendererVersion = verified.result.renderer_version;
      j.result = verified.result; j.phase = 'uploading'; save(p.journal, j);
      const key = objectKey(c); const media = mediaOf(verified.result);
      s.stage = 'uploading'; s.progress = Math.max(s.progress ?? 0, 90); emit();
      // Idempotent create-or-verify by key+checksum; never overwrite an object.
      await cp.upload(c, key, verified.file, media, signal); check();
      j.phase = 'finalizing'; save(p.journal, j); s.stage = 'finalizing'; s.progress = Math.max(s.progress ?? 0, 98); emit();
      await cp.finalize(c, key, media, signal);
      // A lost acknowledgement is reconciled by inspect before the next action.
      s.lastSuccess = localTimestamp(); s.progress = 100; s.stage = 'complete';
      clearJournal(); emit('succeeded');
      return s;
    } catch (e) {
      const code = signal.aborted ? 'LEASE_LOST' : failureCode(e); s.code = code;
      if (e instanceof AgentError && e.code === 'PROCESS_ISOLATION_REQUIRED') { retainLock = true; s.code = 'PROCESS_ISOLATION_REQUIRED'; }
      // Keep a verified artifact on ambiguous upload/finalization or lease loss.
      // Remote inspect determines ownership before any retry or deletion.
      if (signal.aborted || retainLock || code === 'LEASE_LOST' || code === 'WORKER_UNAUTHORIZED'
        || ['uploading', 'finalizing'].includes(j.phase) && ['CONNECTIVITY', 'PROTOCOL_ERROR'].includes(code)) {
        emit('held'); return s;
      }
      j.failure = { code, retry: retryableCodes.has(code) && c.attempt < 3 ? retryDelay(c.attempt) : null };
      j.phase = 'failing'; save(p.journal, j);
      try { await cp.fail(c, code, j.failure.retry, signal); clearJournal(); emit('failed'); }
      catch { emit('held'); }
      return s;
    } finally {
      closed = true; clearTimeout(leaseTimer!); clearTimeout(beatTimer); await beating;
      if (workspace) {
        // Preserve bounded worker diagnostics outside the disposable workspace.
        for (const [name, log] of [['diagnostics', path.join(workspace, 'diagnostics.log')], ['stderr', `${workspace}.stderr.log`]]) {
          if (!fs.existsSync(log)) continue;
          const fd = fs.openSync(log, 'r');
          try {
            const size = fs.fstatSync(fd).size; const bytes = Buffer.alloc(Math.min(256 * 1024, size));
            fs.readSync(fd, bytes, 0, bytes.length, Math.max(0, size - bytes.length));
            fs.writeFileSync(path.join(p.logs, `${c.job_id}-${c.attempt}-${name}.log`), bytes, { mode: 0o600 });
          } finally { fs.closeSync(fd); }
        }
        if (!journal && !retainLock) {
          // The renderer attempt ID was validated before processing.
          const physical = resolvePhysical(workspace);
          if (physical === workspace && physical !== p.state && isWithin(p.state, physical)) fs.rmSync(workspace, { recursive: true, force: true });
          fs.rmSync(`${workspace}.input.json`, { force: true });
          fs.rmSync(`${workspace}.stderr.log`, { force: true });
        }
      }
    }
  } catch (e) {
    s.code = e instanceof AgentError ? e.code : 'LOCAL_OPERATION_FAILED';
    s.connected = s.code === 'CONNECTIVITY' ? false : s.connected; emit('held'); return s;
  } finally { if (!retainLock) fs.rmSync(p.lock, { recursive: true, force: true }); }
}

export async function watchMarketing(o: MarketingOptions, execute = () => runMarketing(o)) {
  // Same foreground-watch convention as Pulse. One-shot and watch share a slot.
  const p = paths(o.config, o.root);
  requireValue(!fs.existsSync(p.lock), 'MARKETING_WORKER_LOCKED');
  fs.rmSync(p.stop, { force: true });
  while (!o.signal?.aborted && !fs.existsSync(p.stop)) {
    const result = await execute();
    if (['PROCESS_ISOLATION_REQUIRED', 'WORKER_UNAUTHORIZED', 'MARKETING_INTEGRATION_DISABLED',
      'SCOPED_WORKER_CREDENTIAL_REQUIRED', 'MARKETING_RECOVERY_SCOPE_CHANGED', 'INVALID_MARKETING_ORIGIN', 'INVALID_WORKER_ID'].includes(result.code ?? '')) break;
    if (result.state === 'succeeded' || result.state === 'failed' || result.state === 'reconciled') continue;
    try { await delay((o.config.marketing?.pollSeconds ?? 15) * 1000, undefined, { signal: o.signal }); }
    catch { break; }
  }
  return marketingStatus(o.config, o.root);
}
