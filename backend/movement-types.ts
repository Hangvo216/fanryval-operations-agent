export type WorkflowSelection = 'all' | 'move-to-master' | 'move-to-skipped-new';
export type MovementWorkflowKey = 'workflow_a' | 'workflow_b';
export type MovementTarget = 'local-test' | 'local' | 'production';

export type MovementStage =
  | 'PENDING'
  | 'EXPORTING'
  | 'EXPORTED'
  | 'EXPORT_ACKNOWLEDGED'
  | 'MOVING'
  | 'VERIFYING'
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'FAILED'
  | 'NO_OP';

export type OverallExecutionStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'INTERRUPTED'
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'FAILED'
  | 'NO_OP'
  | 'DRY_RUN';

export const MOVEMENT_SUCCESS_STATUSES = new Set([
  'MOVED_SUCCESSFULLY',
  'RECOVERED_FROM_BACKUP',
  'ALREADY_IN_DESTINATION',
]);

export const MOVEMENT_VALID_FINAL_STATUSES = new Set([
  'MOVED_SUCCESSFULLY',
  'RECOVERED_FROM_BACKUP',
  'ALREADY_IN_DESTINATION',
  'MOVE_FAILED',
  'BACKUP_RECOVERY_FAILED',
  'MISSING_EVERYWHERE',
  'INVALID_INPUT',
  'INVALID_BACKUP_RECORD',
  'DATA_CONFLICT',
]);

export interface ExportRecord {
  id: string;
  youtube_channel: string;
  youtube_id: string;
}

export interface ExportErrorRecord {
  id: string | null;
  reason: string;
  detail: string;
}

export interface ExportWorkflowResult {
  executionId: string;
  workflow: 'master' | 'skipped_new';
  csvPath: string | null;
  csvChecksum: string | null;
  pendingCount: number;
  exportedCount: number;
  wouldExportCount: number;
  acknowledgedCount: number;
  invalidCount: number;
  errors: ExportErrorRecord[];
  status: string;
}

export interface ExportEnvelope {
  executionId: string;
  timestampPrefix: string;
  workflow: 'master' | 'skipped_new' | 'both';
  target: 'local' | 'production';
  dryRun: boolean;
  resume: boolean;
  status: string;
  results: ExportWorkflowResult[];
}

export interface MovementAttemptEntry {
  attemptNumber: number;
  mode: 'fresh' | 'resume' | 'retry-unresolved' | 'dry-run';
  startedAt: string;
  finishedAt: string;
  exitCode: number | null;
  outcome: string;
  status: string | null;
  attemptDirectory: string | null;
  reportPath: string | null;
  error: string | null;
}

export interface SubprocessRecordOutcome {
  id: string | null;
  youtube_channel: string;
  youtube_id: string;
  workflow: 'to_master' | 'to_skipped_new';
  source_file_path: string | null;
  destination_file_path: string | null;
  source_match_count_before: number | null;
  destination_match_count_before: number | null;
  found_in_backup: boolean;
  backup_file_path: string | null;
  backup_timestamp: string | null;
  source_match_count_after: number | null;
  destination_match_count_after: number | null;
  final_status: string;
  attempt_number: number;
  reason: string;
  execution_timestamp: string;
  planned_action: string;
  journal_path: string;
}

export interface SubprocessMovementMetrics {
  total_input_rows: number;
  unique_input_export_ids: number;
  unique_valid_input_records: number;
  duplicate_input_rows: number;
  conflicting_export_id_rows: number;
  invalid_input_rows: number;
  unidentified_invalid_rows: number;
  records_found_in_active_source: number;
  records_not_found_in_active_source: number;
  records_already_in_destination: number;
  records_successfully_moved_from_source: number;
  records_failed_movement: number;
  records_requiring_backup_lookup: number;
  records_found_in_backup: number;
  records_successfully_recovered_from_backup: number;
  records_failed_backup_recovery: number;
  records_missing_everywhere: number;
  records_with_data_conflicts: number;
  total_verified_successful_records: number;
  total_unresolved_records: number;
  verified_success_percentage: number;
  final_status_counts: Record<string, number>;
}

export interface SubprocessMovementReport {
  schema_version: 1;
  workflow: 'to_master' | 'to_skipped_new';
  execution_id: string;
  attempt_number: number;
  dry_run: boolean;
  status: 'COMPLETED' | 'NO_OP' | 'PARTIALLY_COMPLETED' | 'FAILED';
  exit_code: number;
  metrics: SubprocessMovementMetrics;
  records: SubprocessRecordOutcome[];
  unidentified_invalid_records: SubprocessRecordOutcome[];
  attempt_directory: string;
  execution_manifest: string;
  started_at: string;
  finished_at: string;
  error: string;
}

