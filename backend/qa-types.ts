export type QaMode = 'investigate_only' | 'remediate_confirmed';
export type QaContextMode = 'optimized' | 'full';
export type QaProviderName = 'codex' | 'antigravity';
export type QaReportedStatus = 'failed' | 'blocked';
export type QaExecutionStatus = 'completed' | 'partial' | 'failed';
export type QaClassification =
  | 'confirmed_application_bug'
  | 'false_positive'
  | 'already_resolved'
  | 'test_environment_blocker'
  | 'uncertain_deferred';
export type QaRemediationStatus =
  | 'not_applicable'
  | 'not_implemented'
  | 'implemented'
  | 'blocked'
  | 'failed';
export type QaVerificationStatus =
  | 'not_run'
  | 'passed'
  | 'failed'
  | 'blocked'
  | 'not_applicable';
export type QaCheckType = 'static' | 'runtime';

export interface QaAuthorization {
  allowed_change_scopes: string[];
  allowed_test_commands: string[];
  allowed_test_environments: string[];
}

export interface QaRequestCase {
  case_id: string;
  muse_test_id: string | null;
  reported_status: QaReportedStatus;
  title: string | null;
  expected_behavior: string | null;
  actual_behavior: string | null;
  steps: string[] | null;
  evidence: string[];
  source_reference: string | null;
  failure_fingerprint: string | null;
}

export interface QaRemediationRequestV1 {
  schema_version: 1;
  run_id: string;
  batch_id: string;
  source_run_id: string;
  mode: QaMode;
  authorization: QaAuthorization;
  cases: QaRequestCase[];
}

export interface QaResultCase {
  case_id: string;
  muse_test_id: string | null;
  reported_status: QaReportedStatus;
  classification: QaClassification;
  reasoning_summary: string;
  evidence: string[];
  canonical_test_ids: string[];
  root_cause_id: string | null;
  remediation_status: QaRemediationStatus;
  verification_status: QaVerificationStatus;
  deferred_reason: string | null;
  next_action: string | null;
}

export interface QaRootCause {
  root_cause_id: string;
  case_ids: string[];
  description: string;
  evidence: string[];
  changed_files: string[];
  solution_summary: string | null;
}

export interface QaVerificationRecord {
  case_ids: string[];
  command_or_check: string;
  check_type?: QaCheckType;
  environment: string;
  status: QaVerificationStatus;
  evidence: string[];
  not_run_reason: string | null;
}

export interface QaContractError {
  code: string;
  message: string;
  case_id?: string | null;
  retryable?: boolean;
}

export interface QaRemediationResultV1 {
  schema_version: 1;
  run_id: string;
  batch_id: string;
  source_run_id: string;
  execution_status: QaExecutionStatus;
  base_revision: string;
  cases: QaResultCase[];
  root_causes: QaRootCause[];
  changed_files: string[];
  verification: QaVerificationRecord[];
  errors: QaContractError[];
  unprocessed_case_ids?: string[];
}

export type QaChangeScope = 'frontend' | 'backend' | 'database' | 'tests';
export type QaTestEnvironment = 'local';
export type QaReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';

export interface QaProviderConfig {
  executable?: string;
  model?: string;
  reasoningEffort?: QaReasoningEffort;
  timeoutMs?: number;
  remediationCapable?: boolean;
  workspaceDir?: string;
}

export interface QaModelRouteConfig {
  model: string;
  effort: QaReasoningEffort;
}

export interface QaModelCatalogEntryConfig {
  model: string;
  supportedEfforts: QaReasoningEffort[];
  verificationStatus?: 'verified' | 'unverified_approval_required' | 'unsupported';
  verifiedAt?: string;
  verifiedCli?: string;
}

export interface QaRoutingSettingsConfig {
  mode?: 'dynamic' | 'single_model';
  singleModel?: QaModelRouteConfig;
  unknownOrdinaryDefault?: QaModelRouteConfig;
  uncertainHighImpactDefault?: QaModelRouteConfig;
  maxEscalations?: number;
  categories?: Partial<Record<string, QaModelRouteConfig>>;
  escalationLadder?: QaModelRouteConfig[];
  fallbacks?: Record<string, QaModelRouteConfig>;
  modelCatalog?: QaModelCatalogEntryConfig[];
}

