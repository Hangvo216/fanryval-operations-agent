import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { acquireScopeLock, atomicWriteFile } from './checkpoint.ts';
import { localCompactTimestamp, localTimestamp } from './week.ts';
import {
  AgentError,
  errorCode,
  isAllowedFocusedTestCommand,
  isWithin,
  projectRoot,
  requireValue,
  resolvePhysical,
  resolveQaConfig,
  storagePaths,
} from './config.ts';
import type { AgentConfig } from './config.ts';
import { validateQaRequest, validateQaResult } from './qa-contract.ts';
import {
  createQaDriveClient,
  selectLatestCompletedMuseRun,
  writeStagedFile,
} from './qa-drive.ts';
import type { QaDriveClient } from './qa-drive.ts';
import { parseMuseReportFile } from './qa-parser.ts';
import { createCliProviderRunner } from './qa-providers.ts';
import type { QaProviderRunner } from './qa-providers.ts';
import { buildConsolidatedReport, renderConsolidatedMarkdown } from './qa-report.ts';
import type { QaConsolidatedReport } from './qa-report.ts';
import {
  approvePendingModelRequest,
  buildAttemptTelemetry,
  computeNextEscalationRoute,
  consumeApprovalGrant,
  findMatchingApprovalGrant,
  isProviderAutoRoutingEligible,
  loadQaApprovalStore,
  rejectPendingModelRequest,
  resolveBugRoute,
  resolveQaRoutingConfig,
  saveQaApprovalStore,
  upsertPendingApproval,
} from './qa-routing.ts';
import type { QaModelRoute, QaRoutingAttemptTelemetry } from './qa-routing.ts';
import { prepareNewQaWorkspace, verifyResumedQaWorkspace } from './qa-workspace.ts';
import type {
  QaAuthorization,
  QaContractError,
  QaDeferredItem,
  QaIngestionSummary,
  QaLedger,
  QaLedgerCaseRecord,
  QaLedgerRunRecord,
  QaMode,
  QaProviderName,
  QaRemediationRequestV1,
  QaRemediationResultV1,
  QaRequestCase,
  QaSkippedCase,
  StagedFileProvenance,
} from './qa-types.ts';

export interface QaRunOptions {
  config: AgentConfig;
  root?: string;
  provider?: QaProviderName;
  mode?: QaMode;
  routingMode?: 'dynamic' | 'single_model';
  overrideRoute?: QaModelRoute;
  workspaceDir?: string;
  resumeRunId?: string;
  reinvestigate?: boolean;
  dryRun?: boolean;
  drive?: QaDriveClient;
  runner?: QaProviderRunner;
  prepareWorkspace?: typeof prepareNewQaWorkspace;
  signal?: AbortSignal;
}

function qaPaths(config: AgentConfig, root = projectRoot) {
  const storage = storagePaths(config, root);
  const stateDir = resolvePhysical(path.join(storage.stateDirectory, 'qa_agent'));
  const logDir = resolvePhysical(path.join(storage.logDirectory, 'qa_agent'));
  requireValue(isWithin(storage.stateDirectory, stateDir) && isWithin(storage.logDirectory, logDir), 'UNSAFE_QA_STORAGE');
  return {
    stateDir,
    logDir,
    ledgerPath: path.join(stateDir, 'ledger.json'),
    deferredPath: path.join(stateDir, 'deferred-queue.json'),
    approvalPath: path.join(stateDir, 'awaiting-approval.json'),
    lockPath: path.join(stateDir, 'run.lock.json'),
    latestPath: path.join(logDir, 'latest.json'),
  };
}

