import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_QA_ROUTING_CONFIG,
  QA_PROVIDER_AVAILABILITY,
  VERIFIED_CODEX_MODEL_CATALOG,
  approvePendingModelRequest,
  assertModelInvocationApproved,
  consumeApprovalGrant,
  findMatchingApprovalGrant,
  isProviderAutoRoutingEligible,
  loadQaApprovalStore,
  normalizeModelId,
  rejectPendingModelRequest,
  requiresHumanModelApproval,
  resolveBugRoute,
  resolveSupportedRoute,
  saveQaApprovalStore,
  upsertPendingApproval,
} from '../backend/qa-routing.ts';
import { buildProviderCommand, parseCodexJsonUsage } from '../backend/qa-providers.ts';
import { executeQaAgent, getQaPendingApprovals } from '../backend/qa-agent.ts';
import type { AgentConfig } from '../backend/config.ts';
import type { QaRequestCase, ResolvedQaConfig } from '../backend/qa-types.ts';

function sampleBug(overrides: Partial<QaRequestCase> = {}): QaRequestCase {
  return {
    case_id: 'BUG-001',
    muse_test_id: 'P-A01',
    reported_status: 'failed',
    title: 'Button spacing misaligned on Explore card',
    expected_behavior: 'Consistent padding',
    actual_behavior: 'Extra margin',
    steps: ['Open Explore'],
    evidence: ['screenshot.png'],
    source_reference: 'report.md#L1',
    failure_fingerprint: 'fp-1234',
    ...overrides,
  };
}

function sampleQaConfig(): ResolvedQaConfig {
  return {
    museParentFolderId: 'folder123',
    completionMarkerFile: 'run-summary.json',
    workspaceDir: 'A:/CODING/music-history-codex',
    defaultProvider: 'codex',
    defaultMode: 'investigate_only',
    authorization: {
      allowed_change_scopes: [],
      allowed_test_commands: [],
      allowed_test_environments: [],
    },
    maxBatchCases: 25,
    maxEvidenceBytes: 1024 * 1024,
    maxReportBytes: 1024 * 1024,
    providers: {
      codex: {
        executable: 'codex',
        timeoutMs: 60_000,
        remediationCapable: false,
        workspaceDir: 'A:/CODING/music-history-codex',
      },
      antigravity: {
        executable: 'agy',
        timeoutMs: 60_000,
        remediationCapable: false,
        workspaceDir: 'A:/CODING/music-history-antigravity',
      },
    },
  };
}

test('resolveSupportedRoute fails closed when catalog is missing or empty', () => {
  assert.throws(
    () => resolveSupportedRoute({ model: 'gpt-6-luna', effort: 'low' }, undefined),
    /QA_MODEL_CATALOG_UNVERIFIED/,
  );
  assert.throws(
    () => resolveSupportedRoute({ model: 'gpt-6-luna', effort: 'low' }, []),
    /QA_MODEL_CATALOG_UNVERIFIED/,
  );
});

test('resolveSupportedRoute accepts verified Codex routes and rejects unverified efforts/models', () => {
  const ok = resolveSupportedRoute({ model: 'gpt-6-luna', effort: 'low' }, VERIFIED_CODEX_MODEL_CATALOG);
  assert.equal(ok.route.model, 'gpt-6-luna');
  assert.equal(ok.usedFallback, false);

  assert.throws(
    () => resolveSupportedRoute({ model: 'gpt-6-luna', effort: 'high' }, VERIFIED_CODEX_MODEL_CATALOG),
    /QA_UNSUPPORTED_MODEL_ROUTE/,
  );
  assert.throws(
    () => resolveSupportedRoute({ model: 'gpt-9-unknown', effort: 'low' }, VERIFIED_CODEX_MODEL_CATALOG),
    /QA_UNSUPPORTED_MODEL_ROUTE/,
  );
});

test('GPT-6.2 Sol approval cannot be bypassed via aliases, prefixes, or config overrides', () => {
  const weakenedConfig = { ...DEFAULT_QA_ROUTING_CONFIG, requireApprovalModels: [] };
  for (const variant of ['gpt-6.2-sol', 'GPT-6.2-SOL', ' openai/gpt-6.2-sol ', 'codex/GPT-6.2-Sol']) {
    assert.equal(normalizeModelId(variant), 'gpt-6.2-sol');
    assert.equal(requiresHumanModelApproval(variant, weakenedConfig), true);
    assert.throws(
      () => assertModelInvocationApproved({
        bugId: 'BUG-001',
        model: variant,
        effort: 'medium',
        attemptNumber: 1,
        approval: null,
        config: weakenedConfig,
      }),
      /QA_MODEL_APPROVAL_REQUIRED/,
    );
  }
});

