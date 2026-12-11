import { createHash } from 'node:crypto';
import { AgentError, requireValue } from './config.ts';

// Canonical owner: music-history/docs/marketing/canonical-contract-v1.md.
export const MARKETING_CONTRACT = 'fanryval-marketing-worker-v1';
export const MAX_V1_OUTPUT_BYTES = 20 * 1024 * 1024;
export const TEMPLATE = 'fanryval-marketing-v1.0.0';
export const OUTPUT = { width: 1080, height: 1920, fps: 30, duration_seconds: 22, frames: 660 } as const;
export const V2_TEMPLATE = 'fanryval-marketing-guess-song-v2.0.0';
export const V2_CAPABILITY = { schema_version: 2, template_version: V2_TEMPLATE } as const;
export const V3_TEMPLATE = 'fanryval-marketing-guess-song-v3.0.0';
export const V3_CAPABILITY = { schema_version: 3, template_version: V3_TEMPLATE } as const;
export type WorkerCapability = typeof V2_CAPABILITY | typeof V3_CAPABILITY;
export const V2_OUTPUT = { ...OUTPUT, duration_seconds: 29, frames: 870 } as const;
const V2_TIMING = { hook_frames: 120, round_frames: 210, reveal_frames: [30, 30, 60], cta_frames: 120 };
const fontFiles = (prefix: string, weights: readonly number[]) =>
  weights.flatMap(w => ['vietnamese', 'latin-ext', 'latin'].map(subset => `${prefix}-${w}-${subset}.woff2`));