export function readQaLedger(ledgerPath: string): QaLedger {
  if (!fs.existsSync(ledgerPath)) {
    return { version: 1, runs: [], cases: [], deferred: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    requireValue(
      raw && raw.version === 1 && Array.isArray(raw.runs) && Array.isArray(raw.cases) && Array.isArray(raw.deferred),
      'INVALID_QA_LEDGER',
    );
    return raw as QaLedger;
  } catch {
    throw new AgentError('INVALID_QA_LEDGER');
  }
}

function saveQaLedger(ledgerPath: string, deferredPath: string, ledger: QaLedger) {
  atomicWriteFile(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  atomicWriteFile(deferredPath, `${JSON.stringify({ version: 1, items: ledger.deferred }, null, 2)}\n`);
}

function validateRuntimeAuthorization(auth: QaAuthorization, workspaceDir?: string): void {
  const allowedScopes = new Set(['frontend', 'backend', 'database', 'tests']);
  for (const scope of auth.allowed_change_scopes) {
    requireValue(allowedScopes.has(scope), 'INVALID_QA_CHANGE_SCOPE');
  }
  for (const env of auth.allowed_test_environments) {
    requireValue(env === 'local', 'INVALID_QA_TEST_ENVIRONMENT');
  }
  for (const cmd of auth.allowed_test_commands) {
    requireValue(isAllowedFocusedTestCommand(cmd, workspaceDir), 'INVALID_QA_TEST_COMMAND');
  }
}

function computeCaseEvidenceHash(item: QaRequestCase, evidenceDir: string): string {
  const hash = createHash('sha256');
  for (const rel of [...item.evidence].sort()) {
    hash.update(rel);
    const full = path.resolve(evidenceDir, rel);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      hash.update(fs.readFileSync(full));
    } else {
      hash.update('<missing>');
    }
  }
  return hash.digest('hex');
}

export function findConclusivelyHandledPrior(
  ledger: QaLedger,
  candidate: QaRequestCase,
  context: { sourceRunId: string; evidenceHash: string; baseRevision: string },
): QaLedgerCaseRecord | null {
  if (!candidate.failure_fingerprint) return null;
  for (let i = ledger.cases.length - 1; i >= 0; i--) {
    const prior = ledger.cases[i]!;
    if (prior.source_run_id !== context.sourceRunId) continue;
    if (prior.failure_fingerprint !== candidate.failure_fingerprint) continue;
    if (prior.evidence_hash !== context.evidenceHash) continue;
    if (prior.base_revision !== context.baseRevision) continue;

    const conclusiveNonBug = prior.classification === 'false_positive' || prior.classification === 'already_resolved';
    const verifiedFix = prior.classification === 'confirmed_application_bug'
      && prior.remediation_status === 'implemented'
      && prior.verification_status === 'passed';
    if (conclusiveNonBug || verifiedFix) return prior;
  }
  return null;
}

export function getQaStatus(config: AgentConfig, root = projectRoot) {
  const paths = qaPaths(config, root);
  const ledger = readQaLedger(paths.ledgerPath);
  const latest = fs.existsSync(paths.latestPath) ? JSON.parse(fs.readFileSync(paths.latestPath, 'utf8')) : null;
  const unresolvedDeferred = ledger.deferred.filter(d => !d.resolved);
  const needsReconciliation = ledger.runs.filter(r => r.status === 'reconciliation_required');
  return {
    status: needsReconciliation.length > 0
      ? 'reconciliation_required'
      : latest?.status ?? 'not-started',
    latestRun: latest,
    openDeferredCount: unresolvedDeferred.length,
    reconciliationRequiredRuns: needsReconciliation.map(r => ({
      run_id: r.run_id,
      reason: r.reconciliation_reason ?? 'Interrupted or invalid provider output during remediation.',
    })),
  };
}

export function getQaHistory(config: AgentConfig, limit = 20, root = projectRoot) {
  const paths = qaPaths(config, root);
  const ledger = readQaLedger(paths.ledgerPath);
  return {
    totalRuns: ledger.runs.length,
    runs: ledger.runs.slice(-limit).reverse(),
  };
}

export function getQaDeferredQueue(config: AgentConfig, root = projectRoot) {
  const paths = qaPaths(config, root);
  const ledger = readQaLedger(paths.ledgerPath);
  return {
    openCount: ledger.deferred.filter(d => !d.resolved).length,
    items: ledger.deferred,
  };
}

export function getQaPendingApprovals(config: AgentConfig, root = projectRoot) {
  const paths = qaPaths(config, root);
  const store = loadQaApprovalStore(paths.approvalPath);
  return {
    pendingCount: store.pending.filter(p => p.status === 'AWAITING_MODEL_APPROVAL').length,
    rejectedCount: store.pending.filter(p => p.status === 'REJECTED').length,
    pending: store.pending,
    activeGrants: store.grants.filter(g => !g.consumed),
  };
}

export function approveQaModelRequest(
  config: AgentConfig,
  params: { bugId: string; approvedBy: string },
  root = projectRoot,
) {
  const paths = qaPaths(config, root);
  const store = loadQaApprovalStore(paths.approvalPath);
  const grant = approvePendingModelRequest(store, params);
  saveQaApprovalStore(paths.approvalPath, store);
  return { status: 'approved', grant };
}

export function rejectQaModelRequest(
  config: AgentConfig,
  params: { bugId: string; rejectedBy: string; reason?: string },
  root = projectRoot,
) {
  const paths = qaPaths(config, root);
  const store = loadQaApprovalStore(paths.approvalPath);
  const record = rejectPendingModelRequest(store, params);
  saveQaApprovalStore(paths.approvalPath, store);
  return { status: 'rejected', record };
}

export async function executeQaAgent(options: QaRunOptions): Promise<QaConsolidatedReport> {
  const { config, root = projectRoot, reinvestigate = false, dryRun = false, resumeRunId } = options;
  const qaCfg = resolveQaConfig(config);
  requireValue(qaCfg.museParentFolderId, 'QA_DRIVE_FOLDER_NOT_CONFIGURED');
  if (!resumeRunId) {
    requireValue(options.provider === 'codex' || options.provider === 'antigravity', 'QA_PROVIDER_FLAG_REQUIRED');
  }

  const paths = qaPaths(config, root);
  const runId = `qa-${localCompactTimestamp()}-${randomUUID().slice(0, 8)}`;
  const startedAt = localTimestamp();
  const lock = acquireScopeLock(paths.lockPath, runId);
  const heartbeat = setInterval(lock.heartbeat, 15_000).unref();

  try {
    const ledger = readQaLedger(paths.ledgerPath);
    let provider: QaProviderName;
    let mode: QaMode;
    let workspaceDir: string;
    let branchName: string;
    let baseRevision: string;
    let authorization: QaAuthorization;

    if (resumeRunId) {
      const priorRun = ledger.runs.find(r => r.run_id === resumeRunId);
      requireValue(priorRun, 'QA_RESUME_RUN_NOT_FOUND');
      requireValue(priorRun.branch_name, 'QA_RESUME_BRANCH_MISSING');
      if (options.provider) {
        requireValue(options.provider === priorRun.provider, 'QA_RESUME_PROVIDER_MISMATCH');
      }
      provider = priorRun.provider;
      mode = options.mode ?? priorRun.mode;
      authorization = {
        allowed_change_scopes: mode === 'investigate_only' ? [] : [...priorRun.authorization.allowed_change_scopes],
        allowed_test_commands: [...priorRun.authorization.allowed_test_commands],
        allowed_test_environments: [...priorRun.authorization.allowed_test_environments],
      };
      validateRuntimeAuthorization(authorization, priorRun.workspace_dir);
      const verified = verifyResumedQaWorkspace({
        workspaceDir: priorRun.workspace_dir,
        expectedBranchName: priorRun.branch_name,
        expectedBaseRevision: priorRun.base_revision,
        forbiddenMainCheckouts: [config.importer.checkout],
      });
      workspaceDir = verified.workspaceDir;
      branchName = verified.branchName;
      baseRevision = verified.baseRevision;
    } else {
      provider = options.provider!;
      mode = options.mode ?? qaCfg.defaultMode;
      authorization = {
        allowed_change_scopes: mode === 'investigate_only' ? [] : [...qaCfg.authorization.allowed_change_scopes],
        allowed_test_commands: [...qaCfg.authorization.allowed_test_commands],
        allowed_test_environments: [...qaCfg.authorization.allowed_test_environments],
      };
      const targetWorkspaceDir = options.workspaceDir ?? qaCfg.providers[provider].workspaceDir;
      validateRuntimeAuthorization(authorization, targetWorkspaceDir);

      const pendingReconciliation = ledger.runs.find(r => r.status === 'reconciliation_required');
      if (pendingReconciliation && mode === 'remediate_confirmed') {
        throw new AgentError('QA_RECONCILIATION_REQUIRED');
      }

      const prepareWorkspaceFn = options.prepareWorkspace ?? prepareNewQaWorkspace;
      const prepared = prepareWorkspaceFn({
        provider,
        workspaceDir: targetWorkspaceDir,
        forbiddenMainCheckouts: [config.importer.checkout],
        dryRun,
      });
      workspaceDir = prepared.workspaceDir;
      branchName = prepared.branchName;
      baseRevision = prepared.baseRevision;
    }

    const runDir = resolvePhysical(path.join(paths.stateDir, 'runs', runId));
    const reportsDir = path.join(runDir, 'reports');
    const evidenceDir = path.join(runDir, 'evidence');
    const batchesDir = path.join(runDir, 'batches');
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.mkdirSync(batchesDir, { recursive: true });

    const drive = options.drive ?? await createQaDriveClient(root);
    const { selected } = await selectLatestCompletedMuseRun(
      drive,
      qaCfg.museParentFolderId,
      qaCfg.completionMarkerFile,
      qaCfg.maxReportBytes,
    );

    const stagedReports: StagedFileProvenance[] = [];
    const stagedEvidence: StagedFileProvenance[] = [];
    const reportFiles = selected.children.filter(c => /\.(json|csv|md)$/i.test(c.name));
    const evidenceFiles = selected.children.filter(c => !/\.(json|csv|md)$/i.test(c.name) && c.mimeType !== 'application/vnd.google-apps.folder');

    const extractedCases: QaRequestCase[] = [];
    const parseIssues: QaIngestionSummary['parseIssues'] = [];
    let totalCasesObserved = 0;
    let failedCount = 0;
    let blockedCount = 0;
    let passedOrOtherCount = 0;

    for (const file of reportFiles) {
      const bytes = await drive.downloadFile(file, qaCfg.maxReportBytes);
      stagedReports.push(writeStagedFile(reportsDir, file.name, bytes, file));
      const parsed = parseMuseReportFile(file.name, bytes);
      totalCasesObserved += parsed.totalCasesObserved;
      failedCount += parsed.failedCount;
      blockedCount += parsed.blockedCount;
      passedOrOtherCount += parsed.passedOrOtherCount;
      extractedCases.push(...parsed.cases);
      parseIssues.push(...parsed.parseIssues);
    }

    for (const file of evidenceFiles) {
      try {
        const bytes = await drive.downloadFile(file, qaCfg.maxEvidenceBytes);
        stagedEvidence.push(writeStagedFile(evidenceDir, file.name, bytes, file));
      } catch (err) {
        parseIssues.push({
          code: errorCode(err),
          message: `Failed to stage evidence file '${file.name}'.`,
          sourceFile: file.name,
        });
      }
    }

    const ingestion: QaIngestionSummary = {
      sourceRunId: selected.folder.id,
      sourceFolderId: selected.folder.id,
      sourceFolderName: selected.folder.name,
      completionSignal: selected.completionSignal,
      totalCasesObserved,
      failedCount,
      blockedCount,
      passedOrOtherCount,
      parseIssues,
      stagedReports,
      stagedEvidence,
      cases: extractedCases,
    };

    const skippedCases: QaSkippedCase[] = [];
    const eligibleCases: QaRequestCase[] = [];
    const caseEvidenceHashes = new Map<string, string>();

    for (const item of extractedCases) {
      const evHash = computeCaseEvidenceHash(item, evidenceDir);
      caseEvidenceHashes.set(item.case_id, evHash);
      if (!reinvestigate) {
        const prior = findConclusivelyHandledPrior(ledger, item, {
          sourceRunId: ingestion.sourceRunId,
          evidenceHash: evHash,
          baseRevision,
        });
        if (prior) {
          skippedCases.push({
            case_id: item.case_id,
            muse_test_id: item.muse_test_id,
            reported_status: item.reported_status,
            failure_fingerprint: item.failure_fingerprint,
            reason: `Conclusively handled as ${prior.classification} (${prior.remediation_status}/${prior.verification_status}) with identical evidence and revision.`,
            priorRunId: prior.run_id,
          });
          continue;
        }
      }
      eligibleCases.push(item);
    }

    const batchResults: QaRemediationResultV1[] = [];
    const providerErrors: QaContractError[] = [];
    const deferredAdditions: QaDeferredItem[] = [];
    const routingTelemetry: QaRoutingAttemptTelemetry[] = [];
    const dispatchedCaseIds: string[] = [];
    const unprocessedCaseIds = new Set<string>(eligibleCases.map(c => c.case_id));
    const batchIds: string[] = [];
    let reconciliationReason: string | undefined;
    let status: QaConsolidatedReport['status'] = 'completed';

    if (eligibleCases.length === 0) {
      status = parseIssues.length > 0 ? 'failed' : 'completed';
    } else if (!dryRun) {
      requireValue(isProviderAutoRoutingEligible(provider), 'QA_PROVIDER_UNAVAILABLE_FOR_ROUTING');
      const runner = options.runner ?? createCliProviderRunner(qaCfg);
      const { config: resolvedRoutingCfg, catalog: modelCatalog } = resolveQaRoutingConfig({
        ...qaCfg.routing,
        ...(options.routingMode ? { mode: options.routingMode } : {}),
      }, provider);
      const approvalStore = loadQaApprovalStore(paths.approvalPath);
      const effectiveMode: QaMode = eligibleCases.length > qaCfg.maxBatchCases ? 'investigate_only' : mode;
      if (eligibleCases.length > qaCfg.maxBatchCases && mode === 'remediate_confirmed') {
        providerErrors.push({
          code: 'QA_PARTITIONED_INVESTIGATION_FIRST',
          message: 'Batch exceeded maxBatchCases; running investigate_only before any remediation.',
          retryable: false,
        });
      }

      let attemptSeq = 0;
      let abortedByReconciliation = false;

      for (const bugCase of eligibleCases) {
        if (abortedByReconciliation) break;
        const evHash = caseEvidenceHashes.get(bugCase.case_id) ?? '';
        const rejectedRecord = approvalStore.pending.find(
          p => p.bug_id === bugCase.case_id && p.status === 'REJECTED',
        );
        if (rejectedRecord) {
          unprocessedCaseIds.delete(bugCase.case_id);
          deferredAdditions.push({
            deferred_id: `def-${randomUUID().slice(0, 8)}`,
            run_id: runId,
            source_run_id: ingestion.sourceRunId,
            case_id: bugCase.case_id,
            muse_test_id: bugCase.muse_test_id,
            reported_status: bugCase.reported_status,
            classification: 'uncertain_deferred',
            remediation_status: 'blocked',
            verification_status: 'not_run',
            reason: `Model approval rejected (${rejectedRecord.rejection_reason ?? 'human reviewer rejected'}).`,
            evidence: bugCase.evidence,
            next_action: rejectedRecord.next_action,
            recorded_at: localTimestamp(),
            resolved: false,
          });
          continue;
        }

        let attemptNumber = 1;
        let escalationCount = 0;
        const previousAttempts: { model: string; effort: QaModelRoute['effort']; outcome: string }[] = [];
        let currentRouteOverride = options.overrideRoute;
        let escalationReason: string | undefined;

        for (;;) {
          const initialDecision = resolveBugRoute({
            bug: bugCase,
            config: resolvedRoutingCfg,
            catalog: modelCatalog,
            ...(currentRouteOverride ? { override: currentRouteOverride } : {}),
            attemptNumber,
            escalationCount,
            previousAttempts,
            ...(escalationReason ? { escalationReason } : {}),
          });

          const grant = initialDecision.requiresApproval
            ? findMatchingApprovalGrant(approvalStore, {
                bugId: bugCase.case_id,
                model: initialDecision.route.model,
                effort: initialDecision.route.effort,
                attemptNumber,
                baseRevision,
                evidenceHash: evHash,
              })
            : null;

          const decision = initialDecision.requiresApproval && grant
            ? resolveBugRoute({
                bug: bugCase,
                config: resolvedRoutingCfg,
                catalog: modelCatalog,
                ...(currentRouteOverride ? { override: currentRouteOverride } : {}),
                approval: grant,
                attemptNumber,
                escalationCount,
                previousAttempts,
                ...(escalationReason ? { escalationReason } : {}),
              })
            : initialDecision;

          if (decision.awaitingApprovalRecord) {
            upsertPendingApproval(approvalStore, {
              ...decision.awaitingApprovalRecord,
              attempt_number: attemptNumber,
              base_revision: baseRevision,
              evidence_hash: evHash,
            });
            saveQaApprovalStore(paths.approvalPath, approvalStore);
            routingTelemetry.push(buildAttemptTelemetry({
              bugId: bugCase.case_id,
              category: decision.category,
              route: decision.route,
              elapsedMs: 0,
              escalationCount,
              testOutcome: 'not_run',
              finalStatus: 'AWAITING_MODEL_APPROVAL',
              rationale: decision.rationale,
              overrideApplied: decision.overrideApplied,
            }));
            unprocessedCaseIds.delete(bugCase.case_id);
            deferredAdditions.push({
              deferred_id: `def-${randomUUID().slice(0, 8)}`,
              run_id: runId,
              source_run_id: ingestion.sourceRunId,
              case_id: bugCase.case_id,
              muse_test_id: bugCase.muse_test_id,
              reported_status: bugCase.reported_status,
              classification: 'uncertain_deferred',
              remediation_status: 'blocked',
              verification_status: 'not_run',
              reason: `AWAITING_MODEL_APPROVAL: ${decision.route.model} (${decision.route.effort}) — ${decision.awaitingApprovalRecord.escalation_reason}`,
              evidence: bugCase.evidence,
              next_action: decision.awaitingApprovalRecord.next_action,
              recorded_at: localTimestamp(),
              resolved: false,
            });
            if (status === 'completed') status = 'partial';
            break;
          }

          if (grant) {
            consumeApprovalGrant(approvalStore, grant);
            saveQaApprovalStore(paths.approvalPath, approvalStore);
          }

          attemptSeq++;
          const batchId = `${runId}-bug-${String(attemptSeq).padStart(3, '0')}`;
          batchIds.push(batchId);
          const request: QaRemediationRequestV1 = {
            schema_version: 1,
            run_id: runId,
            batch_id: batchId,
            source_run_id: ingestion.sourceRunId,
            mode: effectiveMode,
            authorization,
            cases: [bugCase],
          };
          const reqCheck = validateQaRequest(request, evidenceDir);
          requireValue(reqCheck.valid, 'QA_INVALID_REQUEST_CONSTRUCTED');

          const batchDir = path.join(batchesDir, batchId);
          fs.mkdirSync(batchDir, { recursive: true });
          const requestPath = path.join(batchDir, 'request.json');
          const resultPath = path.join(batchDir, 'result.json');
          atomicWriteFile(requestPath, `${JSON.stringify(request, null, 2)}\n`);
          if (!dispatchedCaseIds.includes(bugCase.case_id)) {
            dispatchedCaseIds.push(bugCase.case_id);
          }

          const execResult = await runner.run({
            provider,
            mode: effectiveMode,
            workspaceDir,
            requestPath,
            evidenceDir,
            resultPath,
            logDir: batchDir,
            model: decision.route.model,
            reasoningEffort: decision.route.effort,
            bugId: bugCase.case_id,
            bugCase,
            category: decision.category,
            contextMode: qaCfg.contextMode,
            attemptNumber,
            modelApproval: grant,
            signal: options.signal,
          });

          if (execResult.possiblyMutated) {
            reconciliationReason = `Provider '${provider}' ended with outcome='${execResult.outcome}' (exit=${execResult.exitCode}) during remediate_confirmed; inspect workspace before retry.`;
            status = 'reconciliation_required';
            providerErrors.push({
              code: 'QA_PROVIDER_INTERRUPTED_MUTATION',
              message: reconciliationReason,
              case_id: bugCase.case_id,
              retryable: false,
            });
            abortedByReconciliation = true;
            break;
          }

          if (!execResult.rawResultText) {
            providerErrors.push({
              code: 'QA_PROVIDER_MISSING_RESULT',
              message: `Provider '${provider}' did not produce result file (outcome=${execResult.outcome}, exit=${execResult.exitCode}).`,
              case_id: bugCase.case_id,
              retryable: true,
            });
            status = 'failed';
            break;
          }

          let parsedResult: unknown;
          try {
            parsedResult = JSON.parse(execResult.rawResultText);
          } catch {
            providerErrors.push({
              code: 'QA_PROVIDER_INVALID_JSON',
              message: `Provider '${provider}' wrote invalid JSON to result_path.`,
              case_id: bugCase.case_id,
              retryable: false,
            });
            status = 'failed';
            break;
          }

          const resCheck = validateQaResult(parsedResult, request);
          if (!resCheck.valid) {
            providerErrors.push(...resCheck.errors);
            if (effectiveMode === 'remediate_confirmed') {
              reconciliationReason = `Provider '${provider}' returned invalid v1 result during remediate_confirmed; workspace inspection required.`;
              status = 'reconciliation_required';
              abortedByReconciliation = true;
              break;
            }
            status = 'failed';
            break;
          }

          const validResult = parsedResult as QaRemediationResultV1;
          const caseRes = validResult.cases.find(c => c.case_id === bugCase.case_id);
          const testOutcome: QaRoutingAttemptTelemetry['test_outcome'] = caseRes?.verification_status === 'passed'
            ? 'passed'
            : caseRes?.verification_status === 'failed'
              ? 'failed'
              : caseRes?.verification_status === 'blocked'
                ? 'blocked'
                : 'not_run';
          const attemptFinalStatus: QaRoutingAttemptTelemetry['final_status'] = caseRes?.remediation_status === 'implemented' && caseRes?.verification_status === 'passed'
            ? 'verified_fix'
            : caseRes?.remediation_status === 'blocked' || caseRes?.classification === 'test_environment_blocker'
              ? 'blocked'
              : caseRes?.remediation_status === 'failed' || validResult.execution_status === 'failed'
                ? 'failed'
                : 'investigated';
          routingTelemetry.push(buildAttemptTelemetry({
            bugId: bugCase.case_id,
            category: decision.category,
            route: decision.route,
            elapsedMs: execResult.elapsedMs ?? 0,
            escalationCount,
            testOutcome,
            finalStatus: attemptFinalStatus,
            rationale: decision.rationale,
            overrideApplied: decision.overrideApplied,
            ...(execResult.tokens ? { tokens: execResult.tokens } : {}),
          }));
          const trigger = caseRes
            ? (caseRes.classification === 'test_environment_blocker'
                ? 'infrastructure_failure'
                : caseRes.remediation_status === 'implemented' && caseRes.verification_status === 'failed'
                  ? 'verification_failed'
                  : caseRes.classification === 'uncertain_deferred'
                    ? 'root_cause_unestablished'
                    : null)
            : 'root_cause_unestablished';

          if (trigger && trigger !== 'infrastructure_failure') {
            previousAttempts.push({
              model: decision.route.model,
              effort: decision.route.effort,
              outcome: trigger,
            });
            const nextEsc = computeNextEscalationRoute({
              currentRoute: decision.route,
              escalationCount,
              trigger,
              config: resolvedRoutingCfg,
              catalog: modelCatalog,
            });
            if (nextEsc.action === 'escalate') {
              escalationCount++;
              attemptNumber++;
              currentRouteOverride = nextEsc.nextRoute;
              escalationReason = `Escalated after ${trigger} on ${decision.route.model} (${decision.route.effort}).`;
              continue;
            }
          }

          batchResults.push(validResult);
          for (const itemRes of validResult.cases) {
            unprocessedCaseIds.delete(itemRes.case_id);
            ledger.cases.push({
              case_id: itemRes.case_id,
              muse_test_id: itemRes.muse_test_id,
              reported_status: itemRes.reported_status,
              source_run_id: ingestion.sourceRunId,
              failure_fingerprint: bugCase.failure_fingerprint,
              evidence_hash: evHash,
              base_revision: validResult.base_revision,
              classification: itemRes.classification,
              remediation_status: itemRes.remediation_status,
              verification_status: itemRes.verification_status,
              run_id: runId,
              updated_at: localTimestamp(),
            });

            const needsDeferred = itemRes.classification === 'uncertain_deferred'
              || itemRes.remediation_status === 'blocked'
              || itemRes.remediation_status === 'failed'
              || (itemRes.remediation_status === 'implemented' && itemRes.verification_status !== 'passed');
            if (needsDeferred) {
              deferredAdditions.push({
                deferred_id: `def-${randomUUID().slice(0, 8)}`,
                run_id: runId,
                source_run_id: ingestion.sourceRunId,
                case_id: itemRes.case_id,
                muse_test_id: itemRes.muse_test_id,
                reported_status: itemRes.reported_status,
                classification: itemRes.classification,
                remediation_status: itemRes.remediation_status,
                verification_status: itemRes.verification_status,
                reason: itemRes.deferred_reason ?? `Status ${itemRes.remediation_status}/${itemRes.verification_status} requires follow-up.`,
                evidence: itemRes.evidence,
                next_action: itemRes.next_action,
                recorded_at: localTimestamp(),
                resolved: false,
              });
            }
          }
          if (validResult.execution_status === 'partial' && status === 'completed') status = 'partial';
          if (validResult.execution_status === 'failed') status = 'failed';
          break;
        }
      }
    }

    if (unprocessedCaseIds.size > 0 && !dryRun) {
      if (status === 'completed') status = 'partial';
      for (const cid of unprocessedCaseIds) {
        const reqCase = eligibleCases.find(c => c.case_id === cid)!;
        deferredAdditions.push({
          deferred_id: `def-${randomUUID().slice(0, 8)}`,
          run_id: runId,
          source_run_id: ingestion.sourceRunId,
          case_id: cid,
          muse_test_id: reqCase.muse_test_id,
          reported_status: reqCase.reported_status,
          classification: 'unprocessed',
          remediation_status: 'unprocessed',
          verification_status: 'unprocessed',
          reason: reconciliationReason ?? 'Case was not processed before run ended.',
          evidence: reqCase.evidence,
          next_action: 'Inspect provider logs/errors and re-run after resolving the blocker.',
          recorded_at: localTimestamp(),
          resolved: false,
        });
      }
    }

    const finishedAt = localTimestamp();
    const report = buildConsolidatedReport({
      runId,
      status,
      startedAt,
      finishedAt,
      provider,
      mode,
      authorization,
      workspaceDir,
      branchName,
      baseRevision,
      ingestion,
      skippedCases,
      dispatchedCaseIds,
      unprocessedCaseIds: [...unprocessedCaseIds],
      batchResults,
      deferredItems: deferredAdditions,
      providerErrors,
      ...(reconciliationReason ? { reconciliationReason } : {}),
      ...(routingTelemetry.length > 0 ? { routingTelemetry } : {}),
    });

    fs.mkdirSync(paths.logDir, { recursive: true });
    const reportJsonPath = path.join(paths.logDir, `${runId}.json`);
    const reportMdPath = path.join(paths.logDir, `${runId}.md`);
    atomicWriteFile(reportJsonPath, `${JSON.stringify(report, null, 2)}\n`);
    atomicWriteFile(reportMdPath, renderConsolidatedMarkdown(report));
    if (routingTelemetry.length > 0) {
      const telemetryPath = path.join(paths.logDir, `${runId}-telemetry.jsonl`);
      atomicWriteFile(telemetryPath, `${routingTelemetry.map(t => JSON.stringify(t)).join('\n')}\n`);
    }
    if (!dryRun) {
      atomicWriteFile(paths.latestPath, `${JSON.stringify(report, null, 2)}\n`);
      const runRecord: QaLedgerRunRecord = {
        run_id: runId,
        source_run_id: ingestion.sourceRunId,
        source_folder_id: ingestion.sourceFolderId,
        source_folder_name: ingestion.sourceFolderName,
        provider,
        mode,
        authorization,
        workspace_dir: workspaceDir,
        branch_name: branchName,
        base_revision: baseRevision,
        status,
        started_at: startedAt,
        finished_at: finishedAt,
        batch_ids: batchIds,
        dispatched_case_ids: dispatchedCaseIds,
        skipped_case_ids: skippedCases.map(s => s.case_id),
        unprocessed_case_ids: [...unprocessedCaseIds],
        report_markdown_path: reportMdPath,
        report_json_path: reportJsonPath,
        ...(reconciliationReason ? { reconciliation_reason: reconciliationReason } : {}),
      };
      ledger.runs.push(runRecord);
      ledger.deferred.push(...deferredAdditions);
      saveQaLedger(paths.ledgerPath, paths.deferredPath, ledger);
    }

    return report;
  } finally {
    clearInterval(heartbeat);
    lock.release();
  }
}
