import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile } from './checkpoint.ts';
import type { Target } from './checkpoint.ts';
import { requireValue, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';
import { compare, decisionKey, levels, normalize, object, payloadFromRow, payloadHash, resolveArtist, uuid, validatePayload } from './quiz-management-model.ts';
import type { Finding, Snapshot, SourceQuestion, Version } from './quiz-management-model.ts';
import { sourceKey } from './quiz-management-reconcile.ts';
import type { reconcileQuiz, ReviewedPairs } from './quiz-management-reconcile.ts';
import type { SourceDocument } from './quiz-management-sources.ts';
import { safeRuntimePath, targets } from './run-report.ts';

function proofread(source: SourceQuestion) {
  const original = payloadFromRow(object(source.payload));
  const suggested = { ...original };
  const notes: string[] = [];
  const clean = (value: unknown) => typeof value === 'string'
    ? value.normalize('NFC').trim().replace(/[ \t\u00a0]+/gu, ' ').replace(/ +([?!,;])/gu, '$1')
    : value;
  for (const key of ['question_vi', 'explanation_vi'] as const) suggested[key] = clean(original[key]);
  if (Array.isArray(original.options_vi)) suggested.options_vi = original.options_vi.map(clean);
  // Keep the stored fallback aligned when the input already uses Vietnamese in both locales.
  for (const [vi, en] of [['question_vi', 'question_en'], ['options_vi', 'options_en'], ['explanation_vi', 'explanation_en']] as const) {
    if (JSON.stringify(original[vi]) === JSON.stringify(original[en]) && original[en] !== undefined) suggested[en] = suggested[vi];
  }
  const changed = payloadHash(original) !== payloadHash(suggested);
  const prompt = typeof suggested.question_vi === 'string' ? suggested.question_vi : '';
  const options = Array.isArray(suggested.options_vi) ? suggested.options_vi : [];
  const explanation = typeof suggested.explanation_vi === 'string' ? suggested.explanation_vi : '';
  const text = [prompt, ...options.filter((option): option is string => typeof option === 'string'), explanation].join('\n');
  if (source.issue) notes.push(source.issue);
  if (!prompt.endsWith('?')) notes.push('Check whether the prompt needs a question mark.');
  if (/(?<!\p{L})(và|của|đã|là|trong|nào)\s+\1(?!\p{L})/iu.test(text)) notes.push('Check repeated Vietnamese words.');
  if (/(?<!\p{L})(phát hánh|trãi qua|suất sắt|bỗ xung)(?!\p{L})/iu.test(text)) notes.push('Check a possible Vietnamese spelling error.');
  if (/[\u00ad\u200b\ufffd]/u.test(text)) notes.push('Check invisible or replacement characters.');
  if (options.length !== 4 || options.some(option => typeof option !== 'string' || !normalize(option))) {
    notes.push('Provide four nonempty Vietnamese answer choices.');
  } else if (new Set(options.map(option => normalize(option as string))).size !== 4) {
    notes.push('Check repeated answer choices.');
  }
  const answer = typeof suggested.correct_option === 'number' && Number.isInteger(suggested.correct_option)
    ? options[suggested.correct_option] : undefined;
  if (typeof answer !== 'string' || !answer) notes.push('Check the correct answer index.');
  else {
    const answerText = normalize(answer);
    if (answerText.split(' ').length >= 2 && (' ' + normalize(prompt) + ' ').includes(' ' + answerText + ' ')) {
      notes.push('Content review: the prompt may give away the correct answer.');
    }
  }
  if (typeof suggested.level !== 'string' || !levels.includes(suggested.level)) notes.push('Choose one of the five difficulty levels.');
  return { original, suggested, notes, changed, importReady: Boolean(validatePayload(suggested, true)) };
}

const softReasons = new Set(['source_approval_missing', 'incomplete_import_payload', 'exact_duplicate',
  'confirmed_semantic_duplicate', 'resolved_source_version_conflict']);

function evidence(version: Version) {
  return {
    fingerprint: version.fingerprint,
    source: version.ref && { file: path.basename(version.ref.filename), location: version.ref.location, number: version.ref.questionNumber },
    productionId: version.productionId,
    payload: payloadFromRow(object(version.payload)),
  };
}

export function buildQuizPreparation(
  selected: SourceDocument[], snapshot: Snapshot, model: ReturnType<typeof reconcileQuiz>, decisions: ReviewedPairs,
) {
  const sources = selected.flatMap(doc => doc.questions.map(source => ({ source, doc })));
  const positions = new Map(sources.map(({ source }, index) => [sourceKey(source.ref), index]));
  const canonical = new Map([...model.masters.values()].flatMap(master => master.questions.map(q => [q.id, q] as const)));
  const artists = new Map(snapshot.artists.map(artist => [artist.id, artist.name]));
  const live = new Map(snapshot.questions.map(question => [question.id, question]));
  const review = sources.map(({ source, doc }, index) => {
    const originalKey = sourceKey(source.ref);
    const question = model.bySource.get(originalKey);
    const { artistId, reason } = resolveArtist(source, snapshot, live);
    const payload = source.issue ? undefined : validatePayload(source.payload);
    const fingerprint = payloadHash(source.payload);
    const matches: { reason: string; question: ReturnType<typeof evidence> }[] = [];
    const found = new Set<string>();
    const add = (reason: string, other: Version) => {
      const key = JSON.stringify([reason, other.productionId, other.ref && sourceKey(other.ref), other.fingerprint]);
      if (found.has(key)) return;
      found.add(key);
      matches.push({ reason, question: evidence(other) });
    };
    let exclude = false;
    if (question && payload && artistId) {
      for (const other of question.versions) {
        const key = other.ref && sourceKey(other.ref);
        if (key === originalKey || other.issue) continue;
        const candidate = validatePayload(other.payload);
        if (!candidate) continue;
        const reviewed = decisions.get(decisionKey(artistId, [fingerprint, other.fingerprint]))?.decision;
        const relation = compare(payload, candidate, reviewed);
        if (!relation) continue;
        add(relation, other);
        if (relation === 'exact_duplicate' || relation === 'confirmed_semantic_duplicate') {
          const position = key && positions.get(key);
          if (other.productionId || typeof position !== 'number' || position < index) exclude = true;
        }
      }
    }
    const findings: Finding[] = question?.findings ?? [];
    for (const finding of findings) {
      if (softReasons.has(finding.reason)) continue;
      for (const id of [finding.canonicalId, finding.matchedCanonicalId]) {
        for (const other of id ? canonical.get(id)?.versions ?? [] : []) {
          if (other.ref && sourceKey(other.ref) === originalKey) continue;
          if (!finding.fingerprints?.length || finding.fingerprints.includes(other.fingerprint)) add(finding.reason, other);
        }
      }
    }
    const edit = proofread(source);
    const notes = [...new Set([
      ...edit.notes, ...(reason ? [reason] : []), ...doc.issues,
      ...findings.filter(finding => !softReasons.has(finding.reason)).map(finding => finding.reason),
      ...matches.filter(match => !softReasons.has(match.reason)).map(match => match.reason),
      ...(!edit.importReady ? ['Complete the required languages and difficulty before approval.'] : []),
    ])];
    const disposition = exclude ? 'excluded' : notes.length ? 'review' : 'ready';
    return {
      index, disposition, artistId, fingerprint, artist: (artistId && artists.get(artistId)) || source.artistName || 'Unmapped artist',
      source: { file: path.basename(source.ref.filename), location: source.ref.location, number: source.ref.questionNumber },
      edit, notes, matches,
      draft: exclude ? null : {
        artist_id: artistId ?? source.artistId, artist_name: (artistId && artists.get(artistId)) || source.artistName,
        artist_slug: source.artistSlug, quiz_id: source.quizId, original_number: source.ref.questionNumber,
        approved: false, payload: edit.suggested,
      },
    };
  });
  return {
    questions: review,
    sourceIssues: selected.filter(doc => doc.issues.length).map(doc => ({ file: path.basename(doc.filename), issues: doc.issues })),
    counts: {
      received: review.length, excluded: review.filter(row => row.disposition === 'excluded').length,
      needsReview: review.filter(row => row.disposition === 'review').length,
      ready: review.filter(row => row.disposition === 'ready').length,
      suggestedEdits: review.filter(row => row.edit.changed).length,
    },
  };
}

export function quizPreparationPath(config: AgentConfig, target: Target, id: string, root?: string) {
  requireValue(targets.includes(target) && uuid.test(id), 'INVALID_QUIZ_REVIEW');
  return safeRuntimePath(storagePaths(config, root).logDirectory, 'quiz_preparation', target, id);
}

export function saveQuizPreparation(config: AgentConfig, target: Target, id: string, review: ReturnType<typeof buildQuizPreparation>) {
  const directory = quizPreparationPath(config, target, id);
  const draft = path.join(directory, 'draft.json');
  const serialize = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  atomicWriteFile(draft, serialize({ questions: review.questions.flatMap(row => row.draft ? [row.draft] : []) }));
  atomicWriteFile(path.join(directory, 'review.json'), serialize(review));
  return draft;
}
