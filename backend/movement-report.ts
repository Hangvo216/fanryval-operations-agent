import fs from 'node:fs';
import path from 'node:path';
import { AgentError } from './config.ts';
import { localTimestamp } from './week.ts';
import type {
  ConsolidatedVerificationReport,
  MovementCheckpointDocument,
  SubprocessMovementReport,
  WorkflowCheckpoint,
  WorkflowVerificationMetrics,
} from './movement-types.ts';
import { MOVEMENT_SUCCESS_STATUSES, MOVEMENT_VALID_FINAL_STATUSES } from './movement-types.ts';

export interface ReportValidationInput {
  reportPath: string;
  expectedExecutionId: string;
  expectedWorkflow: 'to_master' | 'to_skipped_new';
  expectedInputChecksum: string;
  expectedExportIds: string[];
  exitCode: number | null;
  dryRun: boolean;
}

/**
 * Validates and reconciles a downstream movement_verification_report.json against the
 * orchestrator's execution ID, input CSV SHA-256 checksum, expected export IDs, and exit code.
 */
export function validateAndReconcileMovementReport(input: ReportValidationInput): SubprocessMovementReport {
  if (!input.reportPath || !fs.existsSync(input.reportPath)) {
    throw new AgentError('MOVEMENT_REPORT_MISSING');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(input.reportPath, 'utf8'));
  } catch {
    throw new AgentError('INVALID_VERIFICATION_REPORT');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new AgentError('INVALID_VERIFICATION_REPORT');
  }

  const report = parsed as SubprocessMovementReport;
  if (report.schema_version !== 1) {
    throw new AgentError('INVALID_VERIFICATION_REPORT');
  }
  if (report.execution_id !== input.expectedExecutionId) {
    throw new AgentError('EXECUTION_ID_MISMATCH');
  }
  if (report.workflow !== input.expectedWorkflow) {
    throw new AgentError('WORKFLOW_MISMATCH');
  }
  if (Boolean(report.dry_run) !== input.dryRun) {
    throw new AgentError('DRY_RUN_MISMATCH');
  }
  if (!['COMPLETED', 'NO_OP', 'PARTIALLY_COMPLETED', 'FAILED'].includes(report.status)) {
    throw new AgentError('INVALID_VERIFICATION_REPORT');
  }
  if (input.exitCode !== null && input.exitCode !== report.exit_code) {
    throw new AgentError('SUBPROCESS_EXIT_CODE_MISMATCH');
  }
  if (report.status === 'COMPLETED' && report.exit_code !== 0) {
    throw new AgentError('SUBPROCESS_EXIT_CODE_MISMATCH');
  }

  if (!report.execution_manifest || !fs.existsSync(report.execution_manifest)) {
    throw new AgentError('MOVEMENT_MANIFEST_MISSING');
  }

  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(fs.readFileSync(report.execution_manifest, 'utf8')) as Record<string, unknown>;
  } catch {
    throw new AgentError('INVALID_MOVEMENT_MANIFEST');
  }

  if (manifest.execution_id !== input.expectedExecutionId || manifest.workflow !== input.expectedWorkflow) {
    throw new AgentError('MOVEMENT_MANIFEST_MISMATCH');
  }
  if (manifest.input_sha256 !== input.expectedInputChecksum) {
    throw new AgentError('CSV_CHECKSUM_MISMATCH');
  }

  if (!Array.isArray(report.records) || !report.metrics || typeof report.metrics !== 'object') {
    throw new AgentError('INVALID_VERIFICATION_REPORT');
  }

  const expectedSet = new Set(input.expectedExportIds);
  const seenIds = new Set<string>();
  let computedSuccess = 0;
  let computedUnresolved = 0;
  const statusCounts: Record<string, number> = {};

  for (const record of report.records) {
    if (!record || typeof record !== 'object' || typeof record.id !== 'string' || !record.id) {
      throw new AgentError('INVALID_VERIFICATION_REPORT');
    }
    if (seenIds.has(record.id) || !expectedSet.has(record.id)) {
      throw new AgentError('REPORT_EXPORT_ID_MISMATCH');
    }
    seenIds.add(record.id);

    if (!MOVEMENT_VALID_FINAL_STATUSES.has(record.final_status)) {
      throw new AgentError('INVALID_RECORD_FINAL_STATUS');
    }
    statusCounts[record.final_status] = (statusCounts[record.final_status] ?? 0) + 1;

    if (MOVEMENT_SUCCESS_STATUSES.has(record.final_status)) {
      computedSuccess += 1;
      if (record.source_match_count_after !== 0 || record.destination_match_count_after !== 1) {
        throw new AgentError('MOVEMENT_VERIFICATION_EVIDENCE_INVALID');
      }
      if (record.final_status === 'RECOVERED_FROM_BACKUP') {
        if (record.found_in_backup !== true || !record.backup_file_path || !record.backup_timestamp) {
          throw new AgentError('BACKUP_RECOVERY_EVIDENCE_MISSING');
        }
      }
    } else {
      computedUnresolved += 1;
    }
  }

  if (seenIds.size !== expectedSet.size) {
    throw new AgentError('MISSING_REPORT_EXPORT_IDS');
  }

  const metrics = report.metrics;
  if (
    !Number.isSafeInteger(metrics.total_verified_successful_records) ||
    !Number.isSafeInteger(metrics.total_unresolved_records) ||
    !metrics.final_status_counts ||
    typeof metrics.final_status_counts !== 'object'
  ) {
    throw new AgentError('INVALID_VERIFICATION_REPORT');
  }

  if (
    metrics.total_verified_successful_records !== computedSuccess ||
    metrics.total_unresolved_records !== computedUnresolved ||
    metrics.unique_input_export_ids !== expectedSet.size
  ) {
    throw new AgentError('REPORT_RECONCILIATION_FAILED');
  }

  let statusSum = 0;
  for (const statusName of MOVEMENT_VALID_FINAL_STATUSES) {
    const reported = metrics.final_status_counts[statusName] ?? 0;
    const actual = statusCounts[statusName] ?? 0;
    if (reported !== actual) {
      throw new AgentError('REPORT_RECONCILIATION_FAILED');
    }
    statusSum += reported;
  }
  if (statusSum !== expectedSet.size) {
    throw new AgentError('REPORT_RECONCILIATION_FAILED');
  }

  const unidentified = Array.isArray(report.unidentified_invalid_records) ? report.unidentified_invalid_records.length : 0;
  if (report.status === 'COMPLETED' && (computedUnresolved > 0 || unidentified > 0)) {
    throw new AgentError('REPORT_STATUS_INCONSISTENT');
  }

  return report;
}

