import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { projectRoot } from '../backend/config.ts';
import type { AgentConfig } from '../backend/config.ts';
import { runIsolatedQuizImport, runQuizManagement } from '../backend/quiz-management-agent.ts';
import { compare, decisionKey, payloadFields, payloadHash, resolveArtist, validatePayload } from '../backend/quiz-management-model.ts';
import type { Payload, ProductionQuestion, Snapshot, SourceQuestion } from '../backend/quiz-management-model.ts';
import { reconcileQuiz, sourceKey } from '../backend/quiz-management-reconcile.ts';
import type { ReviewedPairs } from '../backend/quiz-management-reconcile.ts';
import { discoverSources, readSource } from '../backend/quiz-management-sources.ts';
import { atomicWriteFile } from '../backend/checkpoint.ts';
import { beginQuizTransaction } from '../backend/quiz-management-db.ts';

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
  assert.deepEqual(result.masters.get(artistId)!.questions.map(question => question.status), ['blocked', 'not_imported']);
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

test('resolves canonical name, slug and quiz ID together and rejects conflicting selectors', () => {
  const live = snapshot();
  const second = '0fe4c675-69f2-4e04-acdb-6ec74ad7f42d';
  live.artists.push({ id: second, name: 'Anh', slug: 'another-artist' });
  const row = source(0, original, { artistId: undefined, artistName: 'ÁNH'.normalize('NFD'), artistSlug: 'anh' });
  assert.deepEqual(resolveArtist(row, live, new Map()), { artistId });
  assert.equal(resolveArtist({ ...row, artistId: second }, live, new Map()).reason, 'unmapped_or_conflicting_artist');
});

test('discovers markdown quiz sources and preserves prompts and answer positions', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-markdown-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'quiz.md');
  fs.writeFileSync(filename, '# Ánh\n## Câu 1\n###\n**Câu hỏi có dấu?**\nA. Một\nB. Hai\nC. Ba\nD. Bốn\n**Đáp án: A**\n---');
  assert.deepEqual(discoverSources([directory], path.join(directory, 'state')), [fs.realpathSync(filename)]);
  const result = readSource({} as AgentConfig, filename, { 'quiz.md': { artist_id: artistId } });
  assert.deepEqual(result.issues, []);
  assert.equal(result.questions[0]?.issue, undefined);
  assert.equal(result.questions[0]?.artistId, artistId);
  assert.equal(validatePayload(result.questions[0]?.payload)?.question_vi, 'Câu hỏi có dấu?');
  assert.equal(validatePayload(result.questions[0]?.payload)?.correct_option, 0);
});

test('parses DOCX-style ranges and checkmarks without splitting initials inside options', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-prose-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'fixture.txt');
  fs.writeFileSync(filename, ['(Câu 1 → Câu 5)', 'Câu 1. Ai hát?', '✅ A. Ngọc A.P',
    'B. S.T. Mây', 'C. Khách mời B. Hoàng', 'D. Biển', 'Giải thích: Theo bản thu.'].join('\n'));
  const doc = readSource({} as AgentConfig, filename, {});
  assert.equal(doc.questions.length, 1);
  assert.equal(doc.questions[0]?.ref.location, 'paragraph/line 2');
  assert.equal(doc.questions[0]?.issue, undefined);
  const payload = validatePayload(doc.questions[0]?.payload);
  assert.deepEqual(payload?.options_vi, ['Ngọc A.P', 'S.T. Mây', 'Khách mời B. Hoàng', 'Biển']);
  assert.equal(payload?.correct_option, 0);
});

test('maps named sections of one prose document to different artists', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-sections-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'quiz.txt');
  const body = 'Câu 1\nMột câu hỏi?\nA. Một\nB. Hai\nC. Ba\nD. Bốn\nĐáp án  A.';
  fs.writeFileSync(filename, 'ÁNH\n' + body + '\n🎤 NGỌC\n' + body);
  const mapping = { 'quiz.txt': { sections: { 'Ánh': { artist_id: artistId }, 'Ngọc': { artist_slug: 'ngoc' } } } };
  const result = readSource({} as AgentConfig, filename, mapping);
  assert.deepEqual(result.questions.map(row => [row.artistId, row.artistSlug, row.issue]),
    [[artistId, undefined, undefined], [undefined, 'ngoc', undefined]]);
});

