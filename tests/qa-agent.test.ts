import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { executeQaAgent, findConclusivelyHandledPrior, getQaDeferredQueue, getQaStatus } from '../backend/qa-agent.ts';
import { validateQaRequest, validateQaResult } from '../backend/qa-contract.ts';
import { selectLatestCompletedMuseRun } from '../backend/qa-drive.ts';
import type { QaDriveClient, QaDriveItem } from '../backend/qa-drive.ts';
import { parseMuseReportFile } from '../backend/qa-parser.ts';
import {
  buildProviderCommand,
  buildSanitizedProviderEnv,
  createCliProviderRunner,
  extractJsonResultFromOutput,
  resolveProviderExecutable,
} from '../backend/qa-providers.ts';
import {
  assertValidMhOrigin,
  buildRemediationBranchName,
  isAllowedMhOriginUrl,
  prepareNewQaWorkspace,
  REQUIRED_MH_CONTRACT_PATHS,
  verifyMhContractAtCommit,
  verifyMhContractFiles,
} from '../backend/qa-workspace.ts';
import { isAllowedFocusedTestCommand, resolveQaConfig, validateConfig } from '../backend/config.ts';
import type { AgentConfig } from '../backend/config.ts';
import {
  buildAttemptTelemetry,
  computeNextEscalationRoute,
  DEFAULT_QA_ROUTING_CONFIG,
  loadAwaitingApprovalState,
  resolveBugRoute,
  saveAwaitingApprovalState,
} from '../backend/qa-routing.ts';
import type { QaProviderModelCatalogEntry } from '../backend/qa-routing.ts';
import type { QaLedger, QaRemediationRequestV1, QaRemediationResultV1, QaRequestCase } from '../backend/qa-types.ts';

function makeTempConfig(root: string, workspaceDir: string, overrides?: Partial<NonNullable<AgentConfig['qa']>>): AgentConfig {
  fs.mkdirSync(path.join(root, 'runtime', 'state'), { recursive: true });
  fs.mkdirSync(path.join(root, 'runtime', 'logs'), { recursive: true });
  const syncCheckout = path.join(root, 'sync-checkout');
  fs.mkdirSync(syncCheckout, { recursive: true });
  return {
    schemaVersion: 1,
    sync: { checkout: syncCheckout, executable: path.join(root, 'python.exe'), args: [], entryPoint: 'weekly_sync.py' },
    importer: {
      checkout: workspaceDir,
      executable: process.execPath,
      args: [],
      prepareEntryPoint: 'scripts/prepare-song-csv.js',
      reviewEntryPoint: 'scripts/weekly-import-review.js',
    },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 4781 },
    scheduling: { enabled: false },
    qa: {
      museParentFolderId: 'parent-folder-1',
      completionMarkerFile: 'run-summary.json',
      workspaceDir,
      defaultProvider: 'codex',
      defaultMode: 'investigate_only',
      authorization: {
        allowed_change_scopes: [],
        allowed_test_commands: [],
        allowed_test_environments: [],
      },
      ...overrides,
    },
  };
}

function makeFakeDrive(
  folders: { item: QaDriveItem; children: { item: QaDriveItem; content: Buffer }[] }[],
): QaDriveClient {
  const fileContents = new Map<string, Buffer>();
  const childrenMap = new Map<string, QaDriveItem[]>();
  childrenMap.set('parent-folder-1', folders.map(f => f.item));
  for (const folder of folders) {
    childrenMap.set(folder.item.id, folder.children.map(c => c.item));
    for (const child of folder.children) fileContents.set(child.item.id, child.content);
  }
  return {
    async getFolder(folderId: string) {
      return { id: folderId, name: 'Muse Reports' };
    },
    async listChildren(folderId: string) {
      return childrenMap.get(folderId) ?? [];
    },
    async downloadFile(file: QaDriveItem) {
      const buf = fileContents.get(file.id);
      if (!buf) throw new Error(`Missing fake file ${file.id}`);
      return buf;
    },
  };
}

test('selectLatestCompletedMuseRun skips incomplete runs and selects latest completed by metadata', async () => {
  const drive = makeFakeDrive([
    {
      item: { id: 'run-incomplete', name: '2026-12-06-live', mimeType: 'application/vnd.google-apps.folder' },
      children: [{
        item: { id: 'f1', name: 'run-summary.json', mimeType: 'application/json' },
        content: Buffer.from(JSON.stringify({ status: 'in_progress', cases: [] })),
      }],
    },
    {
      item: { id: 'run-complete', name: '2026-12-05-prod', mimeType: 'application/vnd.google-apps.folder' },
      children: [{
        item: { id: 'f2', name: 'run-summary.json', mimeType: 'application/json' },
        content: Buffer.from(JSON.stringify({ status: 'completed', completed_at: '2026-12-05T12:00:00Z', cases: [] })),
      }],
    },
  ]);

  const { selected, skippedIncomplete } = await selectLatestCompletedMuseRun(drive, 'parent-folder-1', 'run-summary.json', 1024 * 1024);
  assert.equal(selected.folder.id, 'run-complete');
  assert.equal(skippedIncomplete.length, 1);
  assert.equal(skippedIncomplete[0]?.folderId, 'run-incomplete');
});

