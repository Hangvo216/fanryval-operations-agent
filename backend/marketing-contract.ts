import { createHash } from 'node:crypto';
import { AgentError, requireValue } from './config.ts';

// Canonical owner: music-history/docs/marketing/canonical-contract-v1.md.
export const MARKETING_CONTRACT = 'fanryval-marketing-worker-v1';
export const MAX_V1_OUTPUT_BYTES = 20 * 1024 * 1024;
export const TEMPLATE = 'fanryval-marketing-v1.0.0';
export const OUTPUT = { width: 1080, height: 1920, fps: 30, duration_seconds: 22, frames: 660 } as const;
export const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const stableId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const sha256 = /^[a-f0-9]{64}$/;
export type AssetRef = { id: string; version: string; sha256: string };
export type Song = { song_id: string; clip_id: string; clip_version: string; difficulty: string; answer: string; audio: AssetRef };
export type Question = { question_id: string; question_version: string; difficulty: string; question: string; options: string[]; correct_option_index: number };
export interface FrozenJob {
  schema_version: 1; job_id: string; template_version: string; video_type: 'guess_song' | 'artist_quiz';
  artist: { id: string; display_name: string }; challenges: (Song | Question)[];
  hook: string; closing_cta: string; preset: string;
  assets: { portrait: AssetRef | null; background: AssetRef | null }; output: typeof OUTPUT; promotion_cleared: true;
}
export interface Claim { job_id: string; attempt: number; lease_token: string; lease_expires_at: string; input: FrozenJob }
export interface Media {
  width: number; height: number; fps: number; duration_seconds: number; file_size: number; sha256: string;
}
export interface RenderResult extends Media {
  status: 'succeeded'; schema_version: 1; renderer_version: string; output_path: string;
  job_id: string; attempt_id: string; frames: number; video_codec: string; pixel_format: string; audio_codec: string | null;
}
export interface Progress { stage: string; progress: number }