function roundPercentage(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Math.round((numerator / denominator) * 10_000) / 100;
}

/**
 * Computes mutually exclusive per-workflow metrics combining export, conflict detection,
 * and verified movement results.
 */
export function computeWorkflowMetrics(wf: WorkflowCheckpoint): WorkflowVerificationMetrics {
  const report = wf.verifiedReport;
  const m = report?.metrics;
  const counts = m?.final_status_counts ?? {};

  const conflictingDirectionRecords = wf.conflictingRecords.length;
  const dataConflictRecords = counts.DATA_CONFLICT ?? 0;
  const conflictingRecords = conflictingDirectionRecords + dataConflictRecords;

  const successfullyMoved = m?.records_successfully_moved_from_source ?? 0;
  const recoveredFromBackup = m?.records_successfully_recovered_from_backup ?? 0;
  const alreadyCompleted = m?.records_already_in_destination ?? 0;
  const failedMovement = m?.records_failed_movement ?? 0;
  const failedBackupRecovery = m?.records_failed_backup_recovery ?? 0;
  const missingEverywhere = m?.records_missing_everywhere ?? 0;
  const invalidMovementInputs = (counts.INVALID_INPUT ?? 0) + (m?.unidentified_invalid_rows ?? 0);
  const invalidBackupRecords = counts.INVALID_BACKUP_RECORD ?? 0;

  const totalVerifiedSuccessful = successfullyMoved + recoveredFromBackup + alreadyCompleted;

  // If movement did not produce a verified report (e.g., export failed or movement crashed before report),
  // any non-conflicting exported records that weren't verified successful are unresolved.
  const nonConflictingExported = Math.max(0, wf.exportedRecords - conflictingDirectionRecords);
  const unresolvedFromMovement = report
    ? failedMovement + failedBackupRecovery + missingEverywhere + dataConflictRecords + invalidMovementInputs + invalidBackupRecords
    : nonConflictingExported;

  const totalUnresolved = unresolvedFromMovement + conflictingDirectionRecords + wf.invalidExportRecords;
  const denominator = totalVerifiedSuccessful + totalUnresolved;

  return {
    pendingDatabaseRecords: wf.pendingDatabaseRecords,
    exportedRecords: wf.exportedRecords,
    databaseAcknowledgments: wf.databaseAcknowledgments,
    invalidExportRecords: wf.invalidExportRecords,
    foundInActiveSource: m?.records_found_in_active_source ?? 0,
    notFoundInActiveSource: m?.records_not_found_in_active_source ?? 0,
    successfullyMoved,
    failedMovement: report ? failedMovement : nonConflictingExported,
    alreadyCompleted,
    foundInBackup: m?.records_found_in_backup ?? 0,
    recoveredFromBackup,
    failedBackupRecovery,
    missingEverywhere,
    conflictingRecords,
    conflictingDirectionRecords,
    dataConflictRecords,
    invalidMovementInputs,
    invalidBackupRecords,
    totalVerifiedSuccessful,
    totalUnresolved,
    verifiedSuccessPercentage: roundPercentage(totalVerifiedSuccessful, denominator),
  };
}