test('reads both known legacy SQL difficulty quoting styles as text', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-sql-source-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'quiz.sql');
  const row = (level: string) => `($q$Một câu hỏi?$q$, jsonb_build_array($q$Một$q$, $q$Hai$q$, $q$Ba$q$, $q$Bốn$q$), 0, $q$Giải thích.$q$, ${level})`;
  fs.writeFileSync(filename, `WITH source_test(question_vi, options_vi, correct_option, explanation_vi, level) AS (
VALUES
${row("'easy'")},
${row('$q$hard$q$')}
) INSERT INTO public.quiz_questions (quiz_id) SELECT '${quizId}'::uuid,
question_vi, question_vi, options_vi, options_vi, correct_option, explanation_vi, explanation_vi, level FROM source_test`);
  const result = readSource({} as AgentConfig, filename, {});
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.questions.map(question => validatePayload(question.payload)?.level), ['easy', 'hard']);
});

test('repeat audit preserves stable IDs and batch history across atomic master replacement', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-master-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'artist.json');
  const live = snapshot(true);
  const rows = [source(0, { ...original, question_vi: 'Một chủ đề độc lập khác?', question_en: 'An unrelated question?' })];
  const first = reconcileQuiz(live, rows, [], new Map(), timestamp).masters.get(artistId)!;
  const batch = 'historical-batch';
  first.questions[0]!.batchIds.push(batch);
  atomicWriteFile(filename, JSON.stringify(first));
  const next = reconcileQuiz(live, rows, [JSON.parse(fs.readFileSync(filename, 'utf8'))], new Map(),
    '2026-12-09T16:47:00.000Z').masters.get(artistId)!;
  atomicWriteFile(filename, JSON.stringify(next));
  assert.deepEqual(next.questions.map(question => [question.id, question.status]), first.questions.map(question => [question.id, question.status]));
  assert.deepEqual(next.questions[0]!.batchIds, [batch]);
  assert.deepEqual(next.questions.map(question => question.status), ['imported', 'not_imported']);
  assert.deepEqual(fs.readdirSync(directory), ['artist.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(filename, 'utf8')), JSON.parse(JSON.stringify(next)));
});

test('audit transaction issues no write or explicit lock, and import takes bounded table locks in order', async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) { statements.push(sql); return { rows: [{ full_scan: true, safe_insert: true }] }; },
  } as unknown as Parameters<typeof beginQuizTransaction>[0];
  await beginQuizTransaction(client, false);
  assert.equal(statements[0], 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert(statements.slice(1).every(sql => /^(SET LOCAL|SELECT)/.test(sql)));
  statements.length = 0;
  await beginQuizTransaction(client, true);
  assert.equal(statements[0], 'BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE');
  assert.deepEqual(statements.slice(4, 7), ["SET LOCAL lock_timeout = '3s'",
    'LOCK TABLE public.artist_quizzes IN SHARE MODE', 'LOCK TABLE public.quiz_questions IN SHARE ROW EXCLUSIVE MODE']);
});