export function record(value: unknown, keys?: string[]): asserts value is Record<string, unknown> {
  requireValue(value !== null && typeof value === 'object' && !Array.isArray(value), 'INVALID_INPUT');
  if (keys) requireValue(Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)), 'INVALID_INPUT');
}
function text(v: unknown, max = 500): asserts v is string {
  requireValue(typeof v === 'string' && v.trim().length > 0 && v.length <= max
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v) && !/(?:https?:|file:|data:|ftp:)\/\//i.test(v), 'INVALID_INPUT');
}
function id(v: unknown) { requireValue(typeof v === 'string' && stableId.test(v), 'INVALID_INPUT'); }
function asset(v: unknown) {
  record(v, ['id', 'version', 'sha256']); id(v.id); id(v.version);
  requireValue(typeof v.sha256 === 'string' && sha256.test(v.sha256), 'INVALID_INPUT');
}
export function validateMarketingJob(raw: unknown): FrozenJob {
  requireValue(Buffer.byteLength(JSON.stringify(raw) ?? '') <= 64 * 1024, 'INVALID_INPUT');
  record(raw, ['schema_version', 'job_id', 'template_version', 'video_type', 'artist', 'challenges', 'hook', 'closing_cta', 'preset', 'assets', 'output', 'promotion_cleared']);
  requireValue(raw.schema_version === 1, 'UNSUPPORTED_SCHEMA');
  requireValue(raw.template_version === TEMPLATE, 'UNSUPPORTED_TEMPLATE');
  requireValue(typeof raw.job_id === 'string' && uuid.test(raw.job_id), 'INVALID_INPUT');
  requireValue(raw.video_type === 'guess_song' || raw.video_type === 'artist_quiz', 'INVALID_INPUT');
  requireValue(raw.promotion_cleared === true, 'RIGHTS_NOT_CLEARED');
  requireValue(['side-fade', 'editorial-card', 'full-bleed', 'minimal'].includes(String(raw.preset)), 'INVALID_INPUT');
  record(raw.artist, ['id', 'display_name']); id(raw.artist.id); text(raw.artist.display_name, 200);
  text(raw.hook); text(raw.closing_cta);
  record(raw.output, Object.keys(OUTPUT));
  requireValue(Object.entries(OUTPUT).every(([k, v]) => (raw.output as Record<string, unknown>)[k] === v), 'INVALID_OUTPUT_SPEC');
  record(raw.assets, ['portrait', 'background']);
  for (const ref of Object.values(raw.assets)) if (ref !== null) asset(ref);
  requireValue(Array.isArray(raw.challenges) && raw.challenges.length === 3, 'INVALID_INPUT');
  const seen = new Set();
  for (const c of raw.challenges) {
    if (raw.video_type === 'guess_song') {
      record(c, ['song_id', 'clip_id', 'clip_version', 'difficulty', 'answer', 'audio']);
      id(c.song_id); id(c.clip_id); id(c.clip_version); text(c.difficulty, 80); text(c.answer, 300); asset(c.audio);
      const ref = c.audio as AssetRef;
      requireValue(ref.id === c.clip_id && ref.version === c.clip_version && !seen.has(c.song_id), 'INVALID_INPUT'); seen.add(c.song_id);
    } else {
      record(c, ['question_id', 'question_version', 'difficulty', 'question', 'options', 'correct_option_index']);
      id(c.question_id); id(c.question_version); text(c.difficulty, 80); text(c.question);
      requireValue(Array.isArray(c.options) && c.options.length === 4, 'INVALID_INPUT');
      c.options.forEach(o => text(o, 300));
      requireValue(new Set(c.options.map(o => o.trim())).size === 4 && Number.isInteger(c.correct_option_index)
        && Number(c.correct_option_index) >= 0 && Number(c.correct_option_index) < 4 && !seen.has(c.question_id), 'INVALID_INPUT'); seen.add(c.question_id);
    }
  }
  return structuredClone(raw) as unknown as FrozenJob;
}
export function validateClaim(raw: unknown): Claim {
  record(raw, ['job_id', 'attempt', 'lease_token', 'lease_expires_at', 'input']);
  requireValue(typeof raw.job_id === 'string' && uuid.test(raw.job_id) && Number.isSafeInteger(raw.attempt)
    && Number(raw.attempt) >= 1 && Number(raw.attempt) <= 3 && typeof raw.lease_token === 'string'
    && /^[A-Za-z0-9_-]{16,256}$/.test(raw.lease_token) && typeof raw.lease_expires_at === 'string'
    && Number.isFinite(Date.parse(raw.lease_expires_at)), 'INVALID_CLAIM');
  // Validate content after journaling the envelope, so invalid jobs can be failed with fencing.
  return structuredClone(raw) as unknown as Claim;
}
export function canonicalJSON(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonicalJSON((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
export function digest(v: unknown) { return createHash('sha256').update(canonicalJSON(v)).digest('hex'); }
// SQL hashes the raw UTF-8 token, not its JSON string representation.
export function objectKey(c: Claim) { return `${c.job_id}/${c.attempt}-${createHash('sha256').update(c.lease_token).digest('hex').slice(0, 24)}/video.mp4`; }
export const retryableCodes = new Set(['CONNECTIVITY', 'RENDER_BUSY', 'RENDER_FAILED', 'RENDER_TIMEOUT', 'RENDER_START_FAILED']);
export const failureCodes = new Set([...retryableCodes, 'INVALID_INPUT', 'UNSUPPORTED_SCHEMA', 'UNSUPPORTED_TEMPLATE',
  'RIGHTS_NOT_CLEARED', 'INVALID_OUTPUT_SPEC', 'ASSET_NOT_FOUND', 'ASSET_MISMATCH', 'ASSET_NOT_CLEARED',
  'INVALID_RESULT', 'MEDIA_INVALID', 'LEASE_LOST', 'WORKER_UNAUTHORIZED', 'PROTOCOL_ERROR', 'PROCESS_ISOLATION_REQUIRED', 'STOPPED']);
export function failureCode(e: unknown) { return e instanceof AgentError && failureCodes.has(e.code) ? e.code : 'RENDER_FAILED'; }
export function retryDelay(attempt: number) { return Math.min(300, 15 * 2 ** Math.max(0, attempt - 1)); }