test('parseMuseReportFile extracts failed and blocked cases, preserves missing IDs/evidence, and drops traversal paths', () => {
  const json = JSON.stringify({
    status: 'completed',
    cases: [
      { case_id: 'c1', muse_test_id: 'P-A03', status: 'failed', title: 'Filter bug', evidence: ['c1/shot.png', '../secret.env'] },
      { status: 'blocked', title: 'Login timeout' },
      { case_id: 'c3', status: 'passed', title: 'Healthy route' },
    ],
  });
  const parsed = parseMuseReportFile('run-summary.json', Buffer.from(json, 'utf8'));
  assert.equal(parsed.totalCasesObserved, 3);
  assert.equal(parsed.failedCount, 1);
  assert.equal(parsed.blockedCount, 1);
  assert.equal(parsed.passedOrOtherCount, 1);
  assert.equal(parsed.cases.length, 2);
  assert.deepEqual(parsed.cases[0]?.evidence, ['c1/shot.png']);
  assert.equal(parsed.cases[1]?.muse_test_id, null);
  assert.deepEqual(parsed.cases[1]?.evidence, []);
  assert.ok(parsed.parseIssues.some(i => i.code === 'UNSAFE_EVIDENCE_PATH_DROPPED'));
});

test('parseMuseReportFile parses Muse *_failed.md Markdown reports and excludes Resolved sections', () => {
  const md = [
    '# FanRyval Production QA — Run 11 — Failed Report (20261204_164917)',
    'Totals: **197 PASS, 1 FAIL, 1 BLOCKED**.',
    '',
    '## Issues (still failing)',
    '',
    '### P-M10 — guest:Games-10',
    '- **Status:** FAIL',
    '- **Expected:** Different artists per mode.',
    '- **Actual:** Same 8 artists in every mode.',
    '- **Reproduce:**',
    '  - 1. Go to /games.',
    '  - 2. Click each mode filter.',
    '- **Screenshot:** Browser session screenshot (not a retrievable file).',
    '',
    '### S-B01 — signedin:Auth-01',
    '- **Status:** BLOCKED',
    '- **Expected:** Login succeeds.',
    '- **Actual:** Runner timed out.',
    '',
    '## Resolved since run 10 (1 fix)',
    '### P-OLD — guest:Old-01',
    '- **Status:** FAIL',
  ].join('\n');
  const parsed = parseMuseReportFile('20261204_164917_failed.md', Buffer.from(md, 'utf8'));
  assert.equal(parsed.failedCount, 1);
  assert.equal(parsed.blockedCount, 1);
  assert.equal(parsed.passedOrOtherCount, 197);
  assert.equal(parsed.cases.length, 2);
  assert.equal(parsed.cases[0]?.muse_test_id, 'P-M10');
  assert.deepEqual(parsed.cases[0]?.steps, ['Go to /games.', 'Click each mode filter.']);
  assert.deepEqual(parsed.cases[0]?.evidence, []);
  assert.equal(parsed.cases[1]?.reported_status, 'blocked');
});

test('validateQaRequest rejects path traversal and validateQaResult enforces investigate_only and completeness', () => {
  const badReq: QaRemediationRequestV1 = {
    schema_version: 1,
    run_id: 'r1',
    batch_id: 'b1',
    source_run_id: 's1',
    mode: 'investigate_only',
    authorization: { allowed_change_scopes: [], allowed_test_commands: [], allowed_test_environments: [] },
    cases: [{
      case_id: 'c1',
      muse_test_id: 'P-A03',
      reported_status: 'failed',
      title: 'T',
      expected_behavior: null,
      actual_behavior: null,
      steps: null,
      evidence: ['../escape.txt'],
      source_reference: null,
      failure_fingerprint: 'fp-1',
    }],
  };
  const reqCheck = validateQaRequest(badReq);
  assert.equal(reqCheck.valid, false);
  assert.ok(reqCheck.errors.some(e => e.code === 'PATH_TRAVERSAL'));

  const goodReq: QaRemediationRequestV1 = { ...badReq, cases: [{ ...badReq.cases[0]!, evidence: ['c1/shot.png'] }] };
  const badRes: QaRemediationResultV1 = {
    schema_version: 1,
    run_id: 'r1',
    batch_id: 'b1',
    source_run_id: 's1',
    execution_status: 'completed',
    base_revision: 'abc123',
    cases: [{
      case_id: 'c1',
      muse_test_id: 'P-A03',
      reported_status: 'failed',
      classification: 'confirmed_application_bug',
      reasoning_summary: 'Found bug',
      evidence: ['c1/shot.png'],
      canonical_test_ids: ['guest:Artist-03'],
      root_cause_id: null,
      remediation_status: 'implemented',
      verification_status: 'not_run',
      deferred_reason: null,
      next_action: null,
    }],
    root_causes: [],
    changed_files: ['src/App.jsx'],
    verification: [],
    errors: [],
  };
  const resCheck = validateQaResult(badRes, goodReq);
  assert.equal(resCheck.valid, false);
  assert.ok(resCheck.errors.some(e => e.code === 'UNAUTHORIZED_MUTATION'));
  assert.ok(resCheck.errors.some(e => e.code === 'UNAUTHORIZED_REMEDIATION'));
});