export interface QaConfig {
  museParentFolderId: string | null;
  completionMarkerFile?: string;
  workspaceDir?: string;
  defaultProvider?: QaProviderName;
  defaultMode?: QaMode;
  contextMode?: QaContextMode;
  authorization?: QaAuthorization;
  maxBatchCases?: number;
  maxEvidenceBytes?: number;
  maxReportBytes?: number;
  routing?: QaRoutingSettingsConfig;
  providers?: {
    codex?: QaProviderConfig;
    antigravity?: QaProviderConfig;
  };
}

export interface ResolvedQaConfig {
  museParentFolderId: string | null;
  completionMarkerFile: string | null;
  workspaceDir: string;
  defaultProvider: QaProviderName;
  defaultMode: QaMode;
  contextMode?: QaContextMode;
  authorization: QaAuthorization;
  maxBatchCases: number;
  maxEvidenceBytes: number;
  maxReportBytes: number;
  routing?: QaRoutingSettingsConfig;
  providers: {
    codex: Required<Pick<QaProviderConfig, 'executable' | 'timeoutMs' | 'remediationCapable' | 'workspaceDir'>> & {
      model?: string;
      reasoningEffort?: QaReasoningEffort;
    };
    antigravity: Required<Pick<QaProviderConfig, 'executable' | 'timeoutMs' | 'remediationCapable' | 'workspaceDir'>> & {
      model?: string;
      reasoningEffort?: QaReasoningEffort;
    };
  };
}

export interface StagedFileProvenance {
  driveFileId: string;
  name: string;
  relativePath: string;
  mimeType: string;
  sha256: string;
  sizeBytes: number;
  modifiedTime?: string;
}

export interface QaParseIssue {
  code: string;
  message: string;
  sourceFile?: string;
}

export interface QaIngestionSummary {
  sourceRunId: string;
  sourceFolderId: string;
  sourceFolderName: string;
  completionSignal: string;
  totalCasesObserved: number;
  failedCount: number;
  blockedCount: number;
  passedOrOtherCount: number;
  parseIssues: QaParseIssue[];
  stagedReports: StagedFileProvenance[];
  stagedEvidence: StagedFileProvenance[];
  cases: QaRequestCase[];
}

export interface QaSkippedCase {
  case_id: string;
  muse_test_id: string | null;
  reported_status: QaReportedStatus;
  failure_fingerprint: string | null;
  reason: string;
  priorRunId: string;
}

export interface QaDeferredItem {
  deferred_id: string;
  run_id: string;
  source_run_id: string;
  case_id: string;
  muse_test_id: string | null;
  reported_status: QaReportedStatus;
  classification: QaClassification | 'unprocessed';
  remediation_status: QaRemediationStatus | 'unprocessed';
  verification_status: QaVerificationStatus | 'unprocessed';
  reason: string;
  evidence: string[];
  next_action: string | null;
  recorded_at: string;
  resolved: boolean;
}

export interface QaLedgerCaseRecord {
  case_id: string;
  muse_test_id: string | null;
  reported_status: QaReportedStatus;
  source_run_id: string;
  failure_fingerprint: string | null;
  evidence_hash: string;
  base_revision: string;
  classification: QaClassification;
  remediation_status: QaRemediationStatus;
  verification_status: QaVerificationStatus;
  run_id: string;
  updated_at: string;
}

export interface QaLedgerRunRecord {
  run_id: string;
  source_run_id: string;
  source_folder_id: string;
  source_folder_name: string;
  provider: QaProviderName;
  mode: QaMode;
  authorization: QaAuthorization;
  workspace_dir: string;
  branch_name: string | null;
  base_revision: string;
  status: 'in_progress' | 'completed' | 'partial' | 'failed' | 'reconciliation_required' | 'blocked';
  started_at: string;
  finished_at?: string;
  batch_ids: string[];
  dispatched_case_ids: string[];
  skipped_case_ids: string[];
  unprocessed_case_ids: string[];
  report_markdown_path?: string;
  report_json_path?: string;
  reconciliation_reason?: string;
}

export interface QaLedger {
  version: 1;
  runs: QaLedgerRunRecord[];
  cases: QaLedgerCaseRecord[];
  deferred: QaDeferredItem[];
}
