import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { AgentConfig } from '../backend/config.ts';
import { compare, decisionKey, payloadHash, validatePayload } from '../backend/quiz-management-model.ts';
import type { Payload, Snapshot, SourceQuestion } from '../backend/quiz-management-model.ts';
import { reconcileQuiz, sourceKey } from '../backend/quiz-management-reconcile.ts';
import type { ReviewedPairs } from '../backend/quiz-management-reconcile.ts';
import { readSource } from '../backend/quiz-management-sources.ts';

const artistId = '09686f2b-fe43-4bf1-b619-8c883dde768a';
const quizId = 'd552108e-bc6d-4d84-a13c-c6088019d838';
const productionId = 'c8212520-3be0-4e90-8c2f-baf6940612c9';
const alternateProductionId = '6056d627-ff19-4089-87e6-9a0bc77415f9';
const timestamp = '2026-12-09T15:47:00.000Z';
const original: Payload = {
  question_vi: 'Ca sĩ Ánh phát hành album đầu tay năm nào?',
  question_en: 'When did Ánh release her debut album?',
  options_vi: ['2010', '2012', '2014', '2016'],
  options_en: ['2010', '2012', '2014', '2016'],
  correct_option: 1,
  explanation_vi: 'Album ra mắt vào năm 2012.',
  level: 'easy',
};

function source(index: number, payload: unknown, overrides: Partial<SourceQuestion> = {}): SourceQuestion {
  return {
    ref: { filename: 'fixture.json', sha256: 'abc', location: '/questions/' + index },
    artistId, quizId, payload, approved: true, ...overrides,
  };
}

function snapshot(withProduction = false): Snapshot {
  return {
    artists: [{ id: artistId, name: 'Ánh', slug: 'anh' }],
    quizzes: [{ id: quizId, artist_id: artistId }],
    questions: withProduction ? [{ ...original, id: productionId, quiz_id: quizId, artist_id: artistId }] : [],
  };
}

test('compares Vietnamese Unicode and reordered options without modifying either payload', () => {
  const reordered: Payload = {
    ...original,
    question_vi: '  CA SĨ ÁNH PHÁT HÀNH ALBUM ĐẦU TAY NĂM NÀO! '.normalize('NFD'),
    options_vi: ['2012', '2016', '2010', '2014'],
    options_en: ['2012', '2016', '2010', '2014'],
    correct_option: 0,
  };
  assert.equal(compare(original, reordered), 'exact_duplicate');
  assert.equal(compare(original, { ...reordered, correct_option: 1 }), 'conflicting_version');
  assert.equal(original.correct_option, 1);
  assert.equal(reordered.correct_option, 0);
});

test('flags a likely paraphrase and rejects same-answer-only matching', () => {
  const similar: Payload = {
    ...original, question_vi: 'Album đầu tay của Ánh được phát hành vào năm bao nhiêu?',
    question_en: 'What year was the debut album by Ánh released?',
  };
  assert.equal(compare(original, similar), 'semantic_candidate');
  assert.equal(compare(original, similar, 'same_fact'), 'confirmed_semantic_duplicate');
  const unrelated = { ...original, question_vi: 'Câu lạc bộ thành lập lúc nào?', question_en: 'When was the club founded?',
    options_vi: ['2012', '1997', '2000', '2020'], options_en: ['2012', '1997', '2000', '2020'], correct_option: 0 };
  assert.equal(compare(original, unrelated), undefined);
});

test('preserves production precedence, duplicate IDs, and source conflicts', () => {
  const live = snapshot(true);
  live.questions.push({ ...live.questions[0]!, id: alternateProductionId });
  const conflict = source(0, { ...original, correct_option: 0 });
  const result = reconcileQuiz(live, [conflict], [], new Map(), timestamp);
  const master = result.masters.get(artistId)!;
  const canonical = master.questions[0]!;
  assert.equal(master.questions.length, 1);
  assert.equal(canonical.status, 'imported');
  assert.equal(canonical.payload, live.questions[0]);
  assert.deepEqual(canonical.productionIds, [productionId, alternateProductionId]);
  assert.equal(canonical.versions.length, 3);
  assert.equal(result.bySource.get(sourceKey(conflict.ref))?.id, canonical.id);
  assert(result.findings.some(item => item.reason === 'conflicting_version'));
});

