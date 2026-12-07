import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { AgentError, requireValue } from './config.ts';
import type { QaProviderName } from './qa-types.ts';

export const REQUIRED_MH_CONTRACT_PATHS = [
  'docs/qa/QA_REMEDIATION_CONTRACT.md',
  'docs/qa/QA_REMEDIATION_EXECUTOR.md',
  'docs/qa/schemas/qa-remediation-request.v1.schema.json',
  'docs/qa/schemas/qa-remediation-result.v1.schema.json',
] as const;

const IN_PROGRESS_GIT_MARKERS = [
  'MERGE_HEAD',
  'REBASE_HEAD',
  'CHERRY_PICK_HEAD',
  'BISECT_LOG',
  'REVERT_HEAD',
  'rebase-merge',
  'rebase-apply',
] as const;

export interface QaPreparedWorkspace {
  workspaceDir: string;
  branchName: string;
  baseRevision: string;
  resumed: boolean;
}

export function formatLocalBranchTimestamp(date: Date = new Date()): string {
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${yyyy}${mm}${dd}_${hh}${min}`;
}

export function buildRemediationBranchName(provider: QaProviderName, date: Date = new Date()): string {
  const prefix = provider === 'codex' ? 'codex' : 'anti';
  return `${prefix}/muse-ai-test-fix-${formatLocalBranchTimestamp(date)}`;
}

function normalizePathForCompare(target: string): string {
  const resolved = fs.existsSync(target) ? fs.realpathSync(target) : path.resolve(target);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function assertNotMainMhCheckout(workspaceDir: string, forbiddenPaths: string[] = []): void {
  const candidate = normalizePathForCompare(workspaceDir);
  const blocked = [
    'A:\\CODING\\music-history',
    ...forbiddenPaths,
  ];
  for (const item of blocked) {
    if (!item) continue;
    if (candidate === normalizePathForCompare(item)) {
      throw new AgentError('QA_MAIN_CHECKOUT_FORBIDDEN');
    }
  }
}

function runGit(workspaceDir: string, args: string[], errorCode: string): string {
  try {
    return execFileSync('git', args, {
      cwd: workspaceDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 30_000,
    }).trim();
  } catch {
    throw new AgentError(errorCode);
  }
}

function gitRefExists(workspaceDir: string, ref: string): boolean {
  try {
    execFileSync('git', ['show-ref', '--verify', '--quiet', ref], {
      cwd: workspaceDir,
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 10_000,
    });
    return true;
  } catch {
    return false;
  }
}

function assertNoInProgressGitOperation(workspaceDir: string): void {
  const gitDirRaw = runGit(workspaceDir, ['rev-parse', '--git-dir'], 'QA_WORKSPACE_NOT_GIT_REPO');
  const gitDir = path.isAbsolute(gitDirRaw) ? gitDirRaw : path.resolve(workspaceDir, gitDirRaw);
  for (const marker of IN_PROGRESS_GIT_MARKERS) {
    if (fs.existsSync(path.join(gitDir, marker))) {
      throw new AgentError('QA_GIT_OPERATION_IN_PROGRESS');
    }
  }
}

export function verifyMhContractFiles(workspaceDir: string): void {
  for (const rel of REQUIRED_MH_CONTRACT_PATHS) {
    const full = path.join(workspaceDir, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new AgentError('QA_MH_CONTRACT_MISSING');
    }
  }
}

export function prepareNewQaWorkspace(options: {
  provider: QaProviderName;
  workspaceDir: string;
  forbiddenMainCheckouts?: string[];
  dryRun?: boolean;
  now?: Date;
}): QaPreparedWorkspace {
  const { workspaceDir, provider, forbiddenMainCheckouts = [], dryRun = false, now = new Date() } = options;
  requireValue(fs.existsSync(workspaceDir) && fs.statSync(workspaceDir).isDirectory(), 'QA_WORKSPACE_NOT_FOUND');
  assertNotMainMhCheckout(workspaceDir, forbiddenMainCheckouts);

  const insideWorkTree = runGit(workspaceDir, ['rev-parse', '--is-inside-work-tree'], 'QA_WORKSPACE_NOT_GIT_REPO');
  requireValue(insideWorkTree === 'true', 'QA_WORKSPACE_NOT_GIT_REPO');

  const originUrl = runGit(workspaceDir, ['remote', 'get-url', 'origin'], 'QA_ORIGIN_REMOTE_MISSING');
  requireValue(originUrl.length > 0, 'QA_ORIGIN_REMOTE_MISSING');

  assertNoInProgressGitOperation(workspaceDir);

  const porcelain = runGit(workspaceDir, ['status', '--porcelain', '--untracked-files=all'], 'QA_GIT_STATUS_FAILED');
  requireValue(porcelain.length === 0, 'QA_WORKSPACE_DIRTY');

  runGit(workspaceDir, ['fetch', 'origin', 'main'], 'QA_GIT_FETCH_FAILED');
  const baseRevision = runGit(workspaceDir, ['rev-parse', 'origin/main'], 'QA_ORIGIN_MAIN_UNRESOLVED');
  requireValue(/^[0-9a-f]{40}$/i.test(baseRevision), 'QA_ORIGIN_MAIN_UNRESOLVED');

  const branchName = buildRemediationBranchName(provider, now);
  if (gitRefExists(workspaceDir, `refs/heads/${branchName}`)) {
    throw new AgentError('QA_BRANCH_COLLISION');
  }

  if (!dryRun) {
    runGit(workspaceDir, ['checkout', '-b', branchName, baseRevision], 'QA_BRANCH_CREATE_FAILED');
  }

  verifyMhContractFiles(workspaceDir);

  return {
    workspaceDir,
    branchName,
    baseRevision,
    resumed: false,
  };
}

export function verifyResumedQaWorkspace(options: {
  workspaceDir: string;
  expectedBranchName: string;
  expectedBaseRevision: string;
  forbiddenMainCheckouts?: string[];
}): QaPreparedWorkspace {
  const { workspaceDir, expectedBranchName, expectedBaseRevision, forbiddenMainCheckouts = [] } = options;
  requireValue(fs.existsSync(workspaceDir) && fs.statSync(workspaceDir).isDirectory(), 'QA_WORKSPACE_NOT_FOUND');
  assertNotMainMhCheckout(workspaceDir, forbiddenMainCheckouts);

  const insideWorkTree = runGit(workspaceDir, ['rev-parse', '--is-inside-work-tree'], 'QA_WORKSPACE_NOT_GIT_REPO');
  requireValue(insideWorkTree === 'true', 'QA_WORKSPACE_NOT_GIT_REPO');
  assertNoInProgressGitOperation(workspaceDir);

  const currentBranch = runGit(workspaceDir, ['rev-parse', '--abbrev-ref', 'HEAD'], 'QA_RESUME_BRANCH_MISMATCH');
  requireValue(currentBranch === expectedBranchName, 'QA_RESUME_BRANCH_MISMATCH');

  try {
    execFileSync('git', ['merge-base', '--is-ancestor', expectedBaseRevision, 'HEAD'], {
      cwd: workspaceDir,
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 10_000,
    });
  } catch {
    throw new AgentError('QA_RESUME_BASELINE_MISMATCH');
  }

  verifyMhContractFiles(workspaceDir);

  return {
    workspaceDir,
    branchName: expectedBranchName,
    baseRevision: expectedBaseRevision,
    resumed: true,
  };
}
