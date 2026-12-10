import { createHash } from 'node:crypto';

export const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const levels = ['easy', 'medium', 'hard', 'very_hard', 'true_fan'];
export const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export interface SourceRef {
  filename: string;
  sha256: string;
  location: string;
  questionId?: string;
  originalDocument?: string;
  questionNumber?: string;
}

export interface SourceQuestion {
  ref: SourceRef;
  artistId?: string;
  artistName?: string;
  artistSlug?: string;
  quizId?: string;
  approved: boolean;
  payload: unknown;
  issue?: string;
}

export interface Payload {
  question_vi: string;
  question_en?: string;
  options_vi: string[];
  options_en?: string[];
  correct_option: number;
  explanation_vi?: string | null;
  explanation_en?: string | null;
  level?: string;
}

export const payloadFields = [
  'question_vi', 'question_en', 'options_vi', 'options_en', 'correct_option',
  'explanation_vi', 'explanation_en', 'level',
] as const;

export function normalize(value: string) {
  return value.normalize('NFC').toLowerCase()
    .replace(/[’‘]/gu, "'")
    .replace(/(?<!\d)[.,:]|[.,:](?!\d)/gu, ' ')
    .replace(/(?<![\p{L}\p{N}])['"-]|['"-](?![\p{L}\p{N}])/gu, ' ')
    .replace(/[?!;…“”()[\]{}—–]/gu, ' ')
    .replace(/\s+/gu, ' ').trim();
}

const invalidText = /[\u0000\p{Surrogate}]/u;
const text = (value: unknown): value is string =>
  typeof value === 'string' && Boolean(value.trim()) && !invalidText.test(value);

export function validatePayload(raw: unknown, writable = false): Payload | undefined {
  const value = object(raw);
  const validOptions = (options: unknown): options is string[] => Array.isArray(options)
    && options.length >= 2 && options.length <= 32768
    && options.every(text) && new Set(options.map(option => option.trim())).size === options.length;
  if (!text(value.question_vi) || !validOptions(value.options_vi)
    || typeof value.correct_option !== 'number' || !Number.isInteger(value.correct_option)
    || value.correct_option < 0 || value.correct_option > 3 || value.correct_option >= value.options_vi.length
    || (value.question_en !== undefined && (typeof value.question_en !== 'string' || invalidText.test(value.question_en)))
    || (value.options_en !== undefined && (!validOptions(value.options_en) || value.options_en.length !== value.options_vi.length))
    || (value.level !== undefined && (typeof value.level !== 'string' || !levels.includes(value.level)))
    || [value.explanation_vi, value.explanation_en].some(item => item != null
      && (typeof item !== 'string' || invalidText.test(item)))) return;
  if (writable && (!text(value.question_en) || !value.options_en || !value.level)) return;
  return value as unknown as Payload;
}

export function payloadFromRow(row: Record<string, unknown>) {
  return Object.fromEntries(payloadFields.filter(key => row[key] !== undefined).map(key => [key, row[key]]));
}

export function payloadHash(payload: unknown) {
  const raw = object(payload);
  return hash(JSON.stringify(payloadFields.map(key => raw[key] ?? null)));
}

export interface Artist { id: string; name: string; slug: string | null }
export interface Quiz { id: string; artist_id: string | null }
export interface ProductionQuestion extends Record<string, unknown> { id: string; quiz_id: string; artist_id: string | null }
export interface Snapshot { artists: Artist[]; quizzes: Quiz[]; questions: ProductionQuestion[] }

export interface Version {
  payload: unknown;
  fingerprint: string;
  ref?: SourceRef;
  productionId?: string;
  quizId?: string;
  issue?: string;
  approved?: boolean;
}

export interface MasterQuestion {
  id: string;
  status: 'imported' | 'not_imported' | 'blocked';
  payload: unknown;
  fingerprint: string;
  productionIds: string[];
  historicalProductionIds?: string[];
  versions: Version[];
  batchIds: string[];
  findings: Finding[];
}

export interface Master {
  schemaVersion: 1;
  artistId: string;
  artistName: string;
  reconciledAt: string;
  lastSuccessfulImportAt: string | null;
  questions: MasterQuestion[];
}

export interface Finding {
  reason: string;
  artistId?: string;
  canonicalId?: string;
  matchedCanonicalId?: string;
  productionIds?: string[];
  fingerprints?: string[];
  source?: SourceRef;
}

export interface Decision {
  artistId: string;
  fingerprints: [string, string];
  decision: 'same_fact' | 'distinct' | 'prefer_version';
  preferredFingerprint?: string;
}

export function decisionKey(artistId: string, fingerprints: string[]) {
  return [artistId, ...[...fingerprints].sort()].join(':');
}

function answer(payload: Payload, locale: 'vi' | 'en') {
  return normalize(payload[`options_${locale}`]?.[payload.correct_option] ?? '');
}

function sameOptions(first: Payload, second: Payload, locale: 'vi' | 'en') {
  const signature = (options?: string[]) => JSON.stringify(options?.map(normalize).sort());
  return signature(first[`options_${locale}`]) === signature(second[`options_${locale}`]);
}

function wordOverlap(a: string, b: string) {
  const words = (value: string) => new Set(value.match(/[\p{L}\p{N}]+/gu) ?? []);
  const left = words(a);
  const right = words(b);
  const overlap = [...left].filter(word => right.has(word)).length;
  return { overlap, ratio: overlap / Math.max(left.size, right.size, 1) };
}

export function compare(first: Payload, second: Payload, decision?: Decision['decision']) {
  const viA = normalize(first.question_vi);
  const viB = normalize(second.question_vi);
  const enA = normalize(first.question_en ?? '');
  const enB = normalize(second.question_en ?? '');
  const sameVi = Boolean(viA && viA === viB);
  const sameEn = Boolean(enA && enA === enB);
  const sameAnswer = answer(first, 'vi') === answer(second, 'vi')
    && (!first.options_en || !second.options_en || answer(first, 'en') === answer(second, 'en'));
  if (sameVi || sameEn) {
    const contentDiffers = !sameAnswer || !sameOptions(first, second, 'vi')
      || Boolean(first.options_en && second.options_en && !sameOptions(first, second, 'en'))
      || Boolean(first.level && second.level && first.level !== second.level)
      || (['explanation_vi', 'explanation_en'] as const).some(key =>
        Boolean(first[key] && second[key] && normalize(first[key]!) !== normalize(second[key]!)));
    if (contentDiffers) return 'conflicting_version';
    if (!sameVi || Boolean(enA && enB && !sameEn)) {
      return decision === 'same_fact' ? 'confirmed_semantic_duplicate' : 'conflicting_version';
    }
    return 'exact_duplicate';
  }
  if (decision === 'same_fact') return sameAnswer ? 'confirmed_semantic_duplicate' : 'conflicting_answer';
  if (decision === 'distinct') return;
  const overlaps = [wordOverlap(viA, viB), wordOverlap(enA, enB)];
  if (overlaps.some(({ overlap, ratio }) => (overlap >= 4 && ratio >= 0.72)
    || (sameAnswer && overlap >= 4 && ratio >= 0.45)
    || (sameOptions(first, second, 'vi') && overlap >= 3 && ratio >= 0.35))) return 'semantic_candidate';
}

export function resolveArtist(source: SourceQuestion, snapshot: Snapshot, byQuestion: Map<string, ProductionQuestion>) {
  const selectors: string[][] = [];
  if (source.artistId) selectors.push(snapshot.artists.filter(item => item.id === source.artistId?.toLowerCase()).map(item => item.id));
  if (source.artistSlug) selectors.push(snapshot.artists.filter(item => item.slug === source.artistSlug).map(item => item.id));
  if (source.quizId) selectors.push(snapshot.quizzes.filter(item => item.id === source.quizId?.toLowerCase() && item.artist_id)
    .map(item => item.artist_id!));
  const production = byQuestion.get(source.ref.questionId?.toLowerCase() ?? '');
  if (production?.artist_id) selectors.push([production.artist_id]);
  if (source.artistName) {
    const exactNames = snapshot.artists.filter(item => normalize(item.name) === normalize(source.artistName!)).map(item => item.id);
    if (exactNames.length || !selectors.length) selectors.push(exactNames);
  }
  const ids = selectors[0]?.filter(id => selectors.every(list => list.includes(id))) ?? [];
  if (ids.length !== 1) return { reason: ids.length > 1 ? 'ambiguous_artist' : 'unmapped_or_conflicting_artist' };
  return { artistId: ids[0]! };
}
