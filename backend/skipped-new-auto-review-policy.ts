export const SKIPPED_NEW_AUTO_REVIEW_POLICY_VERSION = 'skipped-new-auto-review-v1';

export const MIN_DURATION_SECONDS = 60;

export const BLOCKED_KEYWORD_REGEX =
  /(?<![\p{L}\p{N}])(live|performance|shorts|#short|youtubeshorts|short\s+ver(?:sion)?|khán\s+giả|instrumental|focus\s+cam|teaser|beat|karaoke|highlight|mv\s+making|dance|review|vlogs?|bts|behind\s+the\s+scenes?|hậu\s+trường|reaction|livestream|podcast|unboxing|đập\s+hộp)(?![\p{L}\p{N}])/iu;

export const INTRO_OUTRO_REGEX = /(?<![\p{L}\p{N}])(intro|outtro|outro)(?![\p{L}\p{N}])/iu;

export const PERMANENT_UNAVAILABLE_PATTERNS: readonly RegExp[] = [
  /video unavailable/i,
  /private video/i,
  /this video has been removed/i,
  /this video is no longer available/i,
  /account associated with this video has been terminated/i,
  /this video is not available/i,
  /:\s*offline\.?\s*$/im,
  /this live event will begin/i,
];

export const SESSION_RATE_LIMIT_PATTERNS: readonly RegExp[] = [
  /rate-limited by youtube/i,
  /this content isn't available, try again later/i,
];

export interface AutoReviewCandidate {
  review_id: string;
  youtube_id: string;
  video_url: string;
  video_title: string;
  duration_seconds: number | null;
  review_status: string;
  prior_filter_version: string | null;
  created_at: string;
}

export interface AvailabilityProbeResult {
  ok: boolean;
  durationSeconds?: number | null;
  stderr?: string;
  message?: string;
  source?: string;
}

export type AutoReviewDecision = 'delete' | 'pending';

export interface ClassificationOutcome {
  decision: AutoReviewDecision;
  reason: string;
  matchedKeyword: string | null;
  completed: boolean;
  durationSeconds: number | null;
  durationSource: 'stored' | 'fallback' | 'none';
  availabilityProbed: boolean;
  sessionRateLimited?: boolean;
}

export function matchesBlockedKeyword(title: string | null | undefined): string | null {
  if (!title || typeof title !== 'string') return null;
  const match = BLOCKED_KEYWORD_REGEX.exec(title);
  if (!match) return null;
  return match[1]!.toLowerCase().replace(/\s+/g, ' ');
}

export function matchesIntroOrOutro(title: string | null | undefined): boolean {
  if (!title || typeof title !== 'string') return false;
  return INTRO_OUTRO_REGEX.test(title);
}

/**
 * Normalizes a stored duration value to non-negative seconds.
 * Never interprets missing, null, empty, NaN, or negative values as zero.
 */
export function normalizeStoredDurationSeconds(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  if (typeof raw === 'boolean') return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return null;
  return value;
}

export function classifyDurationSeconds(
  durationSeconds: number,
  title: string | null | undefined,
): { decision: AutoReviewDecision; reason: 'short_duration' | 'short_duration_intro_outro' | 'passed'; completed: true } {
  if (durationSeconds < MIN_DURATION_SECONDS) {
    if (matchesIntroOrOutro(title)) {
      return { decision: 'pending', reason: 'short_duration_intro_outro', completed: true };
    }
    return { decision: 'delete', reason: 'short_duration', completed: true };
  }
  return { decision: 'pending', reason: 'passed', completed: true };
}

export function classifyProbeResult(
  probe: AvailabilityProbeResult | null | undefined,
  title: string | null | undefined,
  storedDurationSeconds: number | null,
): ClassificationOutcome {
  if (probe?.ok) {
    const probedDuration = normalizeStoredDurationSeconds(probe.durationSeconds);
    const effectiveDuration = storedDurationSeconds !== null ? storedDurationSeconds : probedDuration;
    const durationSource: 'stored' | 'fallback' | 'none' =
      storedDurationSeconds !== null ? 'stored' : probedDuration !== null ? 'fallback' : 'none';

    if (effectiveDuration !== null) {
      const classified = classifyDurationSeconds(effectiveDuration, title);
      return {
        ...classified,
        matchedKeyword: null,
        durationSeconds: effectiveDuration,
        durationSource,
        availabilityProbed: true,
      };
    }

    return {
      decision: 'pending',
      reason: 'transient_error',
      matchedKeyword: null,
      completed: false,
      durationSeconds: null,
      durationSource: 'none',
      availabilityProbed: true,
    };
  }

  const stderr = String(probe?.stderr || probe?.message || '');
  if (PERMANENT_UNAVAILABLE_PATTERNS.some(pattern => pattern.test(stderr))) {
    return {
      decision: 'delete',
      reason: 'unavailable',
      matchedKeyword: null,
      completed: true,
      durationSeconds: storedDurationSeconds,
      durationSource: storedDurationSeconds !== null ? 'stored' : 'none',
      availabilityProbed: true,
    };
  }

  if (SESSION_RATE_LIMIT_PATTERNS.some(pattern => pattern.test(stderr))) {
    return {
      decision: 'pending',
      reason: 'transient_error',
      matchedKeyword: null,
      completed: false,
      durationSeconds: storedDurationSeconds,
      durationSource: storedDurationSeconds !== null ? 'stored' : 'none',
      availabilityProbed: true,
      sessionRateLimited: true,
    };
  }

  return {
    decision: 'pending',
    reason: 'transient_error',
    matchedKeyword: null,
    completed: false,
    durationSeconds: storedDurationSeconds,
    durationSource: storedDurationSeconds !== null ? 'stored' : 'none',
    availabilityProbed: true,
  };
}

export function buildYtDlpArgs(
  youtubeId: string,
  options: { cookies?: string | null; cookiesFromBrowser?: string | null; includeDuration?: boolean } = {},
): string[] {
  const url = `https://www.youtube.com/watch?v=${youtubeId}`;
  const args = [
    '--sleep-requests', '3',
    '--sleep-interval', '3',
    '--max-sleep-interval', '8',
    '--ignore-errors',
    '--no-warnings',
    '--skip-download',
    '--no-playlist',
    '--print', options.includeDuration === false ? '%(id)s' : '%(id)s %(duration)s',
  ];
  if (options.cookies) {
    args.push('--cookies', options.cookies);
  } else if (options.cookiesFromBrowser) {
    args.push('--cookies-from-browser', options.cookiesFromBrowser);
  }
  args.push(url);
  return args;
}

export function parseYtDlpDurationOutput(stdout: string | null | undefined, youtubeId: string | null = null): number | null {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    const parts = line.split(/\s+/);
    const rawDuration = parts.length >= 2 && (!youtubeId || parts[0] === youtubeId)
      ? parts[1]
      : parts[0];
    const durationSeconds = normalizeStoredDurationSeconds(rawDuration);
    if (durationSeconds !== null) {
      return durationSeconds;
    }
  }
  return null;
}

export function parseYtDlpAvailabilityOutput(stdout: string | null | undefined, youtubeId: string): boolean {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  return lines.some(line => line === youtubeId || line.startsWith(`${youtubeId} `));
}