test('deduplication never skips unverified fixes or changed revisions', () => {
  const ledger: QaLedger = {
    version: 1,
    runs: [],
    deferred: [],
    cases: [{
      case_id: 'c1',
      muse_test_id: 'P-A03',
      reported_status: 'failed',
      source_run_id: 'src-1',
      failure_fingerprint: 'fp-1',
      evidence_hash: 'ev-1',
      base_revision: 'rev-1',
      classification: 'confirmed_application_bug',
      remediation_status: 'implemented',
      verification_status: 'not_run',
      run_id: 'prior-1',
      updated_at: '2026-12-06T00:00:00Z',
    }],
  };
  const candidate = {
    case_id: 'c1',
    muse_test_id: 'P-A03',
    reported_status: 'failed' as const,
    title: 'Bug',
    expected_behavior: null,
    actual_behavior: null,
    steps: null,
    evidence: [],
    source_reference: null,
    failure_fingerprint: 'fp-1',
  };
  assert.equal(
    findConclusivelyHandledPrior(ledger, candidate, { sourceRunId: 'src-1', evidenceHash: 'ev-1', baseRevision: 'rev-1' }),
    null,
  );
});

test('provider adapter strips Drive/Pulse secrets and blocks remediation when remediationCapable is false', () => {
  const env = buildSanitizedProviderEnv({
    PATH: '/usr/bin',
    GOOGLE_APPLICATION_CREDENTIALS: '/secret/sa.json',
    PULSE_LOCAL_ADMIN_PASSWORD: 'secret',
  });
  assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS, undefined);
  assert.equal(env.PULSE_LOCAL_ADMIN_PASSWORD, undefined);
  assert.equal(env.PATH, '/usr/bin');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-qa-prov-'));
  const cfg = resolveQaConfig(makeTempConfig(tmp, tmp));
  assert.throws(() => buildProviderCommand(cfg, {
    provider: 'codex',
    mode: 'remediate_confirmed',
    workspaceDir: tmp,
    requestPath: path.join(tmp, 'req.json'),
    evidenceDir: path.join(tmp, 'ev'),
    resultPath: path.join(tmp, 'res.json'),
    logDir: tmp,
  }));
});