export interface ConflictingRecordEntry {
  id: string;
  youtube_channel: string;
  youtube_id: string;
  reason: string;
}

export interface WorkflowCheckpoint {
  workflowKey: MovementWorkflowKey;
  enabled: boolean;
  stage: MovementStage;
  exportWorkflow: 'master' | 'skipped_new';
  movementWorkflow: 'to_master' | 'to_skipped_new';
  originalCsvPath: string | null;
  csvChecksum: string | null;
  movementInputCsvPath: string | null;
  movementInputCsvChecksum: string | null;
  exportedRecordIds: string[];
  exportAckStatus: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'NO_OP' | 'FAILED';
  pendingDatabaseRecords: number;
  exportedRecords: number;
  databaseAcknowledgments: number;
  invalidExportRecords: number;
  exportErrors: ExportErrorRecord[];
  conflictingRecords: ConflictingRecordEntry[];
  movementAttempts: MovementAttemptEntry[];
  verifiedSuccessfulRecordIds: string[];
  unresolvedRecordIds: string[];
  downstreamReportPath: string | null;
  downstreamAttemptDirectory: string | null;
  retryCounts: { export: number; movement: number };
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
  exportResultPath: string | null;
  verifiedReport: SubprocessMovementReport | null;
}

export interface PreviousExecutionRecovery {
  detected: boolean;
  previousExecutionId: string | null;
  action: 'none' | 'resumed' | 'preserved_permanent_unresolved' | 'failed';
  outcome: string | null;
  preservedUnresolvedCount: number;
}

export interface MovementCheckpointDocument {
  schemaVersion: 1;
  executionId: string;
  timestampPrefix: string;
  workflowSelection: WorkflowSelection;
  target: MovementTarget;
  dryRun: boolean;
  overallStatus: OverallExecutionStatus;
  errorCode: string | null;
  errorMessage: string | null;
  previousExecutionRecovery: PreviousExecutionRecovery;
  workflows: {
    workflow_a: WorkflowCheckpoint;
    workflow_b: WorkflowCheckpoint;
  };
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
}

export interface WorkflowVerificationMetrics {
  pendingDatabaseRecords: number;
  exportedRecords: number;
  databaseAcknowledgments: number;
  invalidExportRecords: number;
  foundInActiveSource: number;
  notFoundInActiveSource: number;
  successfullyMoved: number;
  failedMovement: number;
  alreadyCompleted: number;
  foundInBackup: number;
  recoveredFromBackup: number;
  failedBackupRecovery: number;
  missingEverywhere: number;
  conflictingRecords: number;
  conflictingDirectionRecords: number;
  dataConflictRecords: number;
  invalidMovementInputs: number;
  invalidBackupRecords: number;
  totalVerifiedSuccessful: number;
  totalUnresolved: number;
  verifiedSuccessPercentage: number;
}

export interface ConsolidatedVerificationReport {
  schemaVersion: 1;
  executionId: string;
  timestampPrefix: string;
  workflowSelection: WorkflowSelection;
  target: MovementTarget;
  dryRun: boolean;
  status: OverallExecutionStatus;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  previousExecutionRecovery: PreviousExecutionRecovery;
  retryCounts: {
    workflow_a: { export: number; movement: number };
    workflow_b: { export: number; movement: number };
    total: number;
  };
  originalCsvPaths: {
    workflow_a: string | null;
    workflow_b: string | null;
  };
  backupRecoverySummary: {
    workflow_a: { foundInBackup: number; recoveredFromBackup: number; failedBackupRecovery: number; artifactPath: string | null };
    workflow_b: { foundInBackup: number; recoveredFromBackup: number; failedBackupRecovery: number; artifactPath: string | null };
    totalFoundInBackup: number;
    totalRecoveredFromBackup: number;
    totalFailedBackupRecovery: number;
  };
  failedRecordLocations: {
    workflow_a: { failedRecordsCsv: string | null; missingRecordsCsv: string | null; conflictingRecordsCsv: string | null };
    workflow_b: { failedRecordsCsv: string | null; missingRecordsCsv: string | null; conflictingRecordsCsv: string | null };
  };
  errorLogLocations: {
    orchestratorErrorLog: string;
    workflow_a: string | null;
    workflow_b: string | null;
  };
  workflows: {
    workflow_a: WorkflowVerificationMetrics;
    workflow_b: WorkflowVerificationMetrics;
  };
  overall: WorkflowVerificationMetrics;
}
