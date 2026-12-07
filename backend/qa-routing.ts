import fs from 'node:fs';
import path from 'node:path';
import { AgentError, requireValue } from './config.ts';
import type { QaReasoningEffort, QaRequestCase } from './qa-types.ts';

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
  bugId: string;
  model: string;
  effort: QaReasoningEffort;
  attemptNumber: number;
  approvedBy: string;
  approvedAt: string;
}

export interface QaAwaitingModelApprovalRecord {
  status: 'AWAITING_MODEL_APPROVAL';
  bug_id: string;
  category: QaBugCategory;
  reproduction_evidence: string[];
  previous_attempts: { model: string; effort: QaReasoningEffort; outcome: string }[];
  escalation_reason: string;
  proposed_model: string;
  proposed_effort: QaReasoningEffort;
  escalation_count: number;
  next_action: string;
  recorded_at: string;
}

export interface QaProviderModelCatalogEntry {
  model: string;
  supportedEfforts: QaReasoningEffort[];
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
  const entry = catalog.find(item => item.model === route.model);
  if (!entry) return false;
  return entry.supportedEfforts.includes(route.effort);
}

export function resolveSupportedRoute(
  requested: QaModelRoute,
  catalog: QaProviderModelCatalogEntry[] | undefined,
  fallbacks?: Record<string, QaModelRoute>,
): { route: QaModelRoute; usedFallback: boolean; fallbackReason?: string } {
  if (!catalog || catalog.length === 0) {
    return { route: requested, usedFallback: false };
  }
  if (isModelSupportedByCatalog(requested, catalog)) {
    return { route: requested, usedFallback: false };
  }
  const configuredFallback = fallbacks?.[requested.model];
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
  return config.requireApprovalModels.includes(model);
}

export function assertModelInvocationApproved(params: {
  bugId: string;
  model: string;
  effort: QaReasoningEffort;
  attemptNumber: number;
  approval?: QaModelApprovalGrant | null;
  config?: QaRoutingConfig;
}): void {
  const cfg = params.config ?? DEFAULT_QA_ROUTING_CONFIG;
  if (!requiresHumanModelApproval(params.model, cfg)) return;
  const grant = params.approval;
  requireValue(
    grant
      && grant.bugId === params.bugId
      && grant.model === params.model
      && grant.effort === params.effort
      && grant.attemptNumber === params.attemptNumber
      && grant.approvedBy.trim().length > 0,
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

  const resolved = resolveSupportedRoute(baseRoute, params.catalog, cfg.fallbacks);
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
  fs.writeFileSync(filePath, `${JSON.stringify({ version: 1, items: records }, null, 2)}\n`, 'utf8');
}

export function loadAwaitingApprovalState(filePath: string): QaAwaitingModelApprovalRecord[] {
  if (!fs.existsSync(filePath)) return [];
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!raw || raw.version !== 1 || !Array.isArray(raw.items)) {
    throw new AgentError('INVALID_QA_APPROVAL_STATE');
  }
  return raw.items as QaAwaitingModelApprovalRecord[];
}
