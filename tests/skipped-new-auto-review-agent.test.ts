import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from '../backend/config.ts';
import { resolveDatabaseUrl } from '../backend/database-target.ts';
import {
  classifyDurationSeconds,
  classifyProbeResult,
  compileAutoReviewPolicy,
  matchesBlockedKeyword,
  matchesIntroOrOutro,
  normalizeStoredDurationSeconds,
  parseYtDlpDurationOutput,
} from '../backend/skipped-new-auto-review-policy.ts';
import type { ActiveAutoReviewPolicyRecord, AutoReviewCandidate } from '../backend/skipped-new-auto-review-policy.ts';
import { executeSkippedNewAutoReview } from '../backend/skipped-new-auto-review-agent.ts';
import type {
  ApplyResultsParams,
  AutoReviewRunRecord,
  FinishRunParams,
  SkippedNewAutoReviewControlPlane,
} from '../backend/skipped-new-auto-review-control.ts';

const TEST_POLICY_VERSION = 'skipped-new-auto-review-v1';

const TEST_POLICY_RECORD: ActiveAutoReviewPolicyRecord = {
  version: TEST_POLICY_VERSION,
  policy: {
    schema_version: 1,
    min_duration_seconds: 60,
    blocked_keyword_regex: {
      pattern: '(?<![\\p{L}\\p{N}])(live|performance|shorts|#short|youtubeshorts|short\\s+ver(?:sion)?|khán\\s+giả|instrumental|focus\\s+cam|teaser|beat|karaoke|highlight|mv\\s+making|dance|review|vlogs?|bts|behind\\s+the\\s+scenes?|hậu\\s+trường|reaction|livestream|podcast|unboxing|đập\\s+hộp)(?![\\p{L}\\p{N}])',
      flags: 'iu',
    },
    intro_outro_regex: {
      pattern: '(?<![\\p{L}\\p{N}])(intro|outtro|outro)(?![\\p{L}\\p{N}])',
      flags: 'iu',
    },
    permanent_unavailable_patterns: [
      { pattern: 'video unavailable', flags: 'i' },
      { pattern: 'private video', flags: 'i' },
      { pattern: 'this video has been removed', flags: 'i' },
      { pattern: 'this video is no longer available', flags: 'i' },
      { pattern: 'account associated with this video has been terminated', flags: 'i' },
      { pattern: 'this video is not available', flags: 'i' },
      { pattern: ':\\s*offline\\.?\\s*$', flags: 'im' },
      { pattern: 'this live event will begin', flags: 'i' },
    ],
    session_rate_limit_patterns: [
      { pattern: 'rate-limited by youtube', flags: 'i' },
      { pattern: "this content isn't available, try again later", flags: 'i' },
    ],
    reason_codes: {
      blocked_keyword_prefix: 'keyword:',
      short_duration: 'short_duration',
      short_duration_intro_outro: 'short_duration_intro_outro',
      unavailable: 'unavailable',
      passed: 'passed',
      transient_error: 'transient_error',
      rate_limit_stopped: 'rate_limit_stopped',
    },
  },
};

const TEST_POLICY = compileAutoReviewPolicy(TEST_POLICY_RECORD);

