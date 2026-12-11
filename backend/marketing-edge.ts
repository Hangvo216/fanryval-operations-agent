import fs from 'node:fs';
import { Readable } from 'node:stream';
import { AgentError, requireValue } from './config.ts';
import { MARKETING_CONTRACT, MAX_V1_OUTPUT_BYTES, objectKey, record, V2_CAPABILITY } from './marketing-contract.ts';
import type { Claim, ClaimMedia, Progress, WorkerCapability } from './marketing-contract.ts';

import { fence } from './marketing-control.ts';
import type { ControlPlane, Inspection } from './marketing-control.ts';

// Canonical authenticated worker gateway. No Supabase service-role fallback,
// arbitrary URL from job input, direct table writes, or upload URL redirects.
export class HttpMarketingControl implements ControlPlane {
  readonly base: string;
  readonly token: string;
  readonly workerId: string;
  private readonly capabilities: readonly WorkerCapability[];
  constructor(base: string, token: string, workerId: string, capabilities: boolean | readonly WorkerCapability[] = false) {
    const u = URL.parse(base);
    requireValue(u && !u.username && !u.password && !u.search && !u.hash
      && (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))), 'INVALID_MARKETING_ORIGIN');
    requireValue(/^[A-Za-z0-9_-]{1,128}$/.test(workerId), 'INVALID_WORKER_ID');
    requireValue(token.length >= 16 && token.length <= 4096 && !/[\s\x00-\x1f]/.test(token) && !token.startsWith('sb_secret_'), 'SCOPED_WORKER_CREDENTIAL_REQUIRED');
    requireValue(token.split('.').length !== 3, 'SCOPED_WORKER_CREDENTIAL_REQUIRED');
    this.base = u.href.replace(/\/$/, ''); this.token = token; this.workerId = workerId;
    this.capabilities = Array.isArray(capabilities) ? [...capabilities] : capabilities ? [V2_CAPABILITY] : [];
  }
  async request(action: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let response: Response;
    const combined = AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]);
    const headers: Record<string, string> = { authorization: `Bearer ${this.token}`, 'x-marketing-contract': MARKETING_CONTRACT,
      'content-type': 'application/json' };
    try {
      response = await fetch(`${this.base}/${action}`, { method: 'POST', headers, redirect: 'error', signal: combined,
        body: JSON.stringify(body) });
    } catch { throw new AgentError(signal?.aborted ? 'LEASE_LOST' : 'CONNECTIVITY'); }
    if ([401, 403].includes(response.status)) { await response.body?.cancel(); throw new AgentError('WORKER_UNAUTHORIZED'); }
    if (response.status >= 500 || response.status === 429) { await response.body?.cancel(); throw new AgentError('CONNECTIVITY'); }
    try {
      const reader = response.body!.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break;
        size += value.length; if (size > 128 * 1024) { await reader.cancel(); throw new AgentError('PROTOCOL_ERROR'); } chunks.push(value); }
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8')); record(value);
      requireValue(value.contract_version === MARKETING_CONTRACT, 'PROTOCOL_ERROR');
      if (!response.ok) {
        if (value.error === 'CHECKSUM_MISMATCH' || value.error === 'OBJECT_CONFLICT') throw new AgentError('MEDIA_INVALID');
        if (value.error === 'OBJECT_NOT_FOUND') throw new AgentError('CONNECTIVITY');
        const code = String(value.error);
        throw new AgentError(['LEASE_LOST', 'INVALID_INPUT', 'MEDIA_INVALID'].includes(code) ? code : 'PROTOCOL_ERROR');
      }
      return value;
    } catch (e) { if (e instanceof AgentError) throw e; throw new AgentError('PROTOCOL_ERROR'); }
  }
  async health(signal?: AbortSignal) {
    const r = await this.request('health', { worker_id: this.workerId }, signal);
    requireValue(Number.isSafeInteger(r.queued) && Number(r.queued) >= 0 && Number.isSafeInteger(r.running) && Number(r.running) >= 0
      && typeof r.observed_at === 'string' && Number.isFinite(Date.parse(r.observed_at)), 'PROTOCOL_ERROR');
    return { queued: Number(r.queued), running: Number(r.running), observed_at: r.observed_at as string };
  }
  async claim(requestId: string, signal?: AbortSignal) {
    const r = await this.request('claim', { worker_id: this.workerId, claim_request_id: requestId, max_attempts: 3, lease_seconds: 60,
      ...(this.capabilities.length > 0 ? { capabilities: this.capabilities } : {}) }, signal);
    requireValue(Object.hasOwn(r, 'claim'), 'PROTOCOL_ERROR'); return r.claim as Claim | null;
  }
  async inspect(requestId: string, signal?: AbortSignal): Promise<Inspection> {
    const r = await this.request('inspect', { worker_id: this.workerId, claim_request_id: requestId }, signal);
    requireValue(['active', 'absent', 'lost', 'succeeded'].includes(String(r.status)), 'PROTOCOL_ERROR');
    return r.status === 'active' ? { status: 'active', claim: r.claim as Claim } : { status: r.status as 'absent' | 'lost' | 'succeeded' };
  }
  async heartbeat(c: Claim, progress: Progress, signal?: AbortSignal) {
    const r = await this.request('heartbeat', { ...fence(c), ...progress }, signal);
    requireValue(typeof r.lease_expires_at === 'string' && Number.isFinite(Date.parse(r.lease_expires_at)), 'PROTOCOL_ERROR');
    return r.lease_expires_at as string;
  }
  async upload(c: Claim, key: string, file: string, media: ClaimMedia, signal?: AbortSignal) {
    requireValue(key === objectKey(c), 'INVALID_INPUT');
    requireValue(media.file_size > 0 && media.file_size <= MAX_V1_OUTPUT_BYTES && fs.statSync(file).size === media.file_size, 'MEDIA_INVALID');
    const r = await this.request('upload', { ...fence(c), worker_id: this.workerId, object_key: key, media }, signal);
    requireValue(r.upload_mode === 'signed_storage_put' && r.object_key === key && r.sha256 === media.sha256
      && r.max_bytes === MAX_V1_OUTPUT_BYTES, 'PROTOCOL_ERROR');
    if (r.status === 'already_uploaded') return;
    requireValue(r.status === 'upload_granted' && r.upload_method === 'PUT' && typeof r.upload_url === 'string', 'PROTOCOL_ERROR');
    const url = URL.parse(r.upload_url as string);
    requireValue(url && url.origin === new URL(this.base).origin && !url.username && !url.password && !url.hash
      && decodeURIComponent(url.pathname) === `/storage/v1/object/upload/sign/marketing-videos/${key}`, 'PROTOCOL_ERROR');
    record(r.upload_headers, ['content-type', 'x-upsert']);
    requireValue(r.upload_headers['content-type'] === 'video/mp4' && r.upload_headers['x-upsert'] === 'false', 'PROTOCOL_ERROR');
    requireValue(!signal?.aborted && Date.parse(c.lease_expires_at) > Date.now(), 'LEASE_LOST');
    const stream = fs.createReadStream(file);
    try {
      const response = await fetch(url!, { method: 'PUT', redirect: 'error',
        headers: { ...r.upload_headers as Record<string, string>, 'content-length': String(media.file_size) },
        body: Readable.toWeb(stream) as ReadableStream, duplex: 'half',
        signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]) } as RequestInit);
      await response.body?.cancel();
      // A failed/lost PUT is reconciled through inspect + create-or-verify authorization.
      if (!response.ok) throw new AgentError('CONNECTIVITY');
    } catch { throw new AgentError(signal?.aborted ? 'LEASE_LOST' : 'CONNECTIVITY'); }
    finally { stream.destroy(); }
  }
  async finalize(c: Claim, key: string, media: ClaimMedia, signal?: AbortSignal) {
    const r = await this.request('finalize', { ...fence(c),
      ...(media.schema_version === 2 || media.schema_version === 3 ? { worker_id: this.workerId } : {}),
      object_key: key, media }, signal);
    requireValue(r.status === 'succeeded' && r.object_key === key, 'PROTOCOL_ERROR');
  }
  async fail(c: Claim, code: string, retryAfter: number | null, signal?: AbortSignal) {
    const r = await this.request('fail', { ...fence(c), code, message: code, retry_after_seconds: retryAfter }, signal);
    requireValue(r.status === (retryAfter === null ? 'failed' : 'queued'), 'PROTOCOL_ERROR');
  }
  async cleanup(c: Claim, key: string, signal?: AbortSignal) {
    const r = await this.request('cleanup', { ...fence(c), object_key: key }, signal);
    requireValue(r.status === 'deleted' || r.status === 'retained', 'PROTOCOL_ERROR');
  }
}