function sumWorkflowMetrics(a: WorkflowVerificationMetrics, b: WorkflowVerificationMetrics): WorkflowVerificationMetrics {
  const totalVerifiedSuccessful = a.totalVerifiedSuccessful + b.totalVerifiedSuccessful;
  const totalUnresolved = a.totalUnresolved + b.totalUnresolved;
  return {
    pendingDatabaseRecords: a.pendingDatabaseRecords + b.pendingDatabaseRecords,
    exportedRecords: a.exportedRecords + b.exportedRecords,
    databaseAcknowledgments: a.databaseAcknowledgments + b.databaseAcknowledgments,
    invalidExportRecords: a.invalidExportRecords + b.invalidExportRecords,
    foundInActiveSource: a.foundInActiveSource + b.foundInActiveSource,
    notFoundInActiveSource: a.notFoundInActiveSource + b.notFoundInActiveSource,
    successfullyMoved: a.successfullyMoved + b.successfullyMoved,
    failedMovement: a.failedMovement + b.failedMovement,
    alreadyCompleted: a.alreadyCompleted + b.alreadyCompleted,
    foundInBackup: a.foundInBackup + b.foundInBackup,
    recoveredFromBackup: a.recoveredFromBackup + b.recoveredFromBackup,
    failedBackupRecovery: a.failedBackupRecovery + b.failedBackupRecovery,
    missingEverywhere: a.missingEverywhere + b.missingEverywhere,
    conflictingRecords: a.conflictingRecords + b.conflictingRecords,
    conflictingDirectionRecords: a.conflictingDirectionRecords + b.conflictingDirectionRecords,
    dataConflictRecords: a.dataConflictRecords + b.dataConflictRecords,
    invalidMovementInputs: a.invalidMovementInputs + b.invalidMovementInputs,
    invalidBackupRecords: a.invalidBackupRecords + b.invalidBackupRecords,
    totalVerifiedSuccessful,
    totalUnresolved,
    verifiedSuccessPercentage: roundPercentage(totalVerifiedSuccessful, totalVerifiedSuccessful + totalUnresolved),
  };
}

function existingArtifact(dir: string, filename: string): string | null {
  const full = path.join(dir, filename);
  return fs.existsSync(full) ? full : null;
}

/**
 * Builds the consolidated JSON verification report for an execution.
 */