test('fallback to gpt-6.2-sol still requires human approval', () => {
  const cfg = {
    ...DEFAULT_QA_ROUTING_CONFIG,
    fallbacks: {
      'gpt-9-unverified': { model: 'gpt-6.2-sol', effort: 'medium' as const },
    },
  };
  const decision = resolveBugRoute({
    bug: sampleBug(),
    config: cfg,
    override: { model: 'gpt-9-unverified', effort: 'medium' },
    catalog: VERIFIED_CODEX_MODEL_CATALOG,
  });
  assert.equal(decision.usedFallback, true);
  assert.equal(decision.route.model, 'gpt-6.2-sol');
  assert.equal(decision.requiresApproval, true);
  assert.equal(decision.awaitingApprovalRecord?.status, 'AWAITING_MODEL_APPROVAL');
});

test('buildProviderCommand blocks unapproved gpt-6.2-sol on both codex and antigravity', () => {
  const cfg = sampleQaConfig();
  const baseInvocation = {
    mode: 'investigate_only' as const,
    workspaceDir: 'A:/CODING/music-history-codex',
    requestPath: 'A:/tmp/request.json',
    evidenceDir: 'A:/tmp/evidence',
    resultPath: 'A:/tmp/result.json',
    logDir: 'A:/tmp/logs',
    bugId: 'BUG-001',
    model: 'openai/GPT-6.2-SOL',
    reasoningEffort: 'high' as const,
    attemptNumber: 1,
  };

  assert.throws(
    () => buildProviderCommand(cfg, { ...baseInvocation, provider: 'codex' }, { platform: 'linux' }),
    /QA_MODEL_APPROVAL_REQUIRED/,
  );
  assert.throws(
    () => buildProviderCommand(cfg, { ...baseInvocation, provider: 'antigravity' }, { platform: 'linux' }),
    /QA_MODEL_APPROVAL_REQUIRED/,
  );
  assert.throws(
    () => buildProviderCommand(
      cfg,
      { ...baseInvocation, provider: 'codex', reasoningEffort: undefined },
      { platform: 'linux' },
    ),
    /QA_MODEL_APPROVAL_REQUIRED/,
  );
});

test('provider availability enables both codex and antigravity for automatic routing', () => {
  assert.equal(isProviderAutoRoutingEligible('codex'), true);
  assert.equal(isProviderAutoRoutingEligible('antigravity'), true);
  assert.equal(QA_PROVIDER_AVAILABILITY.antigravity.available, true);
});

