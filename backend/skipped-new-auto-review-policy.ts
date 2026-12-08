import { AgentError } from './config.ts';

export interface RegexSpec {
  pattern: string;
  flags: string;
}

export interface AutoReviewReasonCodes {
  blocked_keyword_prefix: string;
  short_duration: string;
  short_duration_intro_outro: string;
  unavailable: string;
  passed: string;
  transient_error: string;
  rate_limit_stopped: string;
}

export interface AutoReviewPolicyDocument {
  schema_version: number;
  min_duration_seconds: number;
  blocked_keyword_regex: RegexSpec;
  intro_outro_regex: RegexSpec;
  permanent_unavailable_patterns: readonly RegexSpec[];
  session_rate_limit_patterns: readonly RegexSpec[];
  reason_codes: AutoReviewReasonCodes;
}

export interface ActiveAutoReviewPolicyRecord {
  version: string;
  policy: AutoReviewPolicyDocument;
  updated_at?: string | null;
}

export interface CompiledAutoReviewPolicy {
  version: string;
  minDurationSeconds: number;
  blockedKeywordRegex: RegExp;
  introOutroRegex: RegExp;
  permanentUnavailablePatterns: readonly RegExp[];
  sessionRateLimitPatterns: readonly RegExp[];
  reasonCodes: AutoReviewReasonCodes;
}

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

function compileRegexSpec(spec: unknown): RegExp {
  if (!spec || typeof spec !== 'object') {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  const { pattern, flags } = spec as { pattern?: unknown; flags?: unknown };
  if (typeof pattern !== 'string' || pattern.length === 0 || typeof flags !== 'string') {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  try {
    return new RegExp(pattern, flags);
  } catch {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
}

export function compileAutoReviewPolicy(record: unknown): CompiledAutoReviewPolicy {
  if (!record || typeof record !== 'object') {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  const { version, policy } = record as { version?: unknown; policy?: unknown };
  if (typeof version !== 'string' || version.trim().length === 0) {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  if (!policy || typeof policy !== 'object') {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  const doc = policy as Partial<AutoReviewPolicyDocument>;
  if (doc.schema_version !== 1) {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  if (typeof doc.min_duration_seconds !== 'number' || !Number.isFinite(doc.min_duration_seconds) || doc.min_duration_seconds < 0) {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  if (!Array.isArray(doc.permanent_unavailable_patterns) || doc.permanent_unavailable_patterns.length === 0) {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  if (!Array.isArray(doc.session_rate_limit_patterns)) {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }
  const rc = doc.reason_codes;
  if (
    !rc || typeof rc !== 'object'
    || typeof rc.blocked_keyword_prefix !== 'string'
    || typeof rc.short_duration !== 'string'
    || typeof rc.short_duration_intro_outro !== 'string'
    || typeof rc.unavailable !== 'string'
    || typeof rc.passed !== 'string'
    || typeof rc.transient_error !== 'string'
    || typeof rc.rate_limit_stopped !== 'string'
  ) {
    throw new AgentError('INVALID_AUTO_REVIEW_POLICY');
  }

  return {
    version: version.trim(),
    minDurationSeconds: doc.min_duration_seconds,
    blockedKeywordRegex: compileRegexSpec(doc.blocked_keyword_regex),
    introOutroRegex: compileRegexSpec(doc.intro_outro_regex),
    permanentUnavailablePatterns: doc.permanent_unavailable_patterns.map(compileRegexSpec),
    sessionRateLimitPatterns: doc.session_rate_limit_patterns.map(compileRegexSpec),
    reasonCodes: { ...rc },
  };
}

export function matchesBlockedKeyword(
  title: string | null | undefined,
  policy: CompiledAutoReviewPolicy,
): string | null {
  if (!title || typeof title !== 'string') return null;
  const match = policy.blockedKeywordRegex.exec(title);
  if (!match) return null;
  return (match[1] ?? match[0]).toLowerCase().replace(/\s+/g, ' ');
}

export function matchesIntroOrOutro(
  title: string | null | undefined,
  policy: CompiledAutoReviewPolicy,
): boolean {
  if (!title || typeof title !== 'string') return false;
  return policy.introOutroRegex.test(title);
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
  policy: CompiledAutoReviewPolicy,
): { decision: AutoReviewDecision; reason: string; completed: true } {
  if (durationSeconds < policy.minDurationSeconds) {
    if (matchesIntroOrOutro(title, policy)) {
      return { decision: 'pending', reason: policy.reasonCodes.short_duration_intro_outro, completed: true };
    }
    return { decision: 'delete', reason: policy.reasonCodes.short_duration, completed: true };
  }
  return { decision: 'pending', reason: policy.reasonCodes.passed, completed: true };
}

export function classifyProbeResult(
  probe: AvailabilityProbeResult | null | undefined,
  title: string | null | undefined,
  storedDurationSeconds: number | null,
  policy: CompiledAutoReviewPolicy,
): ClassificationOutcome {
  if (probe?.ok) {
    const probedDuration = normalizeStoredDurationSeconds(probe.durationSeconds);
    const effectiveDuration = storedDurationSeconds !== null ? storedDurationSeconds : probedDuration;
    const durationSource: 'stored' | 'fallback' | 'none' =
      storedDurationSeconds !== null ? 'stored' : probedDuration !== null ? 'fallback' : 'none';

    if (effectiveDuration !== null) {
      const classified = classifyDurationSeconds(effectiveDuration, title, policy);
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
      reason: policy.reasonCodes.transient_error,
      matchedKeyword: null,
      completed: false,
      durationSeconds: null,
      durationSource: 'none',
      availabilityProbed: true,
    };
  }

  const stderr = String(probe?.stderr || probe?.message || '');
  if (policy.permanentUnavailablePatterns.some(pattern => pattern.test(stderr))) {
    return {
      decision: 'delete',
      reason: policy.reasonCodes.unavailable,
      matchedKeyword: null,
      completed: true,
      durationSeconds: storedDurationSeconds,
      durationSource: storedDurationSeconds !== null ? 'stored' : 'none',
      availabilityProbed: true,
    };
  }

  if (policy.sessionRateLimitPatterns.some(pattern => pattern.test(stderr))) {
    return {
      decision: 'pending',
      reason: policy.reasonCodes.transient_error,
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
    reason: policy.reasonCodes.transient_error,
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
