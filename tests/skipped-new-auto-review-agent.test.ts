import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from '../backend/config.ts';
import {
  classifyDurationSeconds,
  classifyProbeResult,
  matchesBlockedKeyword,
  matchesIntroOrOutro,
  normalizeStoredDurationSeconds,
  parseYtDlpDurationOutput,
  SKIPPED_NEW_AUTO_REVIEW_POLICY_VERSION,
} from '../backend/skipped-new-auto-review-policy.ts';
import type { AutoReviewCandidate } from '../backend/skipped-new-auto-review-policy.ts';
import { executeSkippedNewAutoReview } from '../backend/skipped-new-auto-review-agent.ts';
import type {
  ApplyResultsParams,
  AutoReviewRunRecord,
  FinishRunParams,
  SkippedNewAutoReviewControlPlane,
} from '../backend/skipped-new-auto-review-control.ts';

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
  assert.equal(matchesBlockedKeyword('Artist - Song (Live)'), 'live');
  assert.equal(matchesBlockedKeyword('Artist - Song [Official Performance]'), 'performance');
  assert.equal(matchesBlockedKeyword('Song #short clip'), '#short');
  assert.equal(matchesBlockedKeyword('Giao lưu cùng Khán Giả'), 'khán giả');
  assert.equal(matchesBlockedKeyword('Hậu Trường MV'), 'hậu trường');
  assert.equal(matchesBlockedKeyword('Đập Hộp Album Mới'), 'đập hộp');
  assert.equal(matchesBlockedKeyword('Song (Short   Version)'), 'short version');
  assert.equal(matchesBlockedKeyword('Behind the Scenes'), 'behind the scenes');
  assert.equal(matchesBlockedKeyword('Behind the Scene'), 'behind the scene');
  assert.equal(matchesBlockedKeyword('My Vlogs 2026'), 'vlogs');
  // Word boundary checks: should NOT match substrings inside legitimate words
  assert.equal(matchesBlockedKeyword('Alive Forever'), null);
  assert.equal(matchesBlockedKeyword('Heartbeat'), null);
  assert.equal(matchesBlockedKeyword('Delivery'), null);
  assert.equal(matchesBlockedKeyword(''), null);
  assert.equal(matchesBlockedKeyword(null), null);
});

test('duration boundaries (59s vs 60s), intro/outro exception, and missing duration handling', () => {
  assert.equal(normalizeStoredDurationSeconds(null), null);
  assert.equal(normalizeStoredDurationSeconds(undefined), null);
  assert.equal(normalizeStoredDurationSeconds(''), null);
  assert.equal(normalizeStoredDurationSeconds(-5), null);
  assert.equal(normalizeStoredDurationSeconds(0), 0);
  assert.equal(normalizeStoredDurationSeconds(59), 59);
  assert.equal(normalizeStoredDurationSeconds(60), 60);

  assert.deepEqual(classifyDurationSeconds(59, 'Normal Song'), {
    decision: 'delete',
    reason: 'short_duration',
    completed: true,
  });
  assert.deepEqual(classifyDurationSeconds(60, 'Normal Song'), {
    decision: 'pending',
    reason: 'passed',
    completed: true,
  });
  assert.deepEqual(classifyDurationSeconds(45, 'Album Intro'), {
    decision: 'pending',
    reason: 'short_duration_intro_outro',
    completed: true,
  });
  assert.deepEqual(classifyDurationSeconds(30, 'Album Outtro'), {
    decision: 'pending',
    reason: 'short_duration_intro_outro',
    completed: true,
  });
  assert.deepEqual(classifyDurationSeconds(30, 'Album Outro'), {
    decision: 'pending',
    reason: 'short_duration_intro_outro',
    completed: true,
  });
  assert.equal(matchesIntroOrOutro('Introduction'), false);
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
    const out = classifyProbeResult({ ok: false, stderr }, 'Normal Song', 180);
    assert.equal(out.decision, 'delete', `expected delete for: ${stderr}`);
    assert.equal(out.reason, 'unavailable');
    assert.equal(out.completed, true);
  }

  const rateLimit = classifyProbeResult(
    { ok: false, stderr: 'ERROR: You have been rate-limited by YouTube' },
    'Normal Song',
    180,
  );
  assert.equal(rateLimit.decision, 'pending');
  assert.equal(rateLimit.reason, 'transient_error');
  assert.equal(rateLimit.completed, false);
  assert.equal(rateLimit.sessionRateLimited, true);

  const transient = classifyProbeResult(
    { ok: false, stderr: 'ETIMEDOUT' },
    'Normal Song',
    null,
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
        prior_filter_version: SKIPPED_NEW_AUTO_REVIEW_POLICY_VERSION,
      }),
    ];

    const probeCalls: Array<{ youtubeId: string; needDuration: boolean }> = [];
    const appliedBatches: ApplyResultsParams[] = [];
    const finishedRuns: FinishRunParams[] = [];

    const control: SkippedNewAutoReviewControlPlane = {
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
          filter_version: SKIPPED_NEW_AUTO_REVIEW_POLICY_VERSION,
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
    assert.equal(report.policyVersion, SKIPPED_NEW_AUTO_REVIEW_POLICY_VERSION);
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
