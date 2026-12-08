import type {
  QaAuthorization,
  QaClassification,
  QaContractError,
  QaDeferredItem,
  QaIngestionSummary,
  QaMode,
  QaProviderName,
  QaRemediationResultV1,
  QaResultCase,
  QaRootCause,
  QaSkippedCase,
  QaVerificationRecord,
} from './qa-types.ts';
import type { QaRoutingAttemptTelemetry } from './qa-routing.ts';

export interface QaConsolidatedReport {
  schema_version: 1;
  run_id: string;
  status: 'completed' | 'partial' | 'failed' | 'reconciliation_required' | 'blocked';
  started_at: string;
  finished_at: string;
  provider: QaProviderName;
  mode: QaMode;
  authorization: QaAuthorization;
  workspace_dir: string;
  branch_name: string | null;
  base_revision: string;
  source: {
    source_run_id: string;
    source_folder_id: string;
    source_folder_name: string;
    completion_signal: string;
    total_cases_observed: number;
    failed_count: number;
    blocked_count: number;
    passed_or_other_count: number;
    parse_issues: QaIngestionSummary['parseIssues'];
  };
  skipped_cases: QaSkippedCase[];
  dispatched_case_ids: string[];
  unprocessed_case_ids: string[];
  classification_counts: Record<QaClassification, number>;
  cases: QaResultCase[];
  root_causes: QaRootCause[];
  changed_files: string[];
  verification: QaVerificationRecord[];
  deferred_items: QaDeferredItem[];
  provider_errors: QaContractError[];
  reconciliation_reason?: string;
  pending_user_decisions: string[];
  routing_telemetry?: QaRoutingAttemptTelemetry[];
}

export function buildConsolidatedReport(input: {
  runId: string;
  status: QaConsolidatedReport['status'];
  startedAt: string;
  finishedAt: string;
  provider: QaProviderName;
  mode: QaMode;
  authorization: QaAuthorization;
  workspaceDir: string;
  branchName: string | null;
  baseRevision: string;
  ingestion: QaIngestionSummary;
  skippedCases: QaSkippedCase[];
  dispatchedCaseIds: string[];
  unprocessedCaseIds: string[];
  batchResults: QaRemediationResultV1[];
  deferredItems: QaDeferredItem[];
  providerErrors: QaContractError[];
  reconciliationReason?: string;
  routingTelemetry?: QaRoutingAttemptTelemetry[];
}): QaConsolidatedReport {
  const cases: QaResultCase[] = [];
  const rootCauses: QaRootCause[] = [];
  const changedFiles = new Set<string>();
  const verification: QaVerificationRecord[] = [];
  const errors: QaContractError[] = [...input.providerErrors];

  for (const res of input.batchResults) {
    cases.push(...res.cases);
    rootCauses.push(...res.root_causes);
    for (const file of res.changed_files) changedFiles.add(file);
    verification.push(...res.verification);
    errors.push(...res.errors);
  }

  const classificationCounts: Record<QaClassification, number> = {
    confirmed_application_bug: 0,
    false_positive: 0,
    already_resolved: 0,
    test_environment_blocker: 0,
    uncertain_deferred: 0,
  };
  for (const item of cases) {
    classificationCounts[item.classification]++;
  }

  const pendingUserDecisions: string[] = [];
  if (input.reconciliationReason) {
    pendingUserDecisions.push(`Workspace reconciliation required before next run: ${input.reconciliationReason}`);
  }
  if (input.mode === 'investigate_only' && classificationCounts.confirmed_application_bug > 0) {
    pendingUserDecisions.push(
      `${classificationCounts.confirmed_application_bug} confirmed bug(s) found in investigate_only mode; approve scopes/tests to remediate.`,
    );
  }
  if (input.deferredItems.length > 0) {
    pendingUserDecisions.push(`${input.deferredItems.length} item(s) added to the deferred queue for review.`);
  }
  if (input.unprocessedCaseIds.length > 0) {
    pendingUserDecisions.push(`${input.unprocessedCaseIds.length} case(s) remain unprocessed and actionable.`);
  }

  return {
    schema_version: 1,
    run_id: input.runId,
    status: input.status,
    started_at: input.startedAt,
    finished_at: input.finishedAt,
    provider: input.provider,
    mode: input.mode,
    authorization: input.authorization,
    workspace_dir: input.workspaceDir,
    branch_name: input.branchName,
    base_revision: input.baseRevision,
    source: {
      source_run_id: input.ingestion.sourceRunId,
      source_folder_id: input.ingestion.sourceFolderId,
      source_folder_name: input.ingestion.sourceFolderName,
      completion_signal: input.ingestion.completionSignal,
      total_cases_observed: input.ingestion.totalCasesObserved,
      failed_count: input.ingestion.failedCount,
      blocked_count: input.ingestion.blockedCount,
      passed_or_other_count: input.ingestion.passedOrOtherCount,
      parse_issues: input.ingestion.parseIssues,
    },
    skipped_cases: input.skippedCases,
    dispatched_case_ids: input.dispatchedCaseIds,
    unprocessed_case_ids: input.unprocessedCaseIds,
    classification_counts: classificationCounts,
    cases,
    root_causes: rootCauses,
    changed_files: [...changedFiles],
    verification,
    deferred_items: input.deferredItems,
    provider_errors: errors,
    ...(input.reconciliationReason ? { reconciliation_reason: input.reconciliationReason } : {}),
    pending_user_decisions: pendingUserDecisions,
    ...(input.routingTelemetry && input.routingTelemetry.length > 0 ? { routing_telemetry: input.routingTelemetry } : {}),
  };
}