function makeTempConfig(): { root: string; config: AgentConfig; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snar-test-'));
  fs.mkdirSync(path.join(root, 'runtime', 'state'), { recursive: true });
  fs.mkdirSync(path.join(root, 'runtime', 'logs'), { recursive: true });
  const fakeCheckout = path.join(root, 'checkout');
  fs.mkdirSync(fakeCheckout, { recursive: true });
  const config: AgentConfig = {
    schemaVersion: 1,
    sync: { checkout: fakeCheckout, executable: 'C:/Windows/py.exe', args: ['-3'], entryPoint: 'weekly_sync.py' },
    importer: {
      checkout: fakeCheckout,
      executable: process.execPath,
      args: [],
      prepareEntryPoint: 'scripts/prepare-song-csv.js',
      reviewEntryPoint: 'scripts/weekly-import-review.js',
    },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 4781 },
    scheduling: { enabled: false },
  };
  return {
    root,
    config,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function makeCandidate(overrides: Partial<AutoReviewCandidate> = {}): AutoReviewCandidate {
  const id = overrides.review_id ?? '11111111-1111-4111-8111-111111111111';
  const yt = overrides.youtube_id ?? 'dQw4w9WgXcQ';
  return {
    review_id: id,
    youtube_id: yt,
    video_url: `https://www.youtube.com/watch?v=${yt}`,
    video_title: 'Official Song Title',
    duration_seconds: 180,
    review_status: 'pending',
    prior_filter_version: null,
    created_at: '2026-12-07T00:00:00.000Z',
    ...overrides,
  };
}

test('matchesBlockedKeyword preserves exact Unicode and whole-word boundaries', () => {
  assert.equal(matchesBlockedKeyword('Artist - Song (Live)', TEST_POLICY), 'live');
  assert.equal(matchesBlockedKeyword('Artist - Song [Official Performance]', TEST_POLICY), 'performance');
  assert.equal(matchesBlockedKeyword('Song #short clip', TEST_POLICY), '#short');
  assert.equal(matchesBlockedKeyword('Giao lưu cùng Khán Giả', TEST_POLICY), 'khán giả');
  assert.equal(matchesBlockedKeyword('Hậu Trường MV', TEST_POLICY), 'hậu trường');
  assert.equal(matchesBlockedKeyword('Đập Hộp Album Mới', TEST_POLICY), 'đập hộp');
  assert.equal(matchesBlockedKeyword('Song (Short   Version)', TEST_POLICY), 'short version');
  assert.equal(matchesBlockedKeyword('Behind the Scenes', TEST_POLICY), 'behind the scenes');
  assert.equal(matchesBlockedKeyword('Behind the Scene', TEST_POLICY), 'behind the scene');
  assert.equal(matchesBlockedKeyword('My Vlogs 2026', TEST_POLICY), 'vlogs');
  // Word boundary checks: should NOT match substrings inside legitimate words
  assert.equal(matchesBlockedKeyword('Alive Forever', TEST_POLICY), null);
  assert.equal(matchesBlockedKeyword('Heartbeat', TEST_POLICY), null);
  assert.equal(matchesBlockedKeyword('Delivery', TEST_POLICY), null);
  assert.equal(matchesBlockedKeyword('', TEST_POLICY), null);
  assert.equal(matchesBlockedKeyword(null, TEST_POLICY), null);
});

test('duration boundaries (59s vs 60s), intro/outro exception, and missing duration handling', () => {
  assert.equal(normalizeStoredDurationSeconds(null), null);
  assert.equal(normalizeStoredDurationSeconds(undefined), null);
  assert.equal(normalizeStoredDurationSeconds(''), null);
  assert.equal(normalizeStoredDurationSeconds(-5), null);
  assert.equal(normalizeStoredDurationSeconds(0), 0);
  assert.equal(normalizeStoredDurationSeconds(59), 59);
  assert.equal(normalizeStoredDurationSeconds(60), 60);

  assert.deepEqual(classifyDurationSeconds(59, 'Normal Song', TEST_POLICY), {
    decision: 'delete',
    reason: 'short_duration',
    completed: true,
  });
  assert.deepEqual(classifyDurationSeconds(60, 'Normal Song', TEST_POLICY), {
    decision: 'pending',
    reason: 'passed',
    completed: true,
  });
  assert.deepEqual(classifyDurationSeconds(45, 'Album Intro', TEST_POLICY), {
    decision: 'pending',
    reason: 'short_duration_intro_outro',
    completed: true,
  });
  assert.deepEqual(classifyDurationSeconds(30, 'Album Outtro', TEST_POLICY), {
    decision: 'pending',
    reason: 'short_duration_intro_outro',
    completed: true,
  });
  assert.deepEqual(classifyDurationSeconds(30, 'Album Outro', TEST_POLICY), {
    decision: 'pending',
    reason: 'short_duration_intro_outro',
    completed: true,
  });
  assert.equal(matchesIntroOrOutro('Introduction', TEST_POLICY), false);
});

test('classifyProbeResult handles permanent unavailability, session rate limits, and transient errors', () => {
  const permanentErrors = [
    'ERROR: Video unavailable',
    'ERROR: Private video. Sign in if you have been granted access',
    'ERROR: This video has been removed by the uploader',
    'ERROR: This video is no longer available due to a copyright claim',
    'ERROR: The YouTube account associated with this video has been terminated',
    'ERROR: This video is not available',
    'ERROR: [youtube] abc: Offline.',
    'ERROR: This live event will begin in 2 hours',
  ];
  for (const stderr of permanentErrors) {
    const out = classifyProbeResult({ ok: false, stderr }, 'Normal Song', 180, TEST_POLICY);
    assert.equal(out.decision, 'delete', `expected delete for: ${stderr}`);
    assert.equal(out.reason, 'unavailable');
    assert.equal(out.completed, true);
  }

  const rateLimit = classifyProbeResult(
    { ok: false, stderr: 'ERROR: You have been rate-limited by YouTube' },
    'Normal Song',
    180,
    TEST_POLICY,
  );
  assert.equal(rateLimit.decision, 'pending');
  assert.equal(rateLimit.reason, 'transient_error');
  assert.equal(rateLimit.completed, false);
  assert.equal(rateLimit.sessionRateLimited, true);

  const transient = classifyProbeResult(
    { ok: false, stderr: 'ETIMEDOUT' },
    'Normal Song',
    null,
    TEST_POLICY,
  );
  assert.equal(transient.decision, 'pending');
  assert.equal(transient.reason, 'transient_error');
  assert.equal(transient.completed, false);
  assert.equal(transient.sessionRateLimited, undefined);

  assert.equal(parseYtDlpDurationOutput('abc123 215\n', 'abc123'), 215);
  assert.equal(parseYtDlpDurationOutput('NA\n', 'abc123'), null);
});

test('executeSkippedNewAutoReview reuses stored duration, falls back only when missing, respects version gating, and submits via control plane', async () => {
  const env = makeTempConfig();
  try {
    const candidates: AutoReviewCandidate[] = [
      // 1. Blocked keyword + intro -> blocked keyword takes precedence, no probe
      makeCandidate({ review_id: '00000000-0000-4000-8000-000000000001', youtube_id: 'yt01', video_title: 'Live Intro', duration_seconds: 40 }),
      // 2. Stored short duration (<60) without intro -> delete directly, no probe
      makeCandidate({ review_id: '00000000-0000-4000-8000-000000000002', youtube_id: 'yt02', video_title: 'Short Clip', duration_seconds: 59 }),
      // 3. Stored valid duration (>=60) -> availability probe only (needDuration=false)
      makeCandidate({ review_id: '00000000-0000-4000-8000-000000000003', youtube_id: 'yt03', video_title: 'Valid Song', duration_seconds: 60 }),
      // 4. Missing duration -> fallback probe (needDuration=true)
      makeCandidate({ review_id: '00000000-0000-4000-8000-000000000004', youtube_id: 'yt04', video_title: 'Missing Duration Song', duration_seconds: null }),
      // 5. Already completed under same policy version -> skipped
      makeCandidate({
        review_id: '00000000-0000-4000-8000-000000000005',
        youtube_id: 'yt05',
        video_title: 'Already Reviewed',
        duration_seconds: 200,
        prior_filter_version: TEST_POLICY_VERSION,
      }),
    ];

    const probeCalls: Array<{ youtubeId: string; needDuration: boolean }> = [];
    const appliedBatches: ApplyResultsParams[] = [];
    const finishedRuns: FinishRunParams[] = [];

    const control: SkippedNewAutoReviewControlPlane = {
      async getActivePolicy() { return TEST_POLICY_RECORD; },
      async claimRun(workerId, filterVersion): Promise<AutoReviewRunRecord> {
        return {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          status: 'running',
          requested_by: null,
          worker_id: workerId,
          filter_version: filterVersion,
          total_candidates: 0,
          processed_count: 0,
          deleted_count: 0,
          pending_count: 0,
          incomplete_count: 0,
          error_message: null,
          created_at: new Date().toISOString(),
          started_at: new Date().toISOString(),
          completed_at: null,
          updated_at: new Date().toISOString(),
        };
      },
      async startDirectRun() {
        throw new Error('should not startDirectRun when queued run is claimed');
      },
      async fetchCandidates({ afterId }) {
        return afterId ? [] : candidates;
      },
      async applyResults(params) {
        appliedBatches.push(params);
        return {
          processed: params.results.length,
          deleted: params.results.filter(r => r.completed && r.decision === 'delete').length,
          pending: params.results.filter(r => r.completed && r.decision === 'pending').length,
          incomplete: params.results.filter(r => !r.completed).length,
        };
      },
      async finishRun(params) {
        finishedRuns.push(params);
        return {
          id: params.runId,
          status: params.status,
          requested_by: null,
          worker_id: params.workerId,
          filter_version: TEST_POLICY_VERSION,
          total_candidates: params.totalCandidates ?? 0,
          processed_count: 4,
          deleted_count: 2,
          pending_count: 2,
          incomplete_count: 0,
          error_message: params.errorMessage ?? null,
          created_at: new Date().toISOString(),
          started_at: new Date().toISOString(),
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
      },
    };

    const report = await executeSkippedNewAutoReview({
      config: env.config,
      root: env.root,
      target: 'local-test',
      control,
      sleep: async () => {},
      logger: { info() {}, warn() {}, error() {} },
      probeVideo: async req => {
        probeCalls.push(req);
        if (req.youtubeId === 'yt03') return { ok: true, source: 'mock' };
        if (req.youtubeId === 'yt04') return { ok: true, durationSeconds: 195, source: 'mock' };
        return { ok: true, source: 'mock' };
      },
    });

    assert.equal(report.status, 'completed');
    assert.equal(report.policyVersion, TEST_POLICY_VERSION);
    assert.equal(report.counts.fetched, 5);
    assert.equal(report.counts.processed, 4);
    assert.equal(report.counts.unchangedSkipped, 1);
    assert.equal(report.counts.deleted, 2);
    assert.equal(report.counts.deletedKeyword, 1);
    assert.equal(report.counts.deletedShort, 1);
    assert.equal(report.counts.pending, 2);
    assert.equal(report.counts.storedDurationUsed, 2);
    assert.equal(report.counts.durationFallbackUsed, 1);
    assert.equal(report.counts.availabilityProbes, 2);

    assert.deepEqual(probeCalls, [
      { youtubeId: 'yt03', needDuration: false },
      { youtubeId: 'yt04', needDuration: true },
    ]);
    assert.equal(appliedBatches.length, 1);
    assert.equal(appliedBatches[0]!.results.length, 4);
    assert.equal(finishedRuns.length, 1);
    assert.equal(finishedRuns[0]!.status, 'completed');
  } finally {
    env.cleanup();
  }
});

test('executeSkippedNewAutoReview dry-run performs zero writes and rate-limit stops early without deletion', async () => {
  const env = makeTempConfig();
  try {
    let writeCalls = 0;
    const control: SkippedNewAutoReviewControlPlane = {
      async getActivePolicy() { return TEST_POLICY_RECORD; },
      async claimRun() { writeCalls += 1; return null; },
      async startDirectRun() { writeCalls += 1; throw new Error('no writes in dry-run'); },
      async fetchCandidates({ afterId }) {
        if (afterId) return [];
        return [
          makeCandidate({ review_id: '00000000-0000-4000-8000-000000000010', youtube_id: 'yt10', video_title: 'Song A', duration_seconds: 180 }),
          makeCandidate({ review_id: '00000000-0000-4000-8000-000000000011', youtube_id: 'yt11', video_title: 'Song B', duration_seconds: 180 }),
        ];
      },
      async applyResults() { writeCalls += 1; return { processed: 0, deleted: 0, pending: 0, incomplete: 0 }; },
      async finishRun() { writeCalls += 1; throw new Error('no writes in dry-run'); },
    };

    const report = await executeSkippedNewAutoReview({
      config: env.config,
      root: env.root,
      target: 'local-test',
      dryRun: true,
      control,
      sleep: async () => {},
      logger: { info() {}, warn() {}, error() {} },
      probeVideo: async () => ({
        ok: false,
        stderr: 'ERROR: You have been rate-limited by YouTube',
      }),
    });

    assert.equal(writeCalls, 0);
    assert.equal(report.dryRun, true);
    assert.equal(report.persisted, null);
    assert.equal(report.stoppedEarly, true);
    assert.equal(report.status, 'partial');
    assert.equal(report.counts.deleted, 0);
    assert.equal(report.counts.incompleteTransient, 2);
    assert.equal(report.results[0]!.completed, false);
    assert.equal(report.results[1]!.reason, 'rate_limit_stopped');
    assert.equal(report.results[1]!.completed, false);
  } finally {
    env.cleanup();
  }
});

test('resolveDatabaseUrl fails closed for misconfigured local and local-test overrides', () => {
  const env = makeTempConfig();
  const prevDbUrl = process.env.DATABASE_URL;
  const prevTestDbUrl = process.env.TEST_DATABASE_URL;
  try {
    process.env.DATABASE_URL = 'postgresql://postgres:secret@db.prod.supabase.co:5432/postgres';
    assert.throws(() => resolveDatabaseUrl(env.config, 'local'), /LOCAL_TARGET_MISCONFIGURED/);

    process.env.TEST_DATABASE_URL = 'postgresql://postgres:secret@db.prod.supabase.co:5432/postgres';
    assert.throws(() => resolveDatabaseUrl(env.config, 'local-test'), /LOCAL_TARGET_MISCONFIGURED/);

    process.env.DATABASE_URL = 'not-a-valid-url';
    assert.throws(() => resolveDatabaseUrl(env.config, 'local'), /LOCAL_TARGET_MISCONFIGURED/);

    process.env.DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
    assert.equal(resolveDatabaseUrl(env.config, 'local'), 'postgresql://postgres:postgres@127.0.0.1:54322/postgres');

    process.env.TEST_DATABASE_URL = 'postgresql://postgres:postgres@localhost:57422/postgres';
    assert.equal(resolveDatabaseUrl(env.config, 'local-test'), 'postgresql://postgres:postgres@localhost:57422/postgres');
  } finally {
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevTestDbUrl === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = prevTestDbUrl;
    env.cleanup();
  }
});

test('executeSkippedNewAutoReview reconciles mismatched applyResults counts and tracks probeAttempts separately from availabilityProbes', async () => {
  const env = makeTempConfig();
  try {
    let attempts = 0;
    const finishedRuns: FinishRunParams[] = [];
    const control: SkippedNewAutoReviewControlPlane = {
      async getActivePolicy() { return TEST_POLICY_RECORD; },
      async claimRun() { return null; },
      async startDirectRun(workerId, filterVersion) {
        return {
          id: '00000000-0000-4000-8000-000000000200',
          status: 'running',
          requested_by: null,
          worker_id: workerId,
          filter_version: filterVersion,
          total_candidates: 0,
          processed_count: 0,
          deleted_count: 0,
          pending_count: 0,
          incomplete_count: 0,
          error_message: null,
          created_at: '2026-12-08T00:00:00.000Z',
          started_at: '2026-12-08T00:00:00.000Z',
          completed_at: null,
          updated_at: '2026-12-08T00:00:00.000Z',
        };
      },
      async fetchCandidates({ afterId }) {
        if (afterId) return [];
        return [
          makeCandidate({ review_id: '00000000-0000-4000-8000-000000000201', youtube_id: 'yt201', video_title: 'Song (Live)', duration_seconds: 200 }),
          makeCandidate({ review_id: '00000000-0000-4000-8000-000000000202', youtube_id: 'yt202', video_title: 'Clean Song', duration_seconds: 200 }),
        ];
      },
      async applyResults() {
        // Simulate 1 stale/ineligible row not persisted by MH
        return { processed: 1, deleted: 0, pending: 1, incomplete: 0 };
      },
      async finishRun(params) {
        finishedRuns.push(params);
        return {
          id: params.runId,
          status: params.status,
          requested_by: null,
          worker_id: params.workerId,
          filter_version: TEST_POLICY_VERSION,
          total_candidates: params.totalCandidates ?? 0,
          processed_count: 1,
          deleted_count: 0,
          pending_count: 1,
          incomplete_count: 0,
          error_message: params.errorMessage ?? null,
          created_at: '2026-12-08T00:00:00.000Z',
          started_at: '2026-12-08T00:00:00.000Z',
          completed_at: '2026-12-08T00:01:00.000Z',
          updated_at: '2026-12-08T00:01:00.000Z',
        };
      },
    };

    const report = await executeSkippedNewAutoReview({
      config: env.config,
      root: env.root,
      target: 'local-test',
      control,
      maxAttempts: 2,
      retryDelaysMs: [0],
      sleep: async () => {},
      logger: { info() {}, warn() {}, error() {} },
      probeVideo: async () => {
        attempts += 1;
        if (attempts === 1) return { ok: false, stderr: 'HTTP Error 503: Service Unavailable' };
        return { ok: true, source: 'mock' };
      },
    });

    assert.equal(report.status, 'partial');
    assert.equal(report.counts.availabilityProbes, 1);
    assert.equal(report.counts.probeAttempts, 2);
    assert.equal(report.counts.deleted, 1);
    assert.equal(report.counts.pending, 1);
    assert.deepEqual(report.persisted, {
      submitted: 2,
      processed: 1,
      deleted: 0,
      pending: 1,
      incomplete: 0,
      unapplied: 1,
      failedBatches: 0,
      reconciled: false,
    });
    assert.equal(finishedRuns.length, 1);
    assert.match(finishedRuns[0]!.errorMessage ?? '', /Reconciliation mismatch/);
  } finally {
    env.cleanup();
  }
});

test('executeSkippedNewAutoReview marks run failed when applyResults batch throws', async () => {
  const env = makeTempConfig();
  try {
    const finishedRuns: FinishRunParams[] = [];
    const control: SkippedNewAutoReviewControlPlane = {
      async getActivePolicy() { return TEST_POLICY_RECORD; },
      async claimRun() { return null; },
      async startDirectRun(workerId, filterVersion) {
        return {
          id: '00000000-0000-4000-8000-000000000300',
          status: 'running',
          requested_by: null,
          worker_id: workerId,
          filter_version: filterVersion,
          total_candidates: 0,
          processed_count: 0,
          deleted_count: 0,
          pending_count: 0,
          incomplete_count: 0,
          error_message: null,
          created_at: '2026-12-08T00:00:00.000Z',
          started_at: '2026-12-08T00:00:00.000Z',
          completed_at: null,
          updated_at: '2026-12-08T00:00:00.000Z',
        };
      },
      async fetchCandidates({ afterId }) {
        if (afterId) return [];
        return [
          makeCandidate({ review_id: '00000000-0000-4000-8000-000000000301', youtube_id: 'yt301', video_title: 'Song (Live)', duration_seconds: 200 }),
        ];
      },
      async applyResults() {
        throw new Error('CONNECTIVITY');
      },
      async finishRun(params) {
        finishedRuns.push(params);
        return {
          id: params.runId,
          status: params.status,
          requested_by: null,
          worker_id: params.workerId,
          filter_version: TEST_POLICY_VERSION,
          total_candidates: params.totalCandidates ?? 0,
          processed_count: 0,
          deleted_count: 0,
          pending_count: 0,
          incomplete_count: 0,
          error_message: params.errorMessage ?? null,
          created_at: '2026-12-08T00:00:00.000Z',
          started_at: '2026-12-08T00:00:00.000Z',
          completed_at: '2026-12-08T00:01:00.000Z',
          updated_at: '2026-12-08T00:01:00.000Z',
        };
      },
    };

    const report = await executeSkippedNewAutoReview({
      config: env.config,
      root: env.root,
      target: 'local-test',
      control,
      sleep: async () => {},
      logger: { info() {}, warn() {}, error() {} },
    });

    assert.equal(report.status, 'failed');
    assert.equal(report.persisted?.failedBatches, 1);
    assert.equal(report.persisted?.unapplied, 1);
    assert.equal(report.persisted?.reconciled, false);
    assert.equal(finishedRuns.length, 1);
    assert.equal(finishedRuns[0]!.status, 'failed');
  } finally {
    env.cleanup();
  }
});

test('executeSkippedNewAutoReview fails visibly before writes when centralized policy is malformed', async () => {
  const env = makeTempConfig();
  try {
    let writeCalls = 0;
    const control: SkippedNewAutoReviewControlPlane = {
      async getActivePolicy() {
        return { version: 'broken-v1', policy: { schema_version: 99 } as any };
      },
      async claimRun() { writeCalls += 1; return null; },
      async startDirectRun() { writeCalls += 1; throw new Error('must not start run'); },
      async fetchCandidates() { writeCalls += 1; return []; },
      async applyResults() { writeCalls += 1; return { processed: 0, deleted: 0, pending: 0, incomplete: 0 }; },
      async finishRun() { writeCalls += 1; throw new Error('must not finish run'); },
    };

    await assert.rejects(
      () => executeSkippedNewAutoReview({
        config: env.config,
        root: env.root,
        target: 'local-test',
        control,
        logger: { info() {}, warn() {}, error() {} },
      }),
      /INVALID_AUTO_REVIEW_POLICY/,
    );
    assert.equal(writeCalls, 0);
  } finally {
    env.cleanup();
  }
});