function createTempMhGitWorkspace(root: string): { workspaceDir: string; originDir: string } {
  const originDir = path.join(root, 'origin-mh.git');
  const seedDir = path.join(root, 'seed-mh');
  const workspaceDir = path.join(root, 'mh-codex');
  fs.mkdirSync(originDir, { recursive: true });
  fs.mkdirSync(seedDir, { recursive: true });
  execFileSync('git', ['init', '--bare', originDir], { stdio: 'ignore' });
  execFileSync('git', ['init', '-b', 'main', seedDir], { stdio: 'ignore' });
  execFileSync('git', ['-C', seedDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore' });
  execFileSync('git', ['-C', seedDir, 'config', 'user.name', 'Test'], { stdio: 'ignore' });
  for (const rel of REQUIRED_MH_CONTRACT_PATHS) {
    const full = path.join(seedDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, rel.endsWith('.json') ? '{}\n' : '# doc\n');
  }
  execFileSync('git', ['-C', seedDir, 'add', '.'], { stdio: 'ignore' });
  execFileSync('git', ['-C', seedDir, 'commit', '-m', 'init'], { stdio: 'ignore' });
  execFileSync('git', ['-C', seedDir, 'remote', 'add', 'origin', originDir], { stdio: 'ignore' });
  execFileSync('git', ['-C', seedDir, 'push', '-u', 'origin', 'main'], { stdio: 'ignore' });
  execFileSync('git', ['clone', '--branch', 'main', originDir, workspaceDir], { stdio: 'ignore' });
  return { workspaceDir, originDir };
}

test('execution policy helpers enforce branch naming, focused test commands, and clean workspace baseline', () => {
  const sampleDate = new Date(2026, 11, 7, 0, 24);
  assert.equal(buildRemediationBranchName('codex', sampleDate), 'codex/muse-ai-test-fix-20261207_0024');
  assert.equal(buildRemediationBranchName('antigravity', sampleDate), 'anti/muse-ai-test-fix-20261207_0024');

  assert.equal(
    isAllowedFocusedTestCommand('npx playwright test --config=playwright.signedin.config.js --project=desktop tests/signedin/profile.spec.js -g "Profile-01"'),
    true,
  );
  assert.equal(
    isAllowedFocusedTestCommand('npx playwright test --config=playwright.guest.config.js --project=desktop tests/guest/homepage.spec.js -g "Homepage-01"'),
    true,
  );
  assert.equal(
    isAllowedFocusedTestCommand('npx playwright test --project=chromium tests/admin/admin.spec.js -g "Admin-01"'),
    true,
  );
  assert.equal(isAllowedFocusedTestCommand('npx vitest run src/pages/__tests__/AboutPage.test.jsx'), true);
  assert.equal(isAllowedFocusedTestCommand('npx vitest run --config vitest.integration.config.js tests/integration/auth.test.js'), true);
  assert.equal(isAllowedFocusedTestCommand('npx eslint src/App.jsx tests/signedin/profile.spec.js'), true);
  assert.equal(isAllowedFocusedTestCommand('node scripts/qa-remediation-contract.js validate-request --request req.json --evidence-dir ev'), true);
  assert.equal(isAllowedFocusedTestCommand('node scripts/qa-remediation-contract.js validate-result --request req.json --result res.json'), true);
  assert.equal(isAllowedFocusedTestCommand('node --test scripts/__tests__/qa-remediation-contract.test.js'), true);

  // Broad suites, missing selectors, regex expansion, shell/env/path injection must be rejected
  for (const bad of [
    'npm test',
    'npm run test:e2e',
    'npm run test:e2e:browsers',
    'npm run test:guest:all-projects',
    'npm run test:signedin:all-projects',
    'npm run test:db:all',
    'npm run test:unit:ci',
    'npx playwright test',
    'npx playwright test tests/signedin/profile.spec.js -g "Profile-01"',
    'npx playwright test --config=playwright.signedin.config.js --project=desktop tests/signedin/profile.spec.js -g ".*"',
    'npx playwright test --config=playwright.signedin.config.js --project=desktop tests/signedin/*.spec.js -g "Profile-01"',
    'npx supabase db push',
    'npx supabase db reset',
    'node -e "console.log(1)"',
    'PLAYWRIGHT_TARGET=fanryval npx playwright test --config=playwright.guest.config.js --project=desktop tests/guest/homepage.spec.js -g "Homepage-01"',
    'npx vitest run ../outside.test.js',
    'npx playwright test --config=playwright.signedin.config.js --project=desktop tests/signedin/profile.spec.js -g "Profile-01" && rm -rf .',
  ]) {
    assert.equal(isAllowedFocusedTestCommand(bad), false, `Expected rejection for: ${bad}`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-qa-ws-'));
  const { workspaceDir } = createTempMhGitWorkspace(tmp);
  // Local bare origin must be rejected by production origin validation
  assert.throws(() => prepareNewQaWorkspace({ provider: 'codex', workspaceDir }), /QA_ORIGIN_REMOTE_INVALID/);

  // Verify contract at exact baseline commit vs working tree
  assert.ok(REQUIRED_MH_CONTRACT_PATHS.includes('scripts/qa-remediation-contract.js'));
  const headSha = execFileSync('git', ['-C', workspaceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  verifyMhContractAtCommit(workspaceDir, headSha);
  verifyMhContractFiles(workspaceDir);

  // Deleting a contract file in working tree fails working-tree check, while baseline commit still has it
  const validatorPath = path.join(workspaceDir, 'scripts/qa-remediation-contract.js');
  fs.unlinkSync(validatorPath);
  assert.throws(() => verifyMhContractFiles(workspaceDir), /QA_MH_CONTRACT_MISSING/);
  verifyMhContractAtCommit(workspaceDir, headSha);
});

test('origin validation accepts only exact MH GitHub identity and rejects lookalikes and insteadOf rewrites', () => {
  assert.equal(isAllowedMhOriginUrl('https://github.com/Hangvo216/music_history'), true);
  assert.equal(isAllowedMhOriginUrl('https://github.com/Hangvo216/music_history.git'), true);
  assert.equal(isAllowedMhOriginUrl('git@github.com:Hangvo216/music_history'), true);
  assert.equal(isAllowedMhOriginUrl('git@github.com:Hangvo216/music_history.git'), true);
  assert.equal(isAllowedMhOriginUrl('ssh://git@github.com/Hangvo216/music_history.git'), true);

  for (const bad of [
    'https://github.com/Hangvo216/other_repo.git',
    'https://github.com.evil.com/Hangvo216/music_history.git',
    'https://evil-github.com/Hangvo216/music_history.git',
    'http://github.com/Hangvo216/music_history.git',
    'C:\\CODING\\music-history',
    '/tmp/music_history.git',
    'https://user:pass@github.com/Hangvo216/music_history.git',
    'https://github.com/Hangvo216/music_history.git?foo=bar',
  ]) {
    assert.equal(isAllowedMhOriginUrl(bad), false, `Expected origin rejection for: ${bad}`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-qa-origin-'));
  execFileSync('git', ['init', '-b', 'main', tmp], { stdio: 'ignore' });
  execFileSync('git', ['-C', tmp, 'remote', 'add', 'origin', 'https://github.com/Hangvo216/music_history.git'], { stdio: 'ignore' });
  assert.equal(assertValidMhOrigin(tmp), 'https://github.com/Hangvo216/music_history.git');

  // Git URL rewriting via insteadOf to a local/other destination must be caught
  execFileSync('git', ['-C', tmp, 'config', 'url.https://evil.example.com/.insteadOf', 'https://github.com/'], { stdio: 'ignore' });
  assert.throws(() => assertValidMhOrigin(tmp), /QA_ORIGIN_REMOTE_INVALID/);
});

test('Windows provider resolution resolves npm cmd shims to node + js entrypoint and rejects missing/unsafe executables', async () => {
  const fakeCmdPath = 'C:\\Program Files\\nodejs\\codex.cmd';
  const fakeJsPath = 'C:\\Program Files\\nodejs\\node_modules\\@openai\\codex\\bin\\codex.js';
  const fakeShim = '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';

  const resolved = resolveProviderExecutable('codex', {
    platform: 'win32',
    env: { PATH: 'C:\\Windows\\System32;C:\\Program Files\\nodejs' },
    nodeExecutable: 'C:\\Program Files\\nodejs\\node.exe',
    existsSync: p => p === fakeCmdPath || p === fakeJsPath,
    readFileSync: () => fakeShim,
  });
  assert.equal(resolved.executable, 'C:\\Program Files\\nodejs\\node.exe');
  assert.deepEqual(resolved.prefixArgs, [fakeJsPath]);

  assert.throws(
    () => resolveProviderExecutable('agy', {
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32' },
      existsSync: () => false,
    }),
    /QA_PROVIDER_EXECUTABLE_NOT_FOUND/,
  );

  assert.throws(
    () => resolveProviderExecutable('codex && calc', { platform: 'win32' }),
    /INVALID_QA_PROVIDER_EXECUTABLE/,
  );

  assert.equal(extractJsonResultFromOutput('```json\n{"schema_version":1}\n```'), '{"schema_version":1}');
  assert.equal(extractJsonResultFromOutput('not json'), null);

  // Real Node fixture execution with shell: false and spaces in path
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag qa proc '));
  const fixtureScript = path.join(tmp, 'fake codex.js');
  fs.writeFileSync(
    fixtureScript,
    'const fs = require("node:fs");\nconst idx = process.argv.indexOf("-o");\nif (idx !== -1 && process.argv[idx + 1]) fs.writeFileSync(process.argv[idx + 1], JSON.stringify({ ok: true }));\nprocess.exit(0);\n',
  );
  const cfg = resolveQaConfig(makeTempConfig(tmp, tmp, {
    providers: { codex: { executable: fixtureScript, workspaceDir: tmp } },
  }));
  const runner = createCliProviderRunner(cfg);
  const resultPath = path.join(tmp, 'result.json');
  const execRes = await runner.run({
    provider: 'codex',
    mode: 'investigate_only',
    workspaceDir: tmp,
    requestPath: path.join(tmp, 'req.json'),
    evidenceDir: path.join(tmp, 'ev'),
    resultPath,
    logDir: path.join(tmp, 'logs'),
  });
  assert.equal(execRes.outcome, 'closed');
  assert.equal(execRes.exitCode, 0);
  assert.equal(execRes.resultExists, true);
  assert.equal(JSON.parse(execRes.rawResultText!).ok, true);
});

test('provider model and reasoningEffort configuration validates pair and emits explicit Codex flags', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-qa-model-'));
  const base = makeTempConfig(tmp, tmp, {
    providers: {
      codex: {
        executable: 'codex',
        model: 'gpt-6.2-sol',
        reasoningEffort: 'medium',
        workspaceDir: tmp,
      },
    },
  });
  const validated = validateConfig(base);
  const resolved = resolveQaConfig(validated);
  assert.equal(resolved.providers.codex.model, 'gpt-6.2-sol');
  assert.equal(resolved.providers.codex.reasoningEffort, 'medium');

  const cmd = buildProviderCommand(resolved, {
    provider: 'codex',
    mode: 'investigate_only',
    workspaceDir: tmp,
    requestPath: path.join(tmp, 'req.json'),
    evidenceDir: path.join(tmp, 'ev'),
    resultPath: path.join(tmp, 'res.json'),
    logDir: path.join(tmp, 'logs'),
    bugId: 'bug-62',
    attemptNumber: 1,
    modelApproval: {
      bugId: 'bug-62',
      model: 'gpt-6.2-sol',
      effort: 'medium',
      attemptNumber: 1,
      approvedBy: 'reviewer',
      approvedAt: '2026-12-07T12:00:00Z',
    },
  }, {
    platform: 'linux',
  });
  assert.ok(cmd.args.includes('-m'));
  assert.equal(cmd.args[cmd.args.indexOf('-m') + 1], 'gpt-6.2-sol');
  assert.ok(cmd.args.includes('-c'));
  assert.equal(cmd.args[cmd.args.indexOf('-c') + 1], 'model_reasoning_effort="medium"');

  // Effort without model must fail closed
  assert.throws(
    () => validateConfig(makeTempConfig(tmp, tmp, {
      providers: { codex: { reasoningEffort: 'high' } },
    })),
    /QA_PROVIDER_EFFORT_REQUIRES_MODEL/,
  );

  // Invalid effort value must fail closed
  assert.throws(
    () => validateConfig(makeTempConfig(tmp, tmp, {
      providers: { codex: { model: 'gpt-6.2-sol', reasoningEffort: 'turbo' as never } },
    })),
    /INVALID_QA_PROVIDER_REASONING_EFFORT/,
  );

  // Invalid model ID with shell metacharacters must fail closed
  assert.throws(
    () => validateConfig(makeTempConfig(tmp, tmp, {
      providers: { codex: { model: 'gpt-6.2-sol && whoami' } },
    })),
    /INVALID_QA_PROVIDER_MODEL/,
  );

  // Provider invocation gate blocks unapproved gpt-6.2-sol immediately before spawn
  assert.throws(
    () => buildProviderCommand(resolved, {
      provider: 'codex',
      mode: 'investigate_only',
      workspaceDir: tmp,
      requestPath: path.join(tmp, 'req.json'),
      evidenceDir: path.join(tmp, 'ev'),
      resultPath: path.join(tmp, 'res.json'),
      logDir: path.join(tmp, 'logs'),
      bugId: 'bug-unapproved',
    }, { platform: 'linux' }),
    /QA_MODEL_APPROVAL_REQUIRED/,
  );
});

function makeSampleBug(id: string, title: string, extra?: Partial<QaRequestCase>): QaRequestCase {
  return {
    case_id: id,
    muse_test_id: null,
    reported_status: 'failed',
    title,
    expected_behavior: null,
    actual_behavior: null,
    steps: null,
    evidence: ['shot.png'],
    source_reference: null,
    failure_fingerprint: `fp-${id}`,
    ...extra,
  };
}

test('dynamic model routing covers all 13 categories, mixed risk, unknown defaults, fallbacks, approval gate, escalation, and telemetry', () => {
  const catalog: QaProviderModelCatalogEntry[] = [
    { model: 'gpt-6-luna', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
    { model: 'gpt-6.1-terra', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
    { model: 'gpt-5.6-terra', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
    { model: 'gpt-6-sol', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
    { model: 'gpt-6.2-sol', supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  ];

  // 1. All 13 categories
  const samples: [string, string, string][] = [
    ['CSS padding and icon alignment off', 'gpt-6-luna', 'low'],
    ['Translation label text typo in footer', 'gpt-6-luna', 'low'],
    ['Responsive mobile viewport overflow', 'gpt-6.1-terra', 'medium'],
    ['Modal close button click handler broken', 'gpt-5.6-terra', 'medium'],
    ['Artist filtering and sorting order broken', 'gpt-6.1-terra', 'medium'],
    ['React component state management stale rerender', 'gpt-6-sol', 'medium'],
    ['Blind Song audio playback muted unexpectedly', 'gpt-6-sol', 'medium'],
    ['Mini Quiz gameplay score not updating', 'gpt-6-sol', 'medium'],
    ['Daily Challenge logic resets early', 'gpt-6-sol', 'medium'],
    ['XP and badge calculation wrong on streak', 'gpt-6.2-sol', 'medium'],
    ['Supabase RPC stored procedure returns error', 'gpt-6.2-sol', 'medium'],
    ['Authentication RLS permission denied 403', 'gpt-6.2-sol', 'high'],
    ['Multiplayer synchronization room state drift', 'gpt-6.2-sol', 'high'],
  ];
  for (const [idx, [title, expectedModel, expectedEffort]] of samples.entries()) {
    const decision = resolveBugRoute({ bug: makeSampleBug(`c-${idx}`, title), catalog });
    assert.equal(decision.route.model, expectedModel, title);
    assert.equal(decision.route.effort, expectedEffort, title);
    if (expectedModel === 'gpt-6.2-sol') {
      assert.equal(decision.requiresApproval, true);
      assert.equal(decision.awaitingApprovalRecord?.status, 'AWAITING_MODEL_APPROVAL');
    }
  }

  // 2. Mixed-category chooses highest risk (CSS + RLS -> auth_rls -> gpt-6.2-sol high)
  const mixed = resolveBugRoute({ bug: makeSampleBug('mix-1', 'CSS icon spacing broken after RLS 403 error'), catalog });
  assert.equal(mixed.category, 'auth_rls');
  assert.equal(mixed.route.model, 'gpt-6.2-sol');
  assert.equal(mixed.route.effort, 'high');
  assert.equal(mixed.awaitingApprovalRecord?.status, 'AWAITING_MODEL_APPROVAL');

  // 3. Unknown ordinary defaults to gpt-6-sol medium
  const unknown = resolveBugRoute({ bug: makeSampleBug('unk-1', 'Unexpected crash on page load'), catalog });
  assert.equal(unknown.category, 'unknown_ordinary');
  assert.equal(unknown.route.model, 'gpt-6-sol');
  assert.equal(unknown.route.effort, 'medium');

  // 4. Single-model mode with gpt-6.2-sol still cannot bypass approval gate
  const singleBlocked = resolveBugRoute({
    bug: makeSampleBug('sm-1', 'CSS color typo'),
    config: { ...DEFAULT_QA_ROUTING_CONFIG, mode: 'single_model', singleModel: { model: 'gpt-6.2-sol', effort: 'medium' } },
    catalog,
  });
  assert.equal(singleBlocked.awaitingApprovalRecord?.status, 'AWAITING_MODEL_APPROVAL');

  // 5. Scoped approval works for exact bug/effort/attempt; effort increase or next attempt requires fresh confirmation
  const approved = resolveBugRoute({
    bug: makeSampleBug('rpc-1', 'Supabase RPC failure'),
    catalog,
    attemptNumber: 1,
    approval: {
      bugId: 'rpc-1',
      model: 'gpt-6.2-sol',
      effort: 'medium',
      attemptNumber: 1,
      approvedBy: 'user',
      approvedAt: '2026-12-07T12:00:00Z',
    },
  });
  assert.equal(approved.awaitingApprovalRecord, undefined);

  const freshNeeded = resolveBugRoute({
    bug: makeSampleBug('rpc-1', 'Supabase RPC failure'),
    catalog,
    attemptNumber: 2,
    approval: {
      bugId: 'rpc-1',
      model: 'gpt-6.2-sol',
      effort: 'medium',
      attemptNumber: 1,
      approvedBy: 'user',
      approvedAt: '2026-12-07T12:00:00Z',
    },
  });
  assert.equal(freshNeeded.awaitingApprovalRecord?.status, 'AWAITING_MODEL_APPROVAL');

  // 6. Restart persistence for AWAITING_MODEL_APPROVAL
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-qa-route-'));
  const stateFile = path.join(tmp, 'awaiting-approval.json');
  saveAwaitingApprovalState(stateFile, [freshNeeded.awaitingApprovalRecord!]);
  const reloaded = loadAwaitingApprovalState(stateFile);
  assert.equal(reloaded.length, 1);
  assert.equal(reloaded[0]?.bug_id, 'rpc-1');

  // 7. Unsupported model fails closed unless explicit supported fallback is configured
  const limitedCatalog = catalog.filter(c => c.model !== 'gpt-5.6-terra');
  assert.throws(() => resolveBugRoute({ bug: makeSampleBug('btn-1', 'Modal button broken'), catalog: limitedCatalog }), /QA_UNSUPPORTED_MODEL_ROUTE/);
  const withFallback = resolveBugRoute({
    bug: makeSampleBug('btn-1', 'Modal button broken'),
    catalog: limitedCatalog,
    config: { ...DEFAULT_QA_ROUTING_CONFIG, fallbacks: { 'gpt-5.6-terra': { model: 'gpt-6.1-terra', effort: 'medium' } } },
  });
  assert.equal(withFallback.route.model, 'gpt-6.1-terra');
  assert.equal(withFallback.usedFallback, true);

  // 8. Escalation ladder, maxEscalations=2, and no escalation on infrastructure failure
  const esc1 = computeNextEscalationRoute({ currentRoute: { model: 'gpt-6-luna', effort: 'low' }, escalationCount: 0, trigger: 'verification_failed', catalog });
  assert.equal(esc1.action, 'escalate');
  if (esc1.action === 'escalate') assert.equal(esc1.nextRoute.model, 'gpt-6.1-terra');

  const escInfra = computeNextEscalationRoute({ currentRoute: { model: 'gpt-6-luna', effort: 'low' }, escalationCount: 0, trigger: 'infrastructure_failure', catalog });
  assert.equal(escInfra.action, 'blocked');

  const escLimit = computeNextEscalationRoute({ currentRoute: { model: 'gpt-6-sol', effort: 'medium' }, escalationCount: 2, trigger: 'verification_failed', catalog });
  assert.equal(escLimit.action, 'blocked');

  // 9. Telemetry records unavailable metrics as 'unavailable', never 0
  const tel = buildAttemptTelemetry({
    bugId: 'c-0',
    category: 'css_styling',
    route: { model: 'gpt-6-luna', effort: 'low' },
    elapsedMs: 1200,
    escalationCount: 0,
    testOutcome: 'passed',
    finalStatus: 'verified_fix',
    rationale: 'match',
    overrideApplied: false,
  });
  assert.equal(tel.input_tokens, 'unavailable');
  assert.equal(tel.output_tokens, 'unavailable');
  assert.equal(tel.quota_metrics, 'unavailable');
});

test('executeQaAgent handles clean zero-failure run without AI dispatch and marks interrupted remediation as reconciliation_required', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-qa-run-'));
  const { workspaceDir } = createTempMhGitWorkspace(tmp);
  const fakeMainCheckout = path.join(tmp, 'music-history-main');
  fs.mkdirSync(fakeMainCheckout, { recursive: true });
  const cfg = makeTempConfig(tmp, fakeMainCheckout, {
    providers: {
      codex: { remediationCapable: true, workspaceDir },
    },
  });

  const headSha = execFileSync('git', ['-C', workspaceDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const fakePrepareWorkspace: typeof prepareNewQaWorkspace = ({ provider, workspaceDir: ws, now }) => ({
    workspaceDir: ws,
    branchName: buildRemediationBranchName(provider, now),
    baseRevision: headSha,
    resumed: false,
  });

  // 1. Clean zero-failure run (dryRun=true to avoid colliding branch within same minute)
  let runnerCalls = 0;
  const zeroDrive = makeFakeDrive([{
    item: { id: 'run-zero', name: '2026-12-06-zero', mimeType: 'application/vnd.google-apps.folder' },
    children: [{
      item: { id: 'f-zero', name: 'run-summary.json', mimeType: 'application/json' },
      content: Buffer.from(JSON.stringify({ status: 'completed', cases: [{ case_id: 'ok-1', status: 'passed' }] })),
    }],
  }]);
  const zeroReport = await executeQaAgent({
    config: cfg,
    root: tmp,
    provider: 'codex',
    dryRun: true,
    drive: zeroDrive,
    prepareWorkspace: fakePrepareWorkspace,
    runner: {
      async run() {
        runnerCalls++;
        throw new Error('Should not be called');
      },
    },
  });
  assert.equal(zeroReport.status, 'completed');
  assert.equal(runnerCalls, 0);

  // 2. Interrupted remediation -> reconciliation_required + deferred queue
  const failDrive = makeFakeDrive([{
    item: { id: 'run-fail', name: '2026-12-06-fail', mimeType: 'application/vnd.google-apps.folder' },
    children: [{
      item: { id: 'f-fail', name: 'run-summary.json', mimeType: 'application/json' },
      content: Buffer.from(JSON.stringify({ status: 'completed', cases: [{ case_id: 'bug-1', status: 'failed', title: 'Crash' }] })),
    }],
  }]);
  const failReport = await executeQaAgent({
    config: cfg,
    root: tmp,
    provider: 'codex',
    mode: 'remediate_confirmed',
    drive: failDrive,
    prepareWorkspace: fakePrepareWorkspace,
    runner: {
      async run(inv) {
        return {
          provider: inv.provider,
          outcome: 'timeout',
          exitCode: null,
          signal: 'SIGTERM',
          stdoutPath: path.join(inv.logDir, 'out.log'),
          stderrPath: path.join(inv.logDir, 'err.log'),
          resultExists: false,
          rawResultText: null,
          possiblyMutated: true,
        };
      },
    },
  });
  assert.equal(failReport.status, 'reconciliation_required');
  assert.ok(failReport.branch_name?.startsWith('codex/muse-ai-test-fix-'));
  assert.equal(getQaStatus(cfg, tmp).status, 'reconciliation_required');
  assert.equal(getQaDeferredQueue(cfg, tmp).openCount, 1);
});
