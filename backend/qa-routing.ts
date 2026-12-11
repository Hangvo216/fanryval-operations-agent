import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFile } from './checkpoint.ts';
import { AgentError, requireValue } from './config.ts';
import type { QaProviderName, QaReasoningEffort, QaRequestCase, QaRoutingSettingsConfig } from './qa-types.ts';

export type QaBugCategory =
  | 'css_styling'
  | 'text_translation'
  | 'responsive_layout'
  | 'button_modal'
  | 'filtering_sorting'
  | 'component_state'
  | 'blind_song_audio'
  | 'mini_quiz_gameplay'
  | 'daily_challenge_logic'
  | 'xp_badge_calculation'
  | 'supabase_rpc'
  | 'auth_rls'
  | 'multiplayer_sync'
  | 'unknown_ordinary'
  | 'uncertain_high_impact';

export interface QaModelRoute {
  model: string;
  effort: QaReasoningEffort;
}

export interface QaModelApprovalGrant {
  grantId?: string;
  bugId: string;
  model: string;
  effort: QaReasoningEffort;
  attemptNumber: number;
  approvedBy: string;
  approvedAt: string;
  baseRevision?: string;
  evidenceHash?: string;
  consumed?: boolean;
}

export interface QaAwaitingModelApprovalRecord {
  status: 'AWAITING_MODEL_APPROVAL' | 'REJECTED';
  bug_id: string;
  category: QaBugCategory;
  reproduction_evidence: string[];
  previous_attempts: { model: string; effort: QaReasoningEffort; outcome: string }[];
  escalation_reason: string;
  proposed_model: string;
  proposed_effort: QaReasoningEffort;
  attempt_number?: number;
  escalation_count: number;
  base_revision?: string;
  evidence_hash?: string;
  next_action: string;
  recorded_at: string;
  rejected_by?: string;
  rejection_reason?: string;
}

export interface QaApprovalStore {
  version: 1;
  pending: QaAwaitingModelApprovalRecord[];
  grants: QaModelApprovalGrant[];
}

export type QaModelVerificationStatus = 'verified' | 'unverified_approval_required' | 'unsupported';

export interface QaProviderModelCatalogEntry {
  model: string;
  supportedEfforts: QaReasoningEffort[];
  verificationStatus?: QaModelVerificationStatus;
  verifiedAt?: string;
  verifiedCli?: string;
}

export interface QaProviderAvailability {
  provider: QaProviderName;
  available: boolean;
  autoRoutingEligible: boolean;
  reason?: string;
}

export const QA_PROVIDER_AVAILABILITY: Record<QaProviderName, QaProviderAvailability> = {
  codex: {
    provider: 'codex',
    available: true,
    autoRoutingEligible: true,
  },
  antigravity: {
    provider: 'antigravity',
    available: true,
    autoRoutingEligible: true,
  },
};

export const MANDATORY_APPROVAL_MODELS = ['gpt-6.2-sol'] as const;