export function buildConsolidatedReport(
  doc: MovementCheckpointDocument,
  executionDir: string,
): ConsolidatedVerificationReport {
  const finishedAt = doc.finishedAt ?? localTimestamp();
  const startMs = Date.parse(doc.startedAt);
  const endMs = Date.parse(finishedAt);
  const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;

  const wfAMetrics = computeWorkflowMetrics(doc.workflows.workflow_a);
  const wfBMetrics = computeWorkflowMetrics(doc.workflows.workflow_b);
  const overall = sumWorkflowMetrics(wfAMetrics, wfBMetrics);

  const wfADir = path.join(executionDir, 'workflow_a');
  const wfBDir = path.join(executionDir, 'workflow_b');

  return {
    schemaVersion: 1,
    executionId: doc.executionId,
    timestampPrefix: doc.timestampPrefix,
    workflowSelection: doc.workflowSelection,
    target: doc.target,
    dryRun: doc.dryRun,
    status: doc.overallStatus,
    errorCode: doc.errorCode,
    errorMessage: doc.errorMessage,
    startedAt: doc.startedAt,
    finishedAt,
    durationMs,
    previousExecutionRecovery: doc.previousExecutionRecovery,
    retryCounts: {
      workflow_a: { ...doc.workflows.workflow_a.retryCounts },
      workflow_b: { ...doc.workflows.workflow_b.retryCounts },
      total:
        doc.workflows.workflow_a.retryCounts.export +
        doc.workflows.workflow_a.retryCounts.movement +
        doc.workflows.workflow_b.retryCounts.export +
        doc.workflows.workflow_b.retryCounts.movement,
    },
    originalCsvPaths: {
      workflow_a: doc.workflows.workflow_a.originalCsvPath,
      workflow_b: doc.workflows.workflow_b.originalCsvPath,
    },
    backupRecoverySummary: {
      workflow_a: {
        foundInBackup: wfAMetrics.foundInBackup,
        recoveredFromBackup: wfAMetrics.recoveredFromBackup,
        failedBackupRecovery: wfAMetrics.failedBackupRecovery,
        artifactPath: existingArtifact(wfADir, 'backup_recovered_records.csv'),
      },
      workflow_b: {
        foundInBackup: wfBMetrics.foundInBackup,
        recoveredFromBackup: wfBMetrics.recoveredFromBackup,
        failedBackupRecovery: wfBMetrics.failedBackupRecovery,
        artifactPath: existingArtifact(wfBDir, 'backup_recovered_records.csv'),
      },
      totalFoundInBackup: wfAMetrics.foundInBackup + wfBMetrics.foundInBackup,
      totalRecoveredFromBackup: wfAMetrics.recoveredFromBackup + wfBMetrics.recoveredFromBackup,
      totalFailedBackupRecovery: wfAMetrics.failedBackupRecovery + wfBMetrics.failedBackupRecovery,
    },
    failedRecordLocations: {
      workflow_a: {
        failedRecordsCsv: existingArtifact(wfADir, 'failed_records.csv'),
        missingRecordsCsv: existingArtifact(wfADir, 'missing_records.csv'),
        conflictingRecordsCsv: existingArtifact(wfADir, 'conflicting_records.csv'),
      },
      workflow_b: {
        failedRecordsCsv: existingArtifact(wfBDir, 'failed_records.csv'),
        missingRecordsCsv: existingArtifact(wfBDir, 'missing_records.csv'),
        conflictingRecordsCsv: existingArtifact(wfBDir, 'conflicting_records.csv'),
      },
    },
    errorLogLocations: {
      orchestratorErrorLog: path.join(executionDir, 'error.log'),
      workflow_a: existingArtifact(wfADir, 'movement_error.log'),
      workflow_b: existingArtifact(wfBDir, 'movement_error.log'),
    },
    workflows: {
      workflow_a: wfAMetrics,
      workflow_b: wfBMetrics,
    },
    overall,
  };
}

/**
 * Renders the consolidated human-readable Markdown verification summary.
 */
