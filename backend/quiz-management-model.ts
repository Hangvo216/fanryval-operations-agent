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

function comparisonFields(payload: Payload) {
  return (['vi', 'en'] as const).map(locale => {
    const prompt = normalize(payload[`question_${locale}`] ?? '');
    const options = payload[`options_${locale}`];
    return {
      prompt, words: new Set(prompt.match(/[\p{L}\p{N}]+/gu) ?? []),
      answer: normalize(options?.[payload.correct_option] ?? ''),
      options: JSON.stringify(options?.map(normalize).sort()),
      factCue: locale === 'vi' ? vietnameseFactCue(prompt) : undefined,
    };
  }) as [LocaleComparison, LocaleComparison];
}

interface LocaleComparison {
  prompt: string;
  words: Set<string>;
  answer: string;
  options: string | undefined;
  factCue?: { words: Set<string>; numbers: string };
}

function vietnameseFactCue(prompt: string) {
  // These cues only widen quarantine. Titles, dates, and the surrounding words
  // remain in the comparison so that a shared answer never establishes identity.
  const standardized = prompt
    .replace(/(?:được )?(?:phát hành|ra mắt|trình làng)(?!\p{L})/gu, ' release ')
    .replace(/(?:vào\s+)?năm (?:nào|bao nhiêu|mấy)(?!\p{L})/gu, ' whichyear ')
    .replace(/(?:kết hợp với|hợp tác với|có sự góp giọng của|song ca cùng|song ca với)/gu, ' collaborator ')
    .normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gu, 'd')
    .replace(/\b(?:duoc|vao|cua|nao|bai hat|ca khuc|single)\b/gu, ' ');
  const words = new Set(standardized.match(/[a-z0-9]+/g));
  return { words, numbers: [...words].filter(word => /^\d/.test(word)).sort().join(' ') };
}

type ComparisonCache = WeakMap<Payload, ReturnType<typeof comparisonFields>>;

function comparisonInput(payload: Payload, cache?: ComparisonCache) {
  const existing = cache?.get(payload);
  if (existing) return existing;
  const fields = comparisonFields(payload);
  cache?.set(payload, fields);
  return fields;
}

function wordOverlap(left: Set<string>, right: Set<string>) {
  let overlap = 0;
  for (const word of left) if (right.has(word)) overlap++;
  return { overlap, ratio: overlap / Math.max(left.size, right.size, 1) };
}

export function compare(first: Payload, second: Payload, decision?: Decision['decision'], cache?: ComparisonCache) {
  const [viA, enA] = comparisonInput(first, cache);
  const [viB, enB] = comparisonInput(second, cache);
  const sameVi = Boolean(viA.prompt && viA.prompt === viB.prompt);
  const sameEn = Boolean(enA.prompt && enA.prompt === enB.prompt);
  const sameAnswer = viA.answer === viB.answer
    && (!first.options_en || !second.options_en || enA.answer === enB.answer);
  if (sameVi || sameEn) {
    const contentDiffers = !sameAnswer || viA.options !== viB.options
      || Boolean(first.options_en && second.options_en && enA.options !== enB.options)
      || Boolean(first.level && second.level && first.level !== second.level)
      || (['explanation_vi', 'explanation_en'] as const).some(key =>
        Boolean(first[key] && second[key] && normalize(first[key]!) !== normalize(second[key]!)));
    if (contentDiffers) return 'conflicting_version';
    if (!sameVi || Boolean(enA.prompt && enB.prompt && !sameEn)) {
      return decision === 'same_fact' ? 'confirmed_semantic_duplicate' : 'conflicting_version';
    }
    return 'exact_duplicate';
  }
  if (decision === 'same_fact') return sameAnswer ? 'confirmed_semantic_duplicate' : 'conflicting_answer';
  if (decision === 'distinct') return;
  if (sameAnswer && viA.factCue && viB.factCue && viA.factCue.numbers === viB.factCue.numbers) {
    const { words: firstWords } = viA.factCue;
    const { words: secondWords } = viB.factCue;
    if (['release', 'whichyear', 'collaborator'].some(word => firstWords.has(word) && secondWords.has(word))) {
      const { overlap, ratio } = wordOverlap(firstWords, secondWords);
      if (overlap >= 4 && ratio >= 0.75) return 'semantic_candidate';
    }
  }
  const overlaps = [wordOverlap(viA.words, viB.words), wordOverlap(enA.words, enB.words)];
  if (overlaps.some(({ overlap, ratio }) => (overlap >= 4 && ratio >= 0.72)
    || (sameAnswer && overlap >= 4 && ratio >= 0.45)
    || (viA.options === viB.options && overlap >= 3 && ratio >= 0.35))) return 'semantic_candidate';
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