export const CURATED_FONTS = {
  'system-sans': { weights: [400, 700, 800, 900] as readonly number[], files: [] as readonly string[] },
  'be-vietnam-pro': { weights: [400, 500, 600, 700] as readonly number[], files: fontFiles('be-vietnam-pro', [400, 500, 600, 700]) },
  inter: { weights: [400, 500, 600, 700] as readonly number[], files: fontFiles('inter', [400, 500, 600, 700]) },
  oswald: { weights: [700] as readonly number[], files: fontFiles('oswald', [700]) },
} as const;
export const REQUIRED_V3_FONT_FILES: readonly string[] = Object.values(CURATED_FONTS).flatMap(font => font.files);
const TEXT_LAYER_SPECS = {
  hook_artist: { segment: 'hook', editable: false, sizeMin: 24, sizeMax: 96, maxLength: 200 },
  hook_text: { segment: 'hook', editable: false, sizeMin: 28, sizeMax: 140, maxLength: 500 },
  round_label: { segment: 'round', editable: true, sizeMin: 24, sizeMax: 80, maxLength: 80 },
  round_difficulty: { segment: 'round', editable: false, sizeMin: 22, sizeMax: 72, maxLength: 80 },
  round_prompt: { segment: 'round', editable: true, sizeMin: 28, sizeMax: 110, maxLength: 120 },
  round_options: { segment: 'round', editable: false, sizeMin: 22, sizeMax: 68, maxLength: 300 },
  round_countdown: { segment: 'round', editable: true, sizeMin: 20, sizeMax: 64, maxLength: 60 },
  cta_primary: { segment: 'cta', editable: false, sizeMin: 28, sizeMax: 130, maxLength: 500 },
  cta_game_label: { segment: 'cta', editable: true, sizeMin: 20, sizeMax: 72, maxLength: 120 },
  cta_brand_label: { segment: 'cta', editable: true, sizeMin: 20, sizeMax: 72, maxLength: 120 },
} as const;
export type TextLayerId = keyof typeof TEXT_LAYER_SPECS;
export type NormalizedPosition = { x: number; y: number };
export interface TextLayer {
  font_family: keyof typeof CURATED_FONTS; font_weight: number; font_size: number; color: string;
  text?: string; position?: NormalizedPosition | null; positions?: (NormalizedPosition | null)[];
}
export type TextLayers = Record<TextLayerId, TextLayer>;
export const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const stableId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const sha256 = /^[a-f0-9]{64}$/;
export type AssetRef = { id: string; version: string; sha256: string };
export type Song = { song_id: string; clip_id: string; clip_version: string; difficulty: string; answer: string; audio: AssetRef };
type SongV2 = Song & { options: { song_id: string; title: string }[]; correct_option_index: number };
export type Question = { question_id: string; question_version: string; difficulty: string; question: string; options: string[]; correct_option_index: number };
interface CommonJob {
  job_id: string;
  artist: { id: string; display_name: string };
  hook: string; closing_cta: string; preset: string;
  assets: { portrait: AssetRef | null; background: AssetRef | null }; promotion_cleared: true;
}
export type FrozenJob = CommonJob & (
  { schema_version: 1; template_version: typeof TEMPLATE; video_type: 'guess_song' | 'artist_quiz'; output: typeof OUTPUT; challenges: (Song | Question)[] }
  | { schema_version: 2; template_version: typeof V2_TEMPLATE; video_type: 'guess_song'; output: typeof V2_OUTPUT; challenges: SongV2[];
    hook_color: string; hook_position: NormalizedPosition | null; timing: typeof V2_TIMING }
  | { schema_version: 3; template_version: typeof V3_TEMPLATE; video_type: 'guess_song'; output: typeof V2_OUTPUT; challenges: SongV2[];
    hook_color: string; hook_position: NormalizedPosition | null; timing: typeof V2_TIMING; text_layers: TextLayers }
);
export interface Claim { job_id: string; attempt: number; lease_token: string; lease_expires_at: string; input: FrozenJob; snapshot_sha256?: string }
export interface Media {
  width: number; height: number; fps: number; duration_seconds: number; file_size: number; sha256: string;
}
export type ClaimMedia = Media & Partial<{
  schema_version: 2 | 3; template_version: typeof V2_TEMPLATE | typeof V3_TEMPLATE; snapshot_sha256: string; frames: number;
}>;
export interface RenderResult extends Media {
  status: 'succeeded'; schema_version: 1 | 2 | 3; renderer_version: string; output_path: string;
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
function validateSongOptions(challenge: Record<string, unknown>) {
  requireValue(Array.isArray(challenge.options) && challenge.options.length === 4, 'INVALID_INPUT');
  const choices = Array.from(challenge.options, option => {
    record(option, ['song_id', 'title']);
    id(option.song_id); text(option.title, 300);
    return { songId: option.song_id, titleKey: option.title.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase() };
  });
  const index = challenge.correct_option_index;
  requireValue(new Set(choices.map(choice => choice.songId)).size === 4
    && new Set(choices.map(choice => choice.titleKey)).size === 4
    && typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < 4
    && choices[index].songId === challenge.song_id, 'INVALID_INPUT');
}

function validatePosition(value: unknown): NormalizedPosition | null {
  if (value === null) return null;
  record(value, ['x', 'y']);
  requireValue(Object.values(value).every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1), 'INVALID_INPUT');
  return { x: value.x as number, y: value.y as number };
}
function roundCoord(value: number) { return Math.round(value * 10_000) / 10_000; }
function validateTextLayers(rawLayers: unknown, hookColor: string, hookPosition: NormalizedPosition | null) {
  const layerIds = Object.keys(TEXT_LAYER_SPECS) as TextLayerId[];
  record(rawLayers, layerIds);
  for (const layerId of layerIds) {
    const spec = TEXT_LAYER_SPECS[layerId];
    const expectedKeys = ['font_family', 'font_weight', 'font_size', 'color',
      ...(spec.editable ? ['text'] : []), spec.segment === 'round' ? 'positions' : 'position'];
    const layer = rawLayers[layerId];
    record(layer, expectedKeys);
    requireValue(typeof layer.font_family === 'string' && Object.hasOwn(CURATED_FONTS, layer.font_family), 'INVALID_INPUT');
    const font = CURATED_FONTS[layer.font_family as keyof typeof CURATED_FONTS];
    requireValue(typeof layer.font_weight === 'number' && Number.isInteger(layer.font_weight)
      && font.weights.includes(layer.font_weight), 'INVALID_INPUT');
    requireValue(typeof layer.font_size === 'number' && Number.isInteger(layer.font_size)
      && layer.font_size >= spec.sizeMin && layer.font_size <= spec.sizeMax, 'INVALID_INPUT');
    requireValue(typeof layer.color === 'string' && layer.color.length === 7 && /^#[0-9a-f]{6}$/i.test(layer.color), 'INVALID_INPUT');
    if (spec.editable) text(layer.text, spec.maxLength);
    if (spec.segment === 'round') {
      requireValue(Array.isArray(layer.positions) && layer.positions.length === 3, 'INVALID_INPUT');
      for (const pos of layer.positions) validatePosition(pos);
    } else {
      const pos = validatePosition(layer.position);
      if (layerId === 'hook_text') {
        requireValue(layer.color.toLowerCase() === hookColor.toLowerCase(), 'INVALID_INPUT');
        const posMatches = (pos === null && hookPosition === null)
          || (pos !== null && hookPosition !== null
            && roundCoord(pos.x) === roundCoord(hookPosition.x) && roundCoord(pos.y) === roundCoord(hookPosition.y));
        requireValue(posMatches, 'INVALID_INPUT');
      }
    }
  }
}

export function validateMarketingJob(raw: unknown): FrozenJob {
  requireValue(Buffer.byteLength(JSON.stringify(raw) ?? '') <= 64 * 1024, 'INVALID_INPUT');
  record(raw);
  requireValue(raw.schema_version === 1 || raw.schema_version === 2 || raw.schema_version === 3, 'UNSUPPORTED_SCHEMA');
  const v3 = raw.schema_version === 3;
  const enhanced = raw.schema_version === 2 || v3;
  requireValue(raw.template_version === (v3 ? V3_TEMPLATE : enhanced ? V2_TEMPLATE : TEMPLATE), 'UNSUPPORTED_TEMPLATE');
  record(raw, ['schema_version', 'job_id', 'template_version', 'video_type', 'artist', 'challenges', 'hook', 'closing_cta', 'preset', 'assets', 'output', 'promotion_cleared',
    ...(enhanced ? ['hook_color', 'hook_position', 'timing'] : []), ...(v3 ? ['text_layers'] : [])]);
  requireValue(typeof raw.job_id === 'string' && uuid.test(raw.job_id), 'INVALID_INPUT');
  requireValue(raw.video_type === 'guess_song' || (!enhanced && raw.video_type === 'artist_quiz'), 'INVALID_INPUT');
  requireValue(raw.promotion_cleared === true, 'RIGHTS_NOT_CLEARED');
  requireValue(typeof raw.preset === 'string' && ['side-fade', 'editorial-card', 'full-bleed', 'minimal'].includes(raw.preset), 'INVALID_INPUT');
  record(raw.artist, ['id', 'display_name']); id(raw.artist.id); text(raw.artist.display_name, 200);
  text(raw.hook); text(raw.closing_cta);
  record(raw.output, Object.keys(OUTPUT));
  requireValue(Object.entries(enhanced ? V2_OUTPUT : OUTPUT).every(([key, value]) => (raw.output as Record<string, unknown>)[key] === value), 'INVALID_OUTPUT_SPEC');
  if (enhanced) {
    requireValue(typeof raw.hook_color === 'string' && raw.hook_color.length === 7 && /^#[0-9a-f]{6}$/i.test(raw.hook_color), 'INVALID_INPUT');
    const hookPosition = validatePosition(raw.hook_position);
    requireValue(canonicalJSON(raw.timing) === canonicalJSON(V2_TIMING), 'INVALID_INPUT');
    if (v3) validateTextLayers(raw.text_layers, raw.hook_color, hookPosition);
  }
  record(raw.assets, ['portrait', 'background']);
  for (const ref of Object.values(raw.assets)) if (ref !== null) asset(ref);
  requireValue(Array.isArray(raw.challenges) && raw.challenges.length === 3, 'INVALID_INPUT');
  const seen = new Set();
  for (const c of raw.challenges) {
    if (raw.video_type === 'guess_song') {
      record(c, ['song_id', 'clip_id', 'clip_version', 'difficulty', 'answer', 'audio', ...(enhanced ? ['options', 'correct_option_index'] : [])]);
      id(c.song_id); id(c.clip_id); id(c.clip_version); text(c.difficulty, 80); text(c.answer, 300); asset(c.audio);
      const ref = c.audio as AssetRef;
      requireValue(ref.id === c.clip_id && ref.version === c.clip_version && !seen.has(c.song_id), 'INVALID_INPUT'); seen.add(c.song_id);
      if (enhanced) validateSongOptions(c);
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
  record(raw);
  record(raw, ['job_id', 'attempt', 'lease_token', 'lease_expires_at', 'input', ...(Object.hasOwn(raw, 'snapshot_sha256') ? ['snapshot_sha256'] : [])]);
  requireValue(typeof raw.job_id === 'string' && uuid.test(raw.job_id) && Number.isSafeInteger(raw.attempt)
    && Number(raw.attempt) >= 1 && Number(raw.attempt) <= 3 && typeof raw.lease_token === 'string'
    && /^[A-Za-z0-9_-]{16,256}$/.test(raw.lease_token) && typeof raw.lease_expires_at === 'string'
    && Number.isFinite(Date.parse(raw.lease_expires_at)), 'INVALID_CLAIM');
  // Validate content after journaling the envelope, so invalid jobs can be failed with fencing.
  return structuredClone(raw) as unknown as Claim;
}
export function validateClaimJob(claim: Claim) {
  const job = validateMarketingJob(claim.input);
  requireValue(job.job_id === claim.job_id, 'INVALID_INPUT');
  if (job.schema_version === 2 || job.schema_version === 3) {
    requireValue(typeof claim.snapshot_sha256 === 'string' && sha256.test(claim.snapshot_sha256)
      && digest(job) === claim.snapshot_sha256, 'INVALID_INPUT');
  } else {
    requireValue(!Object.hasOwn(claim, 'snapshot_sha256'), 'INVALID_INPUT');
  }
  return job;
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
  'INVALID_RESULT', 'MEDIA_INVALID', 'LEASE_LOST', 'WORKER_UNAUTHORIZED', 'STORAGE_CREDENTIAL_REQUIRED',
  'STORAGE_BUCKET_UNAVAILABLE', 'PROTOCOL_ERROR', 'PROCESS_ISOLATION_REQUIRED', 'STOPPED']);
export function failureCode(e: unknown) { return e instanceof AgentError && failureCodes.has(e.code) ? e.code : 'RENDER_FAILED'; }
export function retryDelay(attempt: number) { return Math.min(300, 15 * 2 ** Math.max(0, attempt - 1)); }