export function renderConsolidatedMarkdown(report: ConsolidatedVerificationReport): string {
  const a = report.workflows.workflow_a;
  const b = report.workflows.workflow_b;
  const o = report.overall;

  const rows: Array<[string, string | number, string | number, string | number]> = [
    ['Pending database records', a.pendingDatabaseRecords, b.pendingDatabaseRecords, o.pendingDatabaseRecords],
    ['Exported records', a.exportedRecords, b.exportedRecords, o.exportedRecords],
    ['Database acknowledgments', a.databaseAcknowledgments, b.databaseAcknowledgments, o.databaseAcknowledgments],
    ['Invalid export records', a.invalidExportRecords, b.invalidExportRecords, o.invalidExportRecords],
    ['Records found in active source', a.foundInActiveSource, b.foundInActiveSource, o.foundInActiveSource],
    ['Records not found in active source', a.notFoundInActiveSource, b.notFoundInActiveSource, o.notFoundInActiveSource],
    ['Successfully moved records', a.successfullyMoved, b.successfullyMoved, o.successfullyMoved],
    ['Failed movement records', a.failedMovement, b.failedMovement, o.failedMovement],
    ['Already completed records', a.alreadyCompleted, b.alreadyCompleted, o.alreadyCompleted],
    ['Records found in backup', a.foundInBackup, b.foundInBackup, o.foundInBackup],
    ['Successfully recovered backup records', a.recoveredFromBackup, b.recoveredFromBackup, o.recoveredFromBackup],
    ['Failed backup recoveries', a.failedBackupRecovery, b.failedBackupRecovery, o.failedBackupRecovery],
    ['Records missing everywhere', a.missingEverywhere, b.missingEverywhere, o.missingEverywhere],
    ['Conflicting records', a.conflictingRecords, b.conflictingRecords, o.conflictingRecords],
    ['Total verified successful records', a.totalVerifiedSuccessful, b.totalVerifiedSuccessful, o.totalVerifiedSuccessful],
    ['Total unresolved records', a.totalUnresolved, b.totalUnresolved, o.totalUnresolved],
    ['Verified success percentage', `${a.verifiedSuccessPercentage}%`, `${b.verifiedSuccessPercentage}%`, `${o.verifiedSuccessPercentage}%`],
  ];

  const lines: string[] = [
    '# MOVING MASTER / SKIPPED NEW — EXECUTION SUMMARY',
    '',
    `- **Execution ID:** \`${report.executionId}\``,
    `- **Status:** **${report.status}**`,
    `- **Workflow Selection:** ${report.workflowSelection}`,
    `- **Target:** ${report.target}`,
    `- **Dry Run:** ${report.dryRun ? 'yes' : 'no'}`,
    `- **Duration:** ${report.durationMs} ms`,
    `- **Started At:** ${report.startedAt}`,
    `- **Finished At:** ${report.finishedAt}`,
    `- **Retry Counts:** Workflow A (export=${report.retryCounts.workflow_a.export}, movement=${report.retryCounts.workflow_a.movement}), Workflow B (export=${report.retryCounts.workflow_b.export}, movement=${report.retryCounts.workflow_b.movement}), Total=${report.retryCounts.total}`,
    `- **Previous Execution Recovery:** ${report.previousExecutionRecovery.action}${report.previousExecutionRecovery.previousExecutionId ? ` (\`${report.previousExecutionRecovery.previousExecutionId}\` -> ${report.previousExecutionRecovery.outcome ?? 'unknown'})` : ''}${report.previousExecutionRecovery.preservedUnresolvedCount > 0 ? ` (preserved unresolved: ${report.previousExecutionRecovery.preservedUnresolvedCount})` : ''}`,
    ...(report.errorCode ? [`- **Error:** \`${report.errorCode}\`${report.errorMessage ? ` — ${report.errorMessage}` : ''}`] : []),
    '',
    '## Consolidated Verification Metrics',
    '',
    '| Metric | Workflow A (Skipped New -> Master) | Workflow B (Master -> Skipped New) | Overall |',
    '| --- | ---: | ---: | ---: |',
    ...rows.map(([label, va, vb, vo]) => `| ${label} | ${va} | ${vb} | ${vo} |`),
    '',
    '## Artifacts & Logs',
    '',
    `- **Workflow A Original CSV:** ${report.originalCsvPaths.workflow_a ? `\`${report.originalCsvPaths.workflow_a}\`` : 'none'}`,
    `- **Workflow B Original CSV:** ${report.originalCsvPaths.workflow_b ? `\`${report.originalCsvPaths.workflow_b}\`` : 'none'}`,
    `- **Backup Recovery Summary:** found=${report.backupRecoverySummary.totalFoundInBackup}, recovered=${report.backupRecoverySummary.totalRecoveredFromBackup}, failed=${report.backupRecoverySummary.totalFailedBackupRecovery}`,
    `- **Workflow A Backup Artifact:** ${report.backupRecoverySummary.workflow_a.artifactPath ? `\`${report.backupRecoverySummary.workflow_a.artifactPath}\`` : 'none'}`,
    `- **Workflow B Backup Artifact:** ${report.backupRecoverySummary.workflow_b.artifactPath ? `\`${report.backupRecoverySummary.workflow_b.artifactPath}\`` : 'none'}`,
    `- **Workflow A Failed / Missing / Conflicting:** ${[report.failedRecordLocations.workflow_a.failedRecordsCsv, report.failedRecordLocations.workflow_a.missingRecordsCsv, report.failedRecordLocations.workflow_a.conflictingRecordsCsv].filter(Boolean).map(p => `\`${p}\``).join(', ') || 'none'}`,
    `- **Workflow B Failed / Missing / Conflicting:** ${[report.failedRecordLocations.workflow_b.failedRecordsCsv, report.failedRecordLocations.workflow_b.missingRecordsCsv, report.failedRecordLocations.workflow_b.conflictingRecordsCsv].filter(Boolean).map(p => `\`${p}\``).join(', ') || 'none'}`,
    `- **Orchestrator Error Log:** \`${report.errorLogLocations.orchestratorErrorLog}\``,
    `- **Workflow A Movement Error Log:** ${report.errorLogLocations.workflow_a ? `\`${report.errorLogLocations.workflow_a}\`` : 'none'}`,
    `- **Workflow B Movement Error Log:** ${report.errorLogLocations.workflow_b ? `\`${report.errorLogLocations.workflow_b}\`` : 'none'}`,
    '',
  ];

  return lines.join('\n');
}
