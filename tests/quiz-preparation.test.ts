import assert from 'node:assert/strict';
import test from 'node:test';
import type { Snapshot, SourceQuestion } from '../backend/quiz-management-model.ts';
import { reconcileQuiz } from '../backend/quiz-management-reconcile.ts';
import { buildQuizPreparation } from '../backend/quiz-preparation.ts';

const artistId = '38c47c32-07df-40b0-8b10-c3a19511e161';
const quizId = 'b0759797-2ccd-4bce-8022-9e1f14aaf061';

function question(number: number, question_vi: string, question_en: string, file = 'new.json'): SourceQuestion {
  return {
    artistId, approved: true, ref: { filename: file, sha256: file, location: 'row ' + number, questionNumber: String(number) },
    payload: { question_vi, question_en, options_vi: ['2020', '2021', '2022', '2023'], options_en: ['2020', '2021', '2022', '2023'],
      correct_option: 1, level: 'true_fan' },
  };
}

test('preparation excludes live, archived, and in-batch exact matches and leaves draft rows unapproved', () => {
  const live = question(1, 'Nghệ sĩ phát hành album đầu tiên khi nào?', 'When did the artist release their first album?');
  const archive = question(2, 'Chuyến lưu diễn xuyên Việt diễn ra năm nào?', 'In what year did the nationwide tour take place?');
  const clean = question(3, 'MV này ra mắt  khi nào ?', 'When did this video premiere?');
  const repeat = { ...clean, ref: { ...clean.ref, location: 'row 4', questionNumber: '4' } };
  const captured = { ...archive, ref: { ...archive.ref, filename: 'older.json' } };
  const snapshot: Snapshot = { artists: [{ id: artistId, name: 'Example', slug: null }], quizzes: [{ id: quizId, artist_id: artistId }],
    questions: [{ ...live.payload as object, id: 'question-in-db', quiz_id: quizId, artist_id: artistId }] };
  const source = { filename: 'new.json', sha256: 'new.json', format: 'json', issues: [], questions: [live, archive, clean, repeat] };
  const decisions = new Map();
  const model = reconcileQuiz(snapshot, [captured, ...source.questions], [], decisions, new Date().toISOString());
  const report = buildQuizPreparation([source], snapshot, model, decisions);
  assert.deepEqual(report.questions.map(row => row.disposition), ['excluded', 'excluded', 'ready', 'excluded']);
  const version = report.questions[2]!;
  assert.equal(version.edit.suggested.question_vi, 'MV này ra mắt khi nào?');
  assert.equal(version.edit.suggested.correct_option, 1);
  assert.equal(version.draft?.approved, false);
  assert.equal(version.draft?.original_number, '3');
});