export const VERIFIED_CODEX_MODEL_CATALOG: QaProviderModelCatalogEntry[] = [
  {
    model: 'gpt-6-luna',
    supportedEfforts: ['low'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-07',
    verifiedCli: 'codex-cli 0.174.0',
  },
  {
    model: 'gpt-6.1-terra',
    supportedEfforts: ['medium'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-07',
    verifiedCli: 'codex-cli 0.174.0',
  },
  {
    model: 'gpt-5.6-terra',
    supportedEfforts: ['medium'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-07',
    verifiedCli: 'codex-cli 0.174.0',
  },
  {
    model: 'gpt-6-sol',
    supportedEfforts: ['medium'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-07',
    verifiedCli: 'codex-cli 0.174.0',
  },
  {
    model: 'gpt-6.2-sol',
    supportedEfforts: ['medium', 'high'],
    verificationStatus: 'unverified_approval_required',
    verifiedCli: 'codex-cli 0.174.0',
  },
];

export const VERIFIED_ANTIGRAVITY_MODEL_CATALOG: QaProviderModelCatalogEntry[] = [
  {
    model: 'gemini-4-neon-low',
    supportedEfforts: ['low'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
  {
    model: 'gemini-4-neon-medium',
    supportedEfforts: ['medium'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
  {
    model: 'gemini-4-carbon-medium',
    supportedEfforts: ['medium'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
  {
    model: 'gemini-4-hydrogen-low',
    supportedEfforts: ['low'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
  {
    model: 'gemini-4-hydrogen-medium',
    supportedEfforts: ['medium'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
  {
    model: 'gemini-4-hydrogen-high',
    supportedEfforts: ['high'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
  {
    model: 'claude-sonnet-5-5-medium',
    supportedEfforts: ['medium'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
  {
    model: 'claude-opus-5-5-medium',
    supportedEfforts: ['medium'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
  {
    model: 'claude-opus-5-5-high',
    supportedEfforts: ['high'],
    verificationStatus: 'verified',
    verifiedAt: '2026-12-08',
    verifiedCli: 'agy',
  },
];

export function normalizeModelId(model: string): string {
  const trimmed = model.trim().toLowerCase();
  const slashIdx = trimmed.lastIndexOf('/');
  return slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
}

export function isProviderAutoRoutingEligible(provider: QaProviderName): boolean {
  return QA_PROVIDER_AVAILABILITY[provider].autoRoutingEligible;
}

export interface QaRoutingConfig {
  mode: 'dynamic' | 'single_model';
  singleModel: QaModelRoute;
  unknownOrdinaryDefault: QaModelRoute;
  uncertainHighImpactDefault: QaModelRoute;
  maxEscalations: number;
  requireApprovalModels: string[];
  categories: Record<Exclude<QaBugCategory, 'unknown_ordinary' | 'uncertain_high_impact'>, QaModelRoute>;
  escalationLadder: QaModelRoute[];
  fallbacks?: Record<string, QaModelRoute>;
}

export const DEFAULT_QA_ROUTING_CONFIG: QaRoutingConfig = {
  mode: 'dynamic',
  singleModel: { model: 'gpt-6-sol', effort: 'medium' },
  unknownOrdinaryDefault: { model: 'gpt-6-sol', effort: 'medium' },
  uncertainHighImpactDefault: { model: 'gpt-6.2-sol', effort: 'high' },
  maxEscalations: 2,
  requireApprovalModels: ['gpt-6.2-sol'],
  categories: {
    css_styling: { model: 'gpt-6-luna', effort: 'low' },
    text_translation: { model: 'gpt-6-luna', effort: 'low' },
    responsive_layout: { model: 'gpt-6.1-terra', effort: 'medium' },
    button_modal: { model: 'gpt-5.6-terra', effort: 'medium' },
    filtering_sorting: { model: 'gpt-6.1-terra', effort: 'medium' },
    component_state: { model: 'gpt-6-sol', effort: 'medium' },
    blind_song_audio: { model: 'gpt-6-sol', effort: 'medium' },
    mini_quiz_gameplay: { model: 'gpt-6-sol', effort: 'medium' },
    daily_challenge_logic: { model: 'gpt-6-sol', effort: 'medium' },
    xp_badge_calculation: { model: 'gpt-6.2-sol', effort: 'medium' },
    supabase_rpc: { model: 'gpt-6.2-sol', effort: 'medium' },
    auth_rls: { model: 'gpt-6.2-sol', effort: 'high' },
    multiplayer_sync: { model: 'gpt-6.2-sol', effort: 'high' },
  },
  escalationLadder: [
    { model: 'gpt-6-luna', effort: 'low' },
    { model: 'gpt-6.1-terra', effort: 'medium' },
    { model: 'gpt-6-sol', effort: 'medium' },
    { model: 'gpt-6.2-sol', effort: 'medium' },
    { model: 'gpt-6.2-sol', effort: 'high' },
  ],
};

export const DEFAULT_ANTIGRAVITY_ROUTING_CONFIG: QaRoutingConfig = {
  mode: 'dynamic',
  singleModel: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
  unknownOrdinaryDefault: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
  uncertainHighImpactDefault: { model: 'gemini-4-neon-low', effort: 'low' },
  maxEscalations: 2,
  requireApprovalModels: [...MANDATORY_APPROVAL_MODELS],
  categories: {
    css_styling: { model: 'gemini-4-hydrogen-low', effort: 'low' },
    text_translation: { model: 'gemini-4-hydrogen-low', effort: 'low' },
    responsive_layout: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
    button_modal: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
    filtering_sorting: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
    component_state: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
    blind_song_audio: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
    mini_quiz_gameplay: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
    daily_challenge_logic: { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
    xp_badge_calculation: { model: 'gemini-4-neon-low', effort: 'low' },
    supabase_rpc: { model: 'gemini-4-neon-low', effort: 'low' },
    auth_rls: { model: 'claude-opus-5-5-medium', effort: 'medium' },
    multiplayer_sync: { model: 'claude-opus-5-5-medium', effort: 'medium' },
  },
  escalationLadder: [
    { model: 'gemini-4-hydrogen-low', effort: 'low' },
    { model: 'gemini-4-hydrogen-medium', effort: 'medium' },
    { model: 'gemini-4-neon-low', effort: 'low' },
    { model: 'claude-opus-5-5-medium', effort: 'medium' },
    { model: 'claude-opus-5-5-high', effort: 'high' },
  ],
};

const CATEGORY_RISK_RANK: Record<QaBugCategory, number> = {
  css_styling: 1,
  text_translation: 1,
  responsive_layout: 2,
  button_modal: 2,
  filtering_sorting: 2,
  component_state: 3,
  blind_song_audio: 3,
  mini_quiz_gameplay: 3,
  daily_challenge_logic: 3,
  unknown_ordinary: 3,
  xp_badge_calculation: 4,
  supabase_rpc: 4,
  auth_rls: 5,
  multiplayer_sync: 5,
  uncertain_high_impact: 5,
};

const CATEGORY_PATTERNS: { category: Exclude<QaBugCategory, 'unknown_ordinary' | 'uncertain_high_impact'>; pattern: RegExp }[] = [
  { category: 'multiplayer_sync', pattern: /\b(multiplayer|websocket|realtime|sync(?:hronization)?|room state|lobby|peer)\b/i },
  { category: 'auth_rls', pattern: /\b(rls|row level security|auth(?:entication|orization)?|login|sign[- ]?in|sign[- ]?out|session|jwt|permission denied|unauthorized|401|403)\b/i },
  { category: 'supabase_rpc', pattern: /\b(supabase|rpc|postgres|postgrest|stored procedure|sql function|pgrst)\b/i },
  { category: 'xp_badge_calculation', pattern: /\b(xp|axp|badge|achievement|shield|streak|progression|level calculation)\b/i },
  { category: 'daily_challenge_logic', pattern: /\b(daily challenge|daily_challenge|daily streak)\b/i },
  { category: 'mini_quiz_gameplay', pattern: /\b(mini[- ]?quiz|quiz gameplay|quiz question|quiz answer)\b/i },
  { category: 'blind_song_audio', pattern: /\b(blind[- ]?song|audio playback|audio player|preview audio|sound|mute|volume)\b/i },
  { category: 'component_state', pattern: /\b(state management|stale state|rerender|re-render|useeffect|usememo|context|hydration|react state)\b/i },
  { category: 'filtering_sorting', pattern: /\b(filter(?:ing)?|sort(?:ing)?|search results|order by|pagination)\b/i },
  { category: 'button_modal', pattern: /\b(button|modal|dialog|drawer|popup|popover|tooltip|click handler|close button)\b/i },
  { category: 'responsive_layout', pattern: /\b(responsive|mobile|viewport|breakpoint|overflow|horizontal scroll|layout shift|tablet)\b/i },
  { category: 'text_translation', pattern: /\b(translation|i18n|typo|copy|label text|wording|spelling|localization)\b/i },
  { category: 'css_styling', pattern: /\b(css|spacing|padding|margin|color|colour|icon|font|alignment|border|shadow|z-index)\b/i },
];

export function classifyQaBugCategory(bug: Pick<QaRequestCase, 'title' | 'expected_behavior' | 'actual_behavior' | 'steps' | 'source_reference' | 'muse_test_id'>): {
  category: QaBugCategory;
  matchedCategories: QaBugCategory[];
  rationale: string;
} {
  const corpus = [
    bug.title ?? '',
    bug.expected_behavior ?? '',
    bug.actual_behavior ?? '',
    ...(bug.steps ?? []),
    bug.source_reference ?? '',
    bug.muse_test_id ?? '',
  ].join('\n');

  const matched: QaBugCategory[] = [];
  for (const rule of CATEGORY_PATTERNS) {
    if (rule.pattern.test(corpus)) {
      matched.push(rule.category);
    }
  }

  if (matched.length > 0) {
    matched.sort((a, b) => CATEGORY_RISK_RANK[b] - CATEGORY_RISK_RANK[a]);
    const selected = matched[0]!;
    return {
      category: selected,
      matchedCategories: matched,
      rationale: matched.length > 1
        ? `Mixed-category bug (${matched.join(', ')}); selected highest-risk category '${selected}'.`
        : `Deterministic metadata match for category '${selected}'.`,
    };
  }

  if (/\b(data loss|corruption|billing|payment|account takeover|privilege|admin)\b/i.test(corpus)) {
    return {
      category: 'uncertain_high_impact',
      matchedCategories: [],
      rationale: 'Uncertain potentially high-impact data/authorization signal; routed conservatively for review.',
    };
  }

  return {
    category: 'unknown_ordinary',
    matchedCategories: [],
    rationale: 'No specific category matched; routed to unknown ordinary default.',
  };
}

export function isModelSupportedByCatalog(
  route: QaModelRoute,
  catalog: QaProviderModelCatalogEntry[],
): boolean {
  const normalizedTarget = normalizeModelId(route.model);
  const entry = catalog.find(item => normalizeModelId(item.model) === normalizedTarget);
  if (!entry) return false;
  if (entry.verificationStatus === 'unsupported') return false;
  return entry.supportedEfforts.includes(route.effort);
}

export function resolveSupportedRoute(
  requested: QaModelRoute,
  catalog: QaProviderModelCatalogEntry[] | undefined,
  fallbacks?: Record<string, QaModelRoute>,
): { route: QaModelRoute; usedFallback: boolean; fallbackReason?: string } {
  if (!catalog || catalog.length === 0) {
    throw new AgentError('QA_MODEL_CATALOG_UNVERIFIED');
  }
  if (isModelSupportedByCatalog(requested, catalog)) {
    return { route: requested, usedFallback: false };
  }
  const normalizedRequested = normalizeModelId(requested.model);
  const configuredFallback = fallbacks?.[requested.model] ?? fallbacks?.[normalizedRequested];
  if (configuredFallback && isModelSupportedByCatalog(configuredFallback, catalog)) {
    return {
      route: configuredFallback,
      usedFallback: true,
      fallbackReason: `Model '${requested.model}' (${requested.effort}) unsupported by provider catalog; using explicitly configured fallback '${configuredFallback.model}' (${configuredFallback.effort}).`,
    };
  }
  throw new AgentError('QA_UNSUPPORTED_MODEL_ROUTE');
}

export function requiresHumanModelApproval(
  model: string,
  config: QaRoutingConfig = DEFAULT_QA_ROUTING_CONFIG,
): boolean {
  const normalized = normalizeModelId(model);
  if ((MANDATORY_APPROVAL_MODELS as readonly string[]).includes(normalized)) {
    return true;
  }
  return config.requireApprovalModels.some(item => normalizeModelId(item) === normalized);
}

export function assertModelInvocationApproved(params: {
  bugId: string;
  model: string;
  effort: QaReasoningEffort | undefined;
  attemptNumber: number;
  approval?: QaModelApprovalGrant | null;
  config?: QaRoutingConfig;
}): void {
  const cfg = params.config ?? DEFAULT_QA_ROUTING_CONFIG;
  if (!requiresHumanModelApproval(params.model, cfg)) return;
  const grant = params.approval;
  requireValue(
    Boolean(params.effort)
      && Boolean(grant)
      && grant!.bugId.trim().length > 0
      && grant!.bugId === params.bugId
      && normalizeModelId(grant!.model) === normalizeModelId(params.model)
      && grant!.effort === params.effort
      && grant!.attemptNumber === params.attemptNumber
      && grant!.approvedBy.trim().length > 0,
    'QA_MODEL_APPROVAL_REQUIRED',
  );
}

export interface QaRouteDecision {
  bugId: string;
  category: QaBugCategory;
  route: QaModelRoute;
  rationale: string;
  overrideApplied: boolean;
  usedFallback: boolean;
  requiresApproval: boolean;
  awaitingApprovalRecord?: QaAwaitingModelApprovalRecord;
}

export function resolveBugRoute(params: {
  bug: QaRequestCase;
  config?: QaRoutingConfig;
  catalog?: QaProviderModelCatalogEntry[];
  override?: QaModelRoute;
  approval?: QaModelApprovalGrant | null;
  attemptNumber?: number;
  escalationCount?: number;
  previousAttempts?: { model: string; effort: QaReasoningEffort; outcome: string }[];
  escalationReason?: string;
}): QaRouteDecision {
  const cfg = params.config ?? DEFAULT_QA_ROUTING_CONFIG;
  const attemptNumber = params.attemptNumber ?? 1;
  const escalationCount = params.escalationCount ?? 0;
  const classified = classifyQaBugCategory(params.bug);

  let baseRoute: QaModelRoute;
  let rationale = classified.rationale;
  let overrideApplied = false;

  if (params.override) {
    baseRoute = params.override;
    overrideApplied = true;
    rationale = `Per-task override to ${params.override.model} (${params.override.effort}).`;
  } else if (cfg.mode === 'single_model') {
    baseRoute = cfg.singleModel;
    rationale = `Single-model mode (${cfg.singleModel.model} ${cfg.singleModel.effort}).`;
  } else if (classified.category === 'unknown_ordinary') {
    baseRoute = cfg.unknownOrdinaryDefault;
  } else if (classified.category === 'uncertain_high_impact') {
    baseRoute = cfg.uncertainHighImpactDefault;
  } else {
    baseRoute = cfg.categories[classified.category];
  }

  const resolved = resolveSupportedRoute(
    baseRoute,
    params.catalog ?? VERIFIED_CODEX_MODEL_CATALOG,
    cfg.fallbacks,
  );
  if (resolved.usedFallback && resolved.fallbackReason) {
    rationale = `${rationale} ${resolved.fallbackReason}`;
  }

  const needsApproval = requiresHumanModelApproval(resolved.route.model, cfg);
  let approved = !needsApproval;
  if (needsApproval) {
    try {
      assertModelInvocationApproved({
        bugId: params.bug.case_id,
        model: resolved.route.model,
        effort: resolved.route.effort,
        attemptNumber,
        approval: params.approval,
        config: cfg,
      });
      approved = true;
    } catch {
      approved = false;
    }
  }

  const awaitingApprovalRecord: QaAwaitingModelApprovalRecord | undefined = !approved
    ? {
        status: 'AWAITING_MODEL_APPROVAL',
        bug_id: params.bug.case_id,
        category: classified.category,
        reproduction_evidence: [...params.bug.evidence],
        previous_attempts: [...(params.previousAttempts ?? [])],
        escalation_reason: params.escalationReason ?? rationale,
        proposed_model: resolved.route.model,
        proposed_effort: resolved.route.effort,
        escalation_count: escalationCount,
        next_action: `Explicitly approve ${resolved.route.model} (${resolved.route.effort}) for bug ${params.bug.case_id} (attempt ${attemptNumber}), reject to keep blocked, or authorize a lower-tier route.`,
        recorded_at: new Date().toISOString(),
      }
    : undefined;

  return {
    bugId: params.bug.case_id,
    category: classified.category,
    route: resolved.route,
    rationale,
    overrideApplied,
    usedFallback: resolved.usedFallback,
    requiresApproval: needsApproval,
    ...(awaitingApprovalRecord ? { awaitingApprovalRecord } : {}),
  };
}

export type QaEscalationTrigger =
  | 'root_cause_unestablished'
  | 'verification_failed'
  | 'complexity_increased'
  | 'infrastructure_failure'
  | 'unavailable_credentials';

export function computeNextEscalationRoute(params: {
  currentRoute: QaModelRoute;
  escalationCount: number;
  trigger: QaEscalationTrigger;
  config?: QaRoutingConfig;
  catalog?: QaProviderModelCatalogEntry[];
}): { action: 'escalate'; nextRoute: QaModelRoute; requiresApproval: boolean } | { action: 'blocked'; reason: string } {
  const cfg = params.config ?? DEFAULT_QA_ROUTING_CONFIG;

  if (params.trigger === 'infrastructure_failure' || params.trigger === 'unavailable_credentials') {
    return { action: 'blocked', reason: `Do not escalate for ${params.trigger}; report as blocker.` };
  }
  if (params.escalationCount >= cfg.maxEscalations) {
    return { action: 'blocked', reason: `Escalation limit (${cfg.maxEscalations}) reached; human review required.` };
  }

  const ladder = cfg.escalationLadder;
  const currentIdx = ladder.findIndex(
    step => step.model === params.currentRoute.model && step.effort === params.currentRoute.effort,
  );
  const startIdx = currentIdx >= 0 ? currentIdx + 1 : 0;

  for (let i = startIdx; i < ladder.length; i++) {
    const candidate = ladder[i]!;
    if (!params.catalog || isModelSupportedByCatalog(candidate, params.catalog)) {
      return {
        action: 'escalate',
        nextRoute: candidate,
        requiresApproval: requiresHumanModelApproval(candidate.model, cfg),
      };
    }
  }

  return { action: 'blocked', reason: 'No higher supported route available on escalation ladder.' };
}

export interface QaRoutingAttemptTelemetry {
  bug_id: string;
  category: QaBugCategory;
  model: string;
  effort: QaReasoningEffort;
  input_tokens: number | 'unavailable';
  output_tokens: number | 'unavailable';
  cached_tokens: number | 'unavailable';
  reasoning_tokens: number | 'unavailable';
  quota_metrics: Record<string, unknown> | 'unavailable';
  elapsed_ms: number;
  escalation_count: number;
  test_outcome: 'passed' | 'failed' | 'not_run' | 'blocked';
  final_status: 'verified_fix' | 'AWAITING_MODEL_APPROVAL' | 'blocked' | 'failed' | 'investigated';
  rationale: string;
  override_applied: boolean;
}

export function buildAttemptTelemetry(params: {
  bugId: string;
  category: QaBugCategory;
  route: QaModelRoute;
  elapsedMs: number;
  escalationCount: number;
  testOutcome: QaRoutingAttemptTelemetry['test_outcome'];
  finalStatus: QaRoutingAttemptTelemetry['final_status'];
  rationale: string;
  overrideApplied: boolean;
  tokens?: Partial<{ input: number; output: number; cached: number; reasoning: number }>;
  quotaMetrics?: Record<string, unknown>;
}): QaRoutingAttemptTelemetry {
  return {
    bug_id: params.bugId,
    category: params.category,
    model: params.route.model,
    effort: params.route.effort,
    input_tokens: params.tokens?.input ?? 'unavailable',
    output_tokens: params.tokens?.output ?? 'unavailable',
    cached_tokens: params.tokens?.cached ?? 'unavailable',
    reasoning_tokens: params.tokens?.reasoning ?? 'unavailable',
    quota_metrics: params.quotaMetrics ?? 'unavailable',
    elapsed_ms: params.elapsedMs,
    escalation_count: params.escalationCount,
    test_outcome: params.testOutcome,
    final_status: params.finalStatus,
    rationale: params.rationale,
    override_applied: params.overrideApplied,
  };
}

export function saveAwaitingApprovalState(filePath: string, records: QaAwaitingModelApprovalRecord[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteFile(filePath, `${JSON.stringify({ version: 1, items: records }, null, 2)}\n`);
}

export function loadAwaitingApprovalState(filePath: string): QaAwaitingModelApprovalRecord[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!raw || raw.version !== 1 || !Array.isArray(raw.items)) {
    throw new AgentError('INVALID_QA_APPROVAL_STATE');
  }
  return raw.items as QaAwaitingModelApprovalRecord[];
}

export function resolveQaRoutingConfig(
  settings?: QaRoutingSettingsConfig,
  provider: QaProviderName = 'codex',
): {
  config: QaRoutingConfig;
  catalog: QaProviderModelCatalogEntry[];
} {
  const baseConfig = provider === 'antigravity'
    ? DEFAULT_ANTIGRAVITY_ROUTING_CONFIG
    : DEFAULT_QA_ROUTING_CONFIG;
  const catalog = settings?.modelCatalog
    ?? (provider === 'antigravity' ? VERIFIED_ANTIGRAVITY_MODEL_CATALOG : VERIFIED_CODEX_MODEL_CATALOG);
  const mergedCategories = {
    ...baseConfig.categories,
    ...(settings?.categories as Partial<QaRoutingConfig['categories']> | undefined),
  };
  const requestedSingle = settings?.singleModel;
  const singleModel = requestedSingle && isModelSupportedByCatalog(requestedSingle, catalog)
    ? requestedSingle
    : baseConfig.singleModel;
  return {
    config: {
      mode: settings?.mode ?? baseConfig.mode,
      singleModel,
      unknownOrdinaryDefault: settings?.unknownOrdinaryDefault ?? baseConfig.unknownOrdinaryDefault,
      uncertainHighImpactDefault: settings?.uncertainHighImpactDefault ?? baseConfig.uncertainHighImpactDefault,
      maxEscalations: settings?.maxEscalations ?? baseConfig.maxEscalations,
      requireApprovalModels: [...MANDATORY_APPROVAL_MODELS],
      categories: mergedCategories,
      escalationLadder: settings?.escalationLadder ?? baseConfig.escalationLadder,
      ...(settings?.fallbacks ? { fallbacks: settings.fallbacks } : {}),
    },
    catalog,
  };
}

export function loadQaApprovalStore(filePath: string): QaApprovalStore {
  if (!fs.existsSync(filePath)) {
    return { version: 1, pending: [], grants: [] };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!raw || raw.version !== 1 || !Array.isArray(raw.pending) || !Array.isArray(raw.grants)) {
    throw new AgentError('INVALID_QA_APPROVAL_STORE');
  }
  return raw as QaApprovalStore;
}

export function saveQaApprovalStore(filePath: string, store: QaApprovalStore): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteFile(filePath, `${JSON.stringify(store, null, 2)}\n`);
}

export function upsertPendingApproval(store: QaApprovalStore, record: QaAwaitingModelApprovalRecord): void {
  const idx = store.pending.findIndex(item => item.bug_id === record.bug_id);
  if (idx >= 0) {
    store.pending[idx] = record;
  } else {
    store.pending.push(record);
  }
}

export function findMatchingApprovalGrant(
  store: QaApprovalStore,
  params: {
    bugId: string;
    model: string;
    effort: QaReasoningEffort;
    attemptNumber: number;
    baseRevision?: string;
    evidenceHash?: string;
  },
): QaModelApprovalGrant | null {
  const targetModel = normalizeModelId(params.model);
  return store.grants.find(grant =>
    !grant.consumed
    && grant.bugId === params.bugId
    && normalizeModelId(grant.model) === targetModel
    && grant.effort === params.effort
    && grant.attemptNumber === params.attemptNumber
    && (!grant.baseRevision || !params.baseRevision || grant.baseRevision === params.baseRevision)
    && (!grant.evidenceHash || !params.evidenceHash || grant.evidenceHash === params.evidenceHash),
  ) ?? null;
}

export function approvePendingModelRequest(
  store: QaApprovalStore,
  params: { bugId: string; approvedBy: string },
): QaModelApprovalGrant {
  requireValue(params.approvedBy.trim().length > 0, 'QA_APPROVER_REQUIRED');
  const idx = store.pending.findIndex(item => item.bug_id === params.bugId && item.status === 'AWAITING_MODEL_APPROVAL');
  requireValue(idx >= 0, 'QA_PENDING_APPROVAL_NOT_FOUND');
  const pending = store.pending[idx]!;
  const grant: QaModelApprovalGrant = {
    grantId: `grant-${randomUUID().slice(0, 8)}`,
    bugId: pending.bug_id,
    model: pending.proposed_model,
    effort: pending.proposed_effort,
    attemptNumber: pending.attempt_number ?? (pending.previous_attempts.length + 1),
    approvedBy: params.approvedBy.trim(),
    approvedAt: new Date().toISOString(),
    ...(pending.base_revision ? { baseRevision: pending.base_revision } : {}),
    ...(pending.evidence_hash ? { evidenceHash: pending.evidence_hash } : {}),
    consumed: false,
  };
  store.grants.push(grant);
  store.pending.splice(idx, 1);
  return grant;
}

export function rejectPendingModelRequest(
  store: QaApprovalStore,
  params: { bugId: string; rejectedBy: string; reason?: string },
): QaAwaitingModelApprovalRecord {
  requireValue(params.rejectedBy.trim().length > 0, 'QA_APPROVER_REQUIRED');
  const pending = store.pending.find(item => item.bug_id === params.bugId && item.status === 'AWAITING_MODEL_APPROVAL');
  requireValue(pending, 'QA_PENDING_APPROVAL_NOT_FOUND');
  pending.status = 'REJECTED';
  pending.rejected_by = params.rejectedBy.trim();
  pending.rejection_reason = params.reason?.trim() || 'Rejected by human reviewer.';
  pending.next_action = 'Remains blocked until re-triaged or a lower-tier route is explicitly authorized.';
  return pending;
}

export function consumeApprovalGrant(store: QaApprovalStore, grant: QaModelApprovalGrant): void {
  const target = store.grants.find(g => (grant.grantId && g.grantId === grant.grantId) || g === grant);
  if (target) {
    target.consumed = true;
  }
}