test('approval store supports pause, single-use grant consumption, stale revision rejection, and reject', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-approval-'));
  const storePath = path.join(tmpDir, 'awaiting-approval.json');
  try {
    const store = loadQaApprovalStore(storePath);
    upsertPendingApproval(store, {
      status: 'AWAITING_MODEL_APPROVAL',
      bug_id: 'BUG-RLS-1',
      category: 'auth_rls',
      reproduction_evidence: ['rls.png'],
      previous_attempts: [],
      escalation_reason: 'Auth/RLS bug',
      proposed_model: 'gpt-6.2-sol',
      proposed_effort: 'high',
      attempt_number: 1,
      escalation_count: 0,
      base_revision: 'abc123',
      evidence_hash: 'hash-1',
      next_action: 'Approve',
      recorded_at: new Date().toISOString(),
    });
    saveQaApprovalStore(storePath, store);

    const reloaded = loadQaApprovalStore(storePath);
    const grant = approvePendingModelRequest(reloaded, { bugId: 'BUG-RLS-1', approvedBy: 'alice' });
    assert.equal(grant.model, 'gpt-6.2-sol');
    assert.equal(grant.effort, 'high');
    assert.equal(reloaded.pending.length, 0);

    // Stale base revision must not match
    assert.equal(
      findMatchingApprovalGrant(reloaded, {
        bugId: 'BUG-RLS-1',
        model: 'gpt-6.2-sol',
        effort: 'high',
        attemptNumber: 1,
        baseRevision: 'different-sha',
        evidenceHash: 'hash-1',
      }),
      null,
    );

    // Exact match succeeds once, then cannot be replayed after consumption
    const matched = findMatchingApprovalGrant(reloaded, {
      bugId: 'BUG-RLS-1',
      model: 'gpt-6.2-sol',
      effort: 'high',
      attemptNumber: 1,
      baseRevision: 'abc123',
      evidenceHash: 'hash-1',
    });
    assert.ok(matched);
    consumeApprovalGrant(reloaded, matched);
    assert.equal(
      findMatchingApprovalGrant(reloaded, {
        bugId: 'BUG-RLS-1',
        model: 'gpt-6.2-sol',
        effort: 'high',
        attemptNumber: 1,
        baseRevision: 'abc123',
        evidenceHash: 'hash-1',
      }),
      null,
    );

    // Rejection marks pending record REJECTED
    upsertPendingApproval(reloaded, {
      status: 'AWAITING_MODEL_APPROVAL',
      bug_id: 'BUG-RPC-2',
      category: 'supabase_rpc',
      reproduction_evidence: [],
      previous_attempts: [],
      escalation_reason: 'RPC bug',
      proposed_model: 'gpt-6.2-sol',
      proposed_effort: 'medium',
      attempt_number: 1,
      escalation_count: 0,
      next_action: 'Approve',
      recorded_at: new Date().toISOString(),
    });
    const rejected = rejectPendingModelRequest(reloaded, {
      bugId: 'BUG-RPC-2',
      rejectedBy: 'alice',
      reason: 'Use lower tier',
    });
    assert.equal(rejected.status, 'REJECTED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('executeQaAgent pauses gpt-6.2-sol bug in AWAITING_MODEL_APPROVAL while unrelated gpt-6-luna bug completes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-agent-v2-'));
  try {
    const config = {
      schemaVersion: 1,
      sync: { checkout: path.join(tmpDir, 'sync-repo'), executable: 'py', args: [], entryPoint: 'weekly_sync.py' },
      importer: { checkout: path.join(tmpDir, 'mh-main'), executable: 'node', args: [], prepareEntryPoint: 'scripts/prepare-song-csv.js', reviewEntryPoint: 'scripts/weekly-import-review.js' },
      storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
      server: { port: 4781 },
      scheduling: { enabled: false, dayOfWeek: null, localTime: null, timeZone: null, missedPolicy: 'manual-review' },
      qa: {
        museParentFolderId: 'parent-folder-1',
        completionMarkerFile: 'run-summary.json',
        defaultMode: 'investigate_only',
        routing: { mode: 'dynamic', maxEscalations: 2 },
        providers: {
          codex: { executable: 'codex', workspaceDir: path.join(tmpDir, 'mh-codex'), timeoutMs: 60_000, remediationCapable: false },
          antigravity: { executable: 'agy', workspaceDir: path.join(tmpDir, 'mh-agy'), timeoutMs: 60_000, remediationCapable: false },
        },
      },
    } as unknown as AgentConfig;

    const dispatched: { bugId?: string; model?: string; effort?: string }[] = [];
    const reportJson = JSON.stringify({
      cases: [
        {
          case_id: 'BUG-CSS-1',
          muse_test_id: 'P-C01',
          reported_status: 'failed',
          title: 'Icon padding misaligned',
          expected_behavior: '8px spacing',
          actual_behavior: '16px margin',
          evidence: [],
        },
        {
          case_id: 'BUG-RLS-1',
          muse_test_id: 'S-A01',
          reported_status: 'failed',
          title: 'RLS policy returns 403 unauthorized',
          expected_behavior: 'Authorized user can read row',
          actual_behavior: 'Permission denied',
          evidence: [],
        },
      ],
    });

    const report = await executeQaAgent({
      config,
      root: tmpDir,
      provider: 'codex',
      mode: 'investigate_only',
      prepareWorkspace: () => ({
        workspaceDir: path.join(tmpDir, 'mh-codex'),
        branchName: 'codex/muse-ai-test-fix-20261207_1335',
        baseRevision: '0123456789abcdef0123456789abcdef01234567',
        resumed: false,
      }),
      drive: {
        async getFolder() { return { id: 'parent-folder-1', name: 'Muse' }; },
        async listChildren(folderId: string) {
          if (folderId === 'parent-folder-1') {
            return [{ id: 'run-folder-1', name: '2026-12-07', mimeType: 'application/vnd.google-apps.folder', modifiedTime: '2026-12-07T12:00:00Z' }];
          }
          return [
            { id: 'marker-1', name: 'run-summary.json', mimeType: 'application/json' },
            { id: 'rep-1', name: 'results.json', mimeType: 'application/json' },
          ];
        },
        async downloadFile(file) {
          if (file.name === 'run-summary.json') return Buffer.from('{"status":"completed"}', 'utf8');
          return Buffer.from(reportJson, 'utf8');
        },
      },
      runner: {
        async run(inv) {
          dispatched.push({ bugId: inv.bugId, model: inv.model, effort: inv.reasoningEffort });
          const req = JSON.parse(fs.readFileSync(inv.requestPath, 'utf8'));
          const c = req.cases[0];
          const res = {
            schema_version: 1,
            run_id: req.run_id,
            batch_id: req.batch_id,
            source_run_id: req.source_run_id,
            execution_status: 'completed',
            base_revision: '0123456789abcdef0123456789abcdef01234567',
            cases: [{
              case_id: c.case_id,
              muse_test_id: c.muse_test_id,
              reported_status: c.reported_status,
              classification: 'confirmed_application_bug',
              reasoning_summary: 'Confirmed CSS spacing issue.',
              evidence: [],
              canonical_test_ids: [],
              root_cause_id: null,
              remediation_status: 'not_implemented',
              verification_status: 'not_run',
              deferred_reason: null,
              next_action: 'Fix spacing',
            }],
            root_causes: [],
            changed_files: [],
            verification: [],
            errors: [],
          };
          const raw = JSON.stringify(res);
          fs.writeFileSync(inv.resultPath, raw, 'utf8');
          return {
            provider: inv.provider,
            outcome: 'closed',
            exitCode: 0,
            signal: null,
            stdoutPath: path.join(inv.logDir, 'stdout.log'),
            stderrPath: path.join(inv.logDir, 'stderr.log'),
            resultExists: true,
            rawResultText: raw,
            possiblyMutated: false,
          };
        },
      },
    });

    assert.equal(report.status, 'partial');
    assert.deepEqual(dispatched, [{ bugId: 'BUG-CSS-1', model: 'gpt-6-luna', effort: 'low' }]);
    assert.equal(report.routing_telemetry?.length, 2);
    assert.equal(report.routing_telemetry?.[0]?.bug_id, 'BUG-CSS-1');
    assert.equal(report.routing_telemetry?.[0]?.input_tokens, 'unavailable');
    assert.equal(report.routing_telemetry?.[1]?.bug_id, 'BUG-RLS-1');
    assert.equal(report.routing_telemetry?.[1]?.final_status, 'AWAITING_MODEL_APPROVAL');
    const telemetryPath = path.join(tmpDir, 'runtime', 'logs', 'qa_agent', `${report.run_id}-telemetry.jsonl`);
    assert.equal(fs.existsSync(telemetryPath), true);
    const approvals = getQaPendingApprovals(config, tmpDir);
    assert.equal(approvals.pendingCount, 1);
    assert.equal(approvals.pending[0]?.bug_id, 'BUG-RLS-1');
    assert.equal(approvals.pending[0]?.proposed_model, 'gpt-6.2-sol');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseCodexJsonUsage sums turn.completed usage and returns undefined when absent', () => {
  const jsonl = [
    '{"type":"thread.started","thread_id":"t1"}',
    '{"type":"turn.completed","usage":{"input_tokens":100,"cached_input_tokens":40,"output_tokens":10,"reasoning_output_tokens":5}}',
    '{"type":"turn.completed","usage":{"input_tokens":50,"cached_input_tokens":10,"output_tokens":8,"reasoning_output_tokens":2}}',
  ].join('\n');
  assert.deepEqual(parseCodexJsonUsage(jsonl), {
    input: 150,
    output: 18,
    cached: 50,
    reasoning: 7,
  });
  assert.equal(parseCodexJsonUsage('plain text output without jsonl'), undefined);
});