export function renderConsolidatedMarkdown(report: QaConsolidatedReport): string {
  const lines: string[] = [
    `# AG QA Investigation & Remediation Report — ${report.run_id}`,
    '',
    `- **Status:** \`${report.status}\``,
    `- **Provider:** \`${report.provider}\` | **Mode:** \`${report.mode}\``,
    `- **Workspace:** \`${report.workspace_dir}\` | **Branch:** \`${report.branch_name ?? 'none'}\` | **Base Revision:** \`${report.base_revision}\``,
    `- **Started:** ${report.started_at} | **Finished:** ${report.finished_at}`,
    `- **Active Authorization:** scopes=\`${JSON.stringify(report.authorization.allowed_change_scopes)}\`, commands=\`${JSON.stringify(report.authorization.allowed_test_commands)}\`, envs=\`${JSON.stringify(report.authorization.allowed_test_environments)}\``,
    '',
    '## Source Run & Ingestion',
    `- **Source Run ID:** \`${report.source.source_run_id}\``,
    `- **Drive Folder:** ${report.source.source_folder_name} (\`${report.source.source_folder_id}\`)`,
    `- **Completion Signal:** \`${report.source.completion_signal}\``,
    `- **Counts:** total=${report.source.total_cases_observed}, reported_failed=${report.source.failed_count}, reported_blocked=${report.source.blocked_count}, passed_or_other=${report.source.passed_or_other_count}`,
    `- **Dispatched:** ${report.dispatched_case_ids.length} | **Skipped (Deduplicated):** ${report.skipped_cases.length} | **Unprocessed:** ${report.unprocessed_case_ids.length}`,
    '',
  ];

  if (report.source.parse_issues.length > 0) {
    lines.push('### Parsing Issues');
    for (const issue of report.source.parse_issues) {
      lines.push(`- \`${issue.code}\`${issue.sourceFile ? ` (${issue.sourceFile})` : ''}: ${issue.message}`);
    }
    lines.push('');
  }

  lines.push('## Classification Summary');
  for (const [key, count] of Object.entries(report.classification_counts)) {
    lines.push(`- \`${key}\`: ${count}`);
  }
  const verifiedFixes = report.cases.filter(c => c.remediation_status === 'implemented' && c.verification_status === 'passed').length;
  const unverifiedFixes = report.cases.filter(c => c.remediation_status === 'implemented' && c.verification_status !== 'passed').length;
  lines.push(`- **Implemented Fixes (Verified):** ${verifiedFixes}`);
  lines.push(`- **Implemented Fixes (Unverified):** ${unverifiedFixes}`);
  lines.push('');

  if (report.skipped_cases.length > 0) {
    lines.push('## Skipped / Deduplicated Cases');
    for (const item of report.skipped_cases) {
      lines.push(`- \`${item.case_id}\` (muse=\`${item.muse_test_id ?? 'null'}\`, reported=\`${item.reported_status}\`): ${item.reason} (prior run \`${item.priorRunId}\`)`);
    }
    lines.push('');
  }

  if (report.root_causes.length > 0) {
    lines.push('## Root Causes');
    for (const rc of report.root_causes) {
      lines.push(`- **${rc.root_cause_id}** (cases: ${rc.case_ids.join(', ')}): ${rc.description}`);
      if (rc.solution_summary) lines.push(`  - Solution: ${rc.solution_summary}`);
      if (rc.changed_files.length > 0) lines.push(`  - Changed files: ${rc.changed_files.join(', ')}`);
    }
    lines.push('');
  }

  if (report.cases.length > 0) {
    lines.push('## Case Outcomes');
    for (const item of report.cases) {
      lines.push(
        `- \`${item.case_id}\` (muse=\`${item.muse_test_id ?? 'null'}\`, reported=\`${item.reported_status}\`) → **${item.classification}** | remediation=\`${item.remediation_status}\` | verification=\`${item.verification_status}\``,
      );
      lines.push(`  - Summary: ${item.reasoning_summary}`);
      if (item.deferred_reason) lines.push(`  - Deferred/Blocked Reason: ${item.deferred_reason}`);
      if (item.next_action) lines.push(`  - Next Action: ${item.next_action}`);
    }
    lines.push('');
  }

  if (report.changed_files.length > 0) {
    lines.push('## Changed Files');
    for (const file of report.changed_files) lines.push(`- \`${file}\``);
    lines.push('');
  }

  if (report.verification.length > 0) {
    lines.push('## Verification Evidence');
    for (const v of report.verification) {
      lines.push(
        `- [${v.check_type ?? 'unspecified'}] \`${v.command_or_check}\` (env=\`${v.environment}\`, status=\`${v.status}\`, cases=${v.case_ids.join(', ')})`,
      );
      if (v.not_run_reason) lines.push(`  - Not-run/Blocked Reason: ${v.not_run_reason}`);
    }
    lines.push('');
  }

  if (report.deferred_items.length > 0) {
    lines.push('## Deferred Queue Additions');
    for (const d of report.deferred_items) {
      lines.push(`- \`${d.case_id}\` (${d.classification} / ${d.remediation_status}): ${d.reason}`);
    }
    lines.push('');
  }

  if (report.provider_errors.length > 0) {
    lines.push('## Provider & Contract Errors');
    for (const err of report.provider_errors) {
      lines.push(`- \`${err.code}\`${err.case_id ? ` (case \`${err.case_id}\`)` : ''}: ${err.message}`);
    }
    lines.push('');
  }

  if (report.pending_user_decisions.length > 0) {
    lines.push('## Pending User Decisions');
    for (const decision of report.pending_user_decisions) {
      lines.push(`- ${decision}`);
    }
    lines.push('');
  }

  if (report.routing_telemetry && report.routing_telemetry.length > 0) {
    lines.push('## Routing & Telemetry Summary');
    for (const t of report.routing_telemetry) {
      const tok = t.input_tokens === 'unavailable'
        ? 'tokens=unavailable'
        : `in=${t.input_tokens}, out=${t.output_tokens}, cached=${t.cached_tokens}, reasoning=${t.reasoning_tokens}`;
      lines.push(
        `- \`${t.bug_id}\` (${t.category}) -> \`${t.model}\` (${t.effort}) | status=\`${t.final_status}\` | test=\`${t.test_outcome}\` | escalations=${t.escalation_count} | ${t.elapsed_ms}ms | ${tok}`,
      );
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}