test('a documented user decision selects a source version and retains both originals', () => {
  const changed = { ...original, level: 'hard' };
  const first = source(0, original);
  const second = source(1, changed);
  const initial = reconcileQuiz(snapshot(), [first, second], [], new Map(), timestamp);
  const oldMaster = initial.masters.get(artistId)!;
  const oldQuestion = oldMaster.questions[0]!;
  assert.equal(oldQuestion.status, 'blocked');
  const fingerprints: [string, string] = [payloadHash(original), payloadHash(changed)];
  const reviewed: ReviewedPairs = new Map([[decisionKey(artistId, fingerprints), {
    artistId, fingerprints, decision: 'prefer_version', preferredFingerprint: fingerprints[1],
  }]]);
  const next = reconcileQuiz(snapshot(), [first, second], [oldMaster], reviewed, timestamp);
  const canonical = next.masters.get(artistId)!.questions[0]!;
  assert.equal(canonical.id, oldQuestion.id);
  assert.equal(canonical.status, 'not_imported');
  assert.equal(canonical.payload, changed);
  assert.equal(canonical.versions.length, 2);
});

test('keeps invalid, unapproved, and unmapped rows in findings', () => {
  const result = reconcileQuiz(snapshot(), [
    source(0, { ...original, correct_option: 4 }),
    source(1, original, { approved: false }),
    source(2, original, { artistId: 'unknown-artist' }),
  ], [], new Map(), timestamp);
  assert.equal(result.masters.get(artistId)!.questions.every(question => question.status === 'blocked'), true);
  assert.deepEqual(new Set(result.findings.map(item => item.reason)),
    new Set(['invalid_source_payload', 'source_approval_missing', 'unmapped_or_conflicting_artist']));
  assert.equal(validatePayload({ ...original, question_en: undefined }, true), undefined);
  assert.equal(validatePayload({ ...original, question_en: undefined })?.question_vi, original.question_vi);
});

test('review CSVs keep row references, preserve Unicode and require explicit approval', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-source-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'review.csv');
  fs.writeFileSync(filename, [
    'Fixture workbook header',
    'Artist,Artist ID,Question ID,Quiz ID,Difficulty,Question (Vietnamese),Option A,Option B,Option C,Option D,Correct option,Correct answer,Review status',
    ['Ánh', artistId, productionId, quizId, 'easy', '"Năm nào, theo album?"', '0010', '2012', '2014', '2016', 'B', '2012', 'Approved'].join(','),
    ['Ánh', artistId, alternateProductionId, quizId, 'easy', 'Một câu khác?', '2008', '2012', '2014', '2016', 'B', '2016', 'Pending'].join(','),
  ].join('\n'));
  const result = readSource({} as AgentConfig, filename, {});
  assert.deepEqual(result.issues, []);
  assert.equal(result.questions[0]?.ref.location, 'Sheet1!row 3');
  assert.equal(result.questions[0]?.ref.questionId, productionId);
  assert.equal(result.questions[0]?.approved, true);
  const payload = validatePayload(result.questions[0]?.payload);
  assert.equal(payload?.question_vi, 'Năm nào, theo album?');
  assert.deepEqual(payload?.options_vi, ['0010', '2012', '2014', '2016']);
  assert.equal(result.questions[1]?.approved, false);
  assert.equal(result.questions[1]?.issue, 'answer_index_disagrees_with_answer_text');
});

test('a previously observed production question remains blocked after its row disappears', () => {
  const currentSource = source(0, original);
  const originalReport = reconcileQuiz(snapshot(true), [currentSource], [], new Map(), timestamp);
  const nextReport = reconcileQuiz(snapshot(), [currentSource], [...originalReport.masters.values()], new Map(), timestamp);
  const previous = originalReport.masters.get(artistId)!.questions[0]!;
  const next = nextReport.masters.get(artistId)!.questions[0]!;
  assert.equal(next.id, previous.id);
  assert.equal(next.status, 'blocked');
  assert.deepEqual(next.productionIds, []);
  assert.deepEqual(next.historicalProductionIds, [productionId]);
});