test('mocked concurrent imports, savepoint failures, and ambiguous commit recovery', async t => {
  const runtime = path.join(projectRoot, 'runtime');
  fs.mkdirSync(runtime, { recursive: true });
  const state = fs.mkdtempSync(path.join(runtime, 'quiz-test-'));
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-mock-pg-'));
  const mockKey = 'fanryval-quiz-test-client';
  const targetUrl = 'postgresql://fixture@127.0.0.1:57339/ag_quiz_disposable';
  const originalEnv = process.env.TEST_DATABASE_URL;
  process.env.TEST_DATABASE_URL = targetUrl;
  const registry = globalThis as unknown as Record<symbol, unknown>;
  t.after(() => {
    if (originalEnv === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = originalEnv;
    delete registry[Symbol.for(mockKey)];
    fs.rmSync(state, { force: true, recursive: true });
    fs.rmSync(checkout, { force: true, recursive: true });
  });
  const modulePath = path.join(checkout, 'node_modules', 'pg');
  fs.mkdirSync(modulePath, { recursive: true });
  fs.writeFileSync(path.join(modulePath, 'index.js'), `exports.Client = globalThis[Symbol.for(${JSON.stringify(mockKey)})];`);
  const live = snapshot();
  let nextLock = Promise.resolve();
  let loseCommitReply = false;
  let lockRequests = 0;
  let readbacks = 0;
  registry[Symbol.for(mockKey)] = class {
    private pending: ProductionQuestion[] = [];
    private release?: () => void;
    private readOnly = false;
    constructor(options: { connectionString: string }) { assert.equal(options.connectionString, targetUrl); }
    on() {}
    async connect() {}
    async end() { this.release?.(); }
    async query(sql: string, values: unknown[] = []) {
      if (sql.startsWith('BEGIN')) this.readOnly = sql.endsWith('READ ONLY');
      else if (sql === 'LOCK TABLE public.quiz_questions IN SHARE ROW EXCLUSIVE MODE') {
        const previous = nextLock;
        nextLock = new Promise(resolve => { this.release = resolve; });
        lockRequests++;
        await previous;
      } else if (sql.includes('row_security_active')) return { rows: [{ full_scan: true, safe_insert: true }] };
      else if (sql.includes('ag_quiz_fixture_identity')) return { rows: [{ proof: 1 }] };
      else if (sql.startsWith('SELECT id, name')) return { rows: live.artists };
      else if (sql.startsWith('SELECT id, artist_id')) return { rows: live.quizzes };
      else if (sql.startsWith('SELECT q.*')) {
        if (this.readOnly) readbacks++;
        return { rows: [...live.questions] };
      } else if (sql.startsWith('INSERT')) {
        assert(!this.readOnly && this.release);
        const [id, quiz, ...fields] = values as [string, string, ...unknown[]];
        const payload = Object.fromEntries(payloadFields.map((key, i) => [key, key.startsWith('options_')
          ? JSON.parse(fields[i] as string) : fields[i]]));
        if (payload.question_vi === 'Hàng bị từ chối?') throw Object.assign(Error(), { code: '23514' });
        const row = { ...payload, id, quiz_id: quiz, artist_id: artistId };
        this.pending.push(row);
        return { rows: [row] };
      } else if (sql === 'COMMIT' || sql === 'ROLLBACK') {
        if (sql === 'COMMIT') live.questions.push(...this.pending);
        this.pending = [];
        this.release?.();
        this.release = undefined;
        if (sql === 'COMMIT' && !this.readOnly && loseCommitReply) {
          loseCommitReply = false;
          throw Object.assign(Error(), { code: '08006' });
        }
      } else assert(/^(LOCK TABLE public.artist_quizzes|SET LOCAL|SAVEPOINT|ROLLBACK TO SAVEPOINT|RELEASE SAVEPOINT)/.test(sql), sql);
      return { rows: [] };
    }
  };
  const config = (name: string) => ({
    sync: { checkout }, importer: { checkout }, storage: { stateDirectory: path.join(state, name), logDirectory: path.join(state, 'logs') },
  }) as AgentConfig;
  const input = path.join(checkout, 'questions.json');
  const write = (...payloads: Payload[]) => fs.writeFileSync(input, JSON.stringify({ artist_id: artistId,
    questions: payloads.map(payload => ({ approved: true, payload })) }));
  const options = { operation: 'import', target: 'local-test', roots: [input] } as const;
  const run = (name: string) => runIsolatedQuizImport(config(name), { ...options, roots: [input] }, artistId);

  write(original);
  const concurrent = await Promise.all([run('first'), run('second')]);
  assert.equal(lockRequests, 2);
  assert.equal(live.questions.length, 1);
  assert.deepEqual(concurrent.map(result => result.state).sort(), ['completed', 'no_changes']);
  assert.equal((await run('first')).state, 'no_changes');

  const unrelated = { ...original, question_vi: 'Thành phố nào tổ chức lễ hội?', question_en: 'Which city hosts the festival?' };
  write({ ...original, question_vi: 'Hàng bị từ chối?', question_en: 'Rejected row?' }, unrelated);
  assert.equal((await run('first')).state, 'partially_completed');
  assert.equal(live.questions.length, 2);

  write({ ...original, question_vi: 'Tên chương trình truyền hình?', question_en: 'What was the television program called?' });
  loseCommitReply = true;
  await assert.rejects(() => run('first'), /QUIZ_BATCH_RECONCILIATION_REQUIRED/);
  assert.equal(live.questions.length, 3);
  const pendingCount = async () => {
    const status = await runQuizManagement(config('first'), { operation: 'status', target: 'local-test', roots: [] });
    assert('pendingBatches' in status && Array.isArray(status.pendingBatches));
    return status.pendingBatches.length;
  };
  assert.equal(await pendingCount(), 1);
  const recovered = await run('first');
  assert.equal(recovered.state, 'no_changes');
  assert.equal(live.questions.length, 3);
  assert.equal(await pendingCount(), 0);
  assert(readbacks >= 5);
});
