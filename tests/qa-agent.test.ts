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
import { buildProviderCommand, buildSanitizedProviderEnv } from '../backend/qa-providers.ts';
import { buildRemediationBranchName, prepareNewQaWorkspace, REQUIRED_MH_CONTRACT_PATHS } from '../backend/qa-workspace.ts';
import { isAllowedFocusedTestCommand, resolveQaConfig } from '../backend/config.ts';
import type { AgentConfig } from '../backend/config.ts';
import type { QaLedger, QaRemediationRequestV1, QaRemediationResultV1 } from '../backend/qa-types.ts';

function makeTempConfig(root: string, workspaceDir: string, overrides?: Partial<NonNullable<AgentConfig['qa']>>): AgentConfig {
  fs.mkdirSync(path.join(root, 'runtime', 'state'), { recursive: true });
  fs.mkdirSync(path.join(root, 'runtime', 'logs'), { recursive: true });
  const syncCheckout = path.join(root, 'sync-checkout');
  fs.mkdirSync(syncCheckout, { recursive: true });
  return {
    schemaVersion: 1,
    sync: { checkout: syncCheckout, executable: process.execPath, args: [], entryPoint: 'weekly_sync.py' },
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

  assert.equal(isAllowedFocusedTestCommand('npx playwright test tests/signedin/profile.spec.js -g "Profile-01"'), true);
  assert.equal(isAllowedFocusedTestCommand('npm test'), false);
  assert.equal(isAllowedFocusedTestCommand('npx playwright test'), false);
  assert.equal(isAllowedFocusedTestCommand('npx supabase db push'), false);
  assert.equal(isAllowedFocusedTestCommand('npx playwright test tests/signedin/*.spec.js'), false);
  assert.equal(isAllowedFocusedTestCommand('npx playwright test a.spec.js && rm -rf .'), false);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-qa-ws-'));
  const { workspaceDir } = createTempMhGitWorkspace(tmp);
  fs.writeFileSync(path.join(workspaceDir, 'untracked.txt'), 'dirty');
  assert.throws(() => prepareNewQaWorkspace({ provider: 'codex', workspaceDir }));
  fs.unlinkSync(path.join(workspaceDir, 'untracked.txt'));

  const prepared = prepareNewQaWorkspace({ provider: 'codex', workspaceDir, now: sampleDate });
  assert.equal(prepared.branchName, 'codex/muse-ai-test-fix-20261207_0024');
  assert.match(prepared.baseRevision, /^[0-9a-f]{40}$/i);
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
