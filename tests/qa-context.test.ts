import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assembleQaContext, clearQaContextCache } from '../backend/qa-context.ts';
import { buildExecutorPrompt, validateQaResult } from '../backend/qa-contract.ts';
import { buildProviderCommand } from '../backend/qa-providers.ts';
import type { QaRemediationRequestV1, QaRequestCase, ResolvedQaConfig } from '../backend/qa-types.ts';

function createTempMhWorkspace(options: { includeNestedAgents?: boolean; omitMandatory?: string[] } = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-qa-ctx-'));
  const files: Record<string, string> = {
    'AGENTS.md': '# MH AGENTS\nMandatory baseline reading and rules.\n',
    'docs/qa/QA_REMEDIATION_EXECUTOR.md': '# Executor Guide\nWorkspace and scope rules.\n',
    'docs/qa/QA_REMEDIATION_CONTRACT.md': '# Contract v1\nRequest/result schema v1.\n',
    'tests/README_playwright.md': '# Playwright README\nMaster specs and naming.\n',
    'docs/qa/TESTING_HANDBOOK.md': '# Testing Handbook\nCoverage matrix.\n',
    'security/baseline/README.md': '# Security Baseline\nControls overview.\n',
    'security/baseline/security_controls.md': '# Security Controls\nRLS/RPC controls.\n',
    'security/baseline/security_findings.md': '# Security Findings\nHistorical findings.\n',
    'docs/user_progression.md': '# User Progression\nXP/AXP/shields.\n',
  };
  if (options.includeNestedAgents !== false) {
    files['.agents/AGENTS.md'] = '# Nested AGENTS\nNested repo instructions.\n';
  }
  const omitSet = new Set(options.omitMandatory ?? []);
  for (const [rel, content] of Object.entries(files)) {
    if (omitSet.has(rel)) continue;
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return dir;
}

function makeCase(overrides: Partial<QaRequestCase> = {}): QaRequestCase {
  return {
    case_id: 'case-001',
    muse_test_id: 'P-A03',
    reported_status: 'failed',
    title: 'Artist filter resets after pagination',
    expected_behavior: 'Active filter persists on next page',
    actual_behavior: 'Filter cleared on page 2',
    steps: ['Open /artists', 'Select genre filter', 'Click Load More'],
    evidence: ['case-001/screenshot.png'],
    source_reference: 'report.html#case-001',
    failure_fingerprint: 'fp-001',
    ...overrides,
  };
}

function makeResolvedConfig(workspaceDir: string, contextMode: 'optimized' | 'full' = 'optimized'): ResolvedQaConfig {
  return {
    museParentFolderId: null,
    completionMarkerFile: null,
    workspaceDir,
    defaultProvider: 'codex',
    defaultMode: 'investigate_only',
    contextMode,
    authorization: {
      allowed_change_scopes: [],
      allowed_test_commands: [],
      allowed_test_environments: [],
    },
    maxBatchCases: 25,
    maxEvidenceBytes: 10 * 1024 * 1024,
    maxReportBytes: 5 * 1024 * 1024,
    providers: {
      codex: {
        executable: 'codex',
        timeoutMs: 900_000,
        remediationCapable: false,
        workspaceDir,
        model: 'gpt-6-sol',
        reasoningEffort: 'medium',
      },
      antigravity: {
        executable: 'agy',
        timeoutMs: 900_000,
        remediationCapable: false,
        workspaceDir,
      },
    },
  };
}

test('assembleQaContext selects targeted domain context, preserves mandatory rules, and avoids blanket reads', () => {
  clearQaContextCache();
  const ws = createTempMhWorkspace({ includeNestedAgents: true });
  try {
    const uiCtx = assembleQaContext({
      workspaceDir: ws,
      bugCase: makeCase({ title: 'Button modal alignment broken on mobile viewport' }),
    });
    assert.equal(uiCtx.mode, 'optimized');
    assert.deepEqual(uiCtx.selectedDomains, ['ui_route_responsive']);
    assert.equal(uiCtx.securitySensitive, false);
    assert.equal(uiCtx.cacheHit, false);
    assert.ok(uiCtx.coreBrief.includes('.agents/AGENTS.md@'), 'nested AGENTS.md should be fingerprinted');
    assert.ok(uiCtx.coreBrief.includes('UNSAFE_WORKTREE'), 'workspace safeguard preserved');
    assert.ok(uiCtx.coreBrief.includes('Playwright Impact Assessment'), 'Playwright impact assessment preserved');
    assert.ok(uiCtx.coreBrief.includes('Do NOT blanket-read'), 'explicitly forbids blanket doc reads');
    assert.ok(uiCtx.estimatedCoreTokens <= 1500, `core brief should stay compact (got ${uiCtx.estimatedCoreTokens})`);

    const prompt = buildExecutorPrompt({
      workspaceDir: ws,
      requestPath: path.join(ws, 'req.json'),
      evidenceDir: path.join(ws, 'ev'),
      resultPath: path.join(ws, 'res.json'),
      mode: 'investigate_only',
      bugId: 'case-001',
      context: uiCtx,
    });
    assert.ok(prompt.startsWith('## QA Core Policy Brief'), 'stable core prefix must come first');
    assert.ok(!prompt.includes('Mandatory pre-reading before inspecting or editing any code:'), 'no blanket pre-reading list');
    assert.ok(!prompt.includes('muse_qa_validation_playbook.md'), 'does not reference missing playbook');

    // Second bug on same unchanged workspace reuses cached core extract
    const gameCtx = assembleQaContext({
      workspaceDir: ws,
      bugCase: makeCase({
        title: 'Blind song audio playback muted after round 2',
        expected_behavior: 'Audio plays on round 2',
        actual_behavior: 'Audio stays silent',
        steps: ['Start blind song', 'Advance to round 2'],
      }),
    });
    assert.equal(gameCtx.cacheHit, true);
    assert.deepEqual(gameCtx.selectedDomains, ['gameplay']);
    assert.equal(gameCtx.coreBrief, uiCtx.coreBrief, 'stable core prefix identical across bugs');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('assembleQaContext invalidates cache on dirty working-tree content changes', () => {
  clearQaContextCache();
  const ws = createTempMhWorkspace();
  try {
    const first = assembleQaContext({ workspaceDir: ws, bugCase: makeCase() });
    assert.equal(first.cacheHit, false);

    const second = assembleQaContext({ workspaceDir: ws, bugCase: makeCase() });
    assert.equal(second.cacheHit, true);

    // Mutate a tracked mandatory source file
    fs.appendFileSync(path.join(ws, 'docs/qa/QA_REMEDIATION_EXECUTOR.md'), '\n# Dirty edit\n', 'utf8');
    const third = assembleQaContext({ workspaceDir: ws, bugCase: makeCase() });
    assert.equal(third.cacheHit, false, 'cache must invalidate when source content changes');
    assert.notEqual(third.coreBrief, first.coreBrief, 'fingerprint in core brief must update');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('assembleQaContext handles progression, security-sensitive, multi-domain, and unknown fallbacks', () => {
  clearQaContextCache();
  const ws = createTempMhWorkspace();
  try {
    const xpCtx = assembleQaContext({
      workspaceDir: ws,
      bugCase: makeCase({ title: 'XP and badge reward doubled after streak completion' }),
    });
    assert.ok(xpCtx.selectedDomains.includes('progression_rewards'));
    assert.equal(xpCtx.securitySensitive, true);
    assert.ok(xpCtx.domainBrief.includes('docs/user_progression.md'));
    assert.ok(xpCtx.domainBrief.includes('security/baseline/security_controls.md'));

    const rlsCtx = assembleQaContext({
      workspaceDir: ws,
      bugCase: makeCase({ title: 'Supabase RPC returns 403 unauthorized due to RLS policy' }),
    });
    assert.ok(rlsCtx.selectedDomains.includes('database_security'));
    assert.equal(rlsCtx.securitySensitive, true);
    assert.ok(rlsCtx.domainBrief.includes('security/baseline/security_findings.md'));

    const multiCtx = assembleQaContext({
      workspaceDir: ws,
      bugCase: makeCase({ title: 'Admin moderation modal fails with 403 RLS error on mobile viewport' }),
    });
    assert.ok(multiCtx.selectedDomains.length >= 2);
    assert.equal(multiCtx.securitySensitive, true);
    assert.ok(multiCtx.expansionReasons.some(r => r.includes('privileged/admin')));
    assert.ok(multiCtx.expansionReasons.some(r => r.includes('multi-domain')));

    const unknownCtx = assembleQaContext({
      workspaceDir: ws,
      bugCase: makeCase({
        title: 'Unexpected blank screen on obscure page',
        expected_behavior: 'Page renders',
        actual_behavior: 'Blank screen',
        steps: ['Open page'],
      }),
    });
    assert.equal(unknownCtx.category, 'unknown_ordinary');
    assert.ok(unknownCtx.selectedDomains.includes('admin_crosscutting'));
    assert.ok(unknownCtx.expansionReasons.some(r => r.includes('conservative fallback')));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('missing mandatory sources fail closed in assembleQaContext and trigger safe full-context fallback in buildProviderCommand', () => {
  clearQaContextCache();
  const ws = createTempMhWorkspace({ omitMandatory: ['docs/qa/QA_REMEDIATION_CONTRACT.md'] });
  try {
    assert.throws(
      () => assembleQaContext({ workspaceDir: ws, bugCase: makeCase() }),
      (err: unknown) => err instanceof Error && 'code' in err && (err as { code: string }).code === 'QA_CONTEXT_MISSING_MANDATORY_SOURCE',
    );

    const cfg = makeResolvedConfig(ws, 'optimized');
    const cmd = buildProviderCommand(cfg, {
      provider: 'codex',
      mode: 'investigate_only',
      workspaceDir: ws,
      requestPath: path.join(ws, 'req.json'),
      evidenceDir: path.join(ws, 'ev'),
      resultPath: path.join(ws, 'res.json'),
      logDir: path.join(ws, 'logs'),
      bugId: 'case-001',
      bugCase: makeCase(),
    }, { platform: 'linux' });

    assert.ok(cmd.stdinPrompt?.includes('Mandatory pre-reading before inspecting or editing any code:'), 'must safely fall back to full-context source loading');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('explicit contextMode full emits legacy full-context prompt and v1 result contract remains compatible', () => {
  clearQaContextCache();
  const ws = createTempMhWorkspace();
  try {
    const cfg = makeResolvedConfig(ws, 'full');
    const cmd = buildProviderCommand(cfg, {
      provider: 'codex',
      mode: 'investigate_only',
      workspaceDir: ws,
      requestPath: path.join(ws, 'req.json'),
      evidenceDir: path.join(ws, 'ev'),
      resultPath: path.join(ws, 'res.json'),
      logDir: path.join(ws, 'logs'),
      bugId: 'case-001',
      bugCase: makeCase(),
    }, { platform: 'linux' });
    assert.ok(cmd.stdinPrompt?.includes('Mandatory pre-reading before inspecting or editing any code:'));

    const req: QaRemediationRequestV1 = {
      schema_version: 1,
      run_id: 'run-1',
      batch_id: 'batch-1',
      source_run_id: 'src-1',
      mode: 'investigate_only',
      authorization: { allowed_change_scopes: [], allowed_test_commands: [], allowed_test_environments: [] },
      cases: [makeCase()],
    };
    const res = validateQaResult({
      schema_version: 1,
      run_id: 'run-1',
      batch_id: 'batch-1',
      source_run_id: 'src-1',
      execution_status: 'completed',
      base_revision: 'abc123',
      cases: [{
        case_id: 'case-001',
        muse_test_id: 'P-A03',
        reported_status: 'failed',
        classification: 'confirmed_application_bug',
        reasoning_summary: 'Verified filter reset bug.',
        evidence: ['case-001/screenshot.png'],
        canonical_test_ids: ['guest:Artist-03'],
        root_cause_id: 'RC-01',
        remediation_status: 'not_implemented',
        verification_status: 'not_run',
        deferred_reason: 'investigate_only mode',
        next_action: 'Re-run in remediate_confirmed',
      }],
      root_causes: [{
        root_cause_id: 'RC-01',
        case_ids: ['case-001'],
        description: 'Filter state reset on pagination',
        evidence: ['src/pages/ArtistsPage.jsx'],
        changed_files: [],
        solution_summary: 'Preserve filter state',
      }],
      changed_files: [],
      verification: [],
      errors: [],
    }, req);
    assert.equal(res.valid, true);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
