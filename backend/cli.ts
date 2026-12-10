import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorCode, loadConfig, projectRoot, requireValue, storagePaths } from './config.ts';
import { movementPreflight, preflight, supportedCommands, supportedMovementCommands } from './preflight.ts';
import { ownerOperationsPort, resolveDatabaseUrl } from './autonomous-owner.ts';
import { executeAutonomously } from './autonomous.ts';
import { BATCHES, batchPipelineStatus, executeBatchPipeline } from './batch-pipeline.ts';
import { activeWeekRun } from './week-rerun.ts';
import { isoWeek, localTimestamp } from './week.ts';
import type { FromStep } from './autonomous.ts';
import { watchScheduledOperations } from './autonomous-scheduler.ts';
import {
  firstIncompleteCheckpoint,
  formatCheckpointProgressLine,
  loadCheckpointDocument,
  scopeDirectory,
} from './checkpoint.ts';
import type { CheckpointEntry } from './checkpoint.ts';
import { startDashboardServer } from './dashboard-server.ts';
import { launchConfigFingerprint } from './control-center-launch.ts';
import {
  executeMovementAgent,
  getMovementHistory,
  getMovementStatus,
  getMovementSummary,
} from './movement-agent.ts';
import type { MovementTarget, WorkflowSelection } from './movement-types.ts';
import { executePulseImport, getPulseStatus, watchPulseImports } from './pulse-agent.ts';
import { checkPulseDriveAccess } from './pulse-drive.ts';
import { marketingStatus, previewMarketing, runMarketing, stopMarketing, watchMarketing } from './marketing-agent.ts';
import { reconcileTrackedRuns, reportDirectory, reportStage, trackRun } from './run-report.ts';
import type { RunScope } from './run-report.ts';
import type { AgentConfig } from './config.ts';
import {
  approveQaModelRequest,
  executeQaAgent,
  getQaDeferredQueue,
  getQaHistory,
  getQaPendingApprovals,
  getQaStatus,
  rejectQaModelRequest,
} from './qa-agent.ts';
import type { QaMode, QaProviderName, QaReasoningEffort } from './qa-types.ts';
import { fanCardOperations, runFanCard } from './fan-card-asset-agent.ts';
import {
  executeSkippedNewAutoReview,
  getSkippedNewAutoReviewStatus,
  MAX_AUTO_REVIEW_LIMIT,
} from './skipped-new-auto-review-agent.ts';

const PULSE_COMMANDS = ['pulse_import_agent:run', 'pulse_import_agent:watch', 'pulse_import_agent:status'] as const;
const QUIZ_COMMANDS = ['quiz_management_agent:audit', 'quiz_management_agent:prepare', 'quiz_management_agent:import', 'quiz_management_agent:status'] as const;
const FAN_CARD_COMMANDS = fanCardOperations.map(operation => `fan_card_asset_agent:${operation}`);
const QA_COMMANDS = [
  'qa_agent:run',
  'qa_agent:status',
  'qa_agent:history',
  'qa_agent:deferred',
  'qa_agent:pending-approvals',
  'qa_agent:approve',
  'qa_agent:reject',
] as const;

const COMMANDS = [
  'marketing_agent:run', 'marketing_agent:preview', 'marketing_agent:start', 'marketing_agent:stop', 'marketing_agent:status',
  'config:init',
  'config:check',
  'preflight',
  'weekly_sync_agent:normal',
  'weekly_sync_agent:test',
  'weekly_sync_agent:status',
  'weekly_sync_agent:watch',
  'dashboard',
  'moving_master_skipped_new_agent:run',
  'moving_master_skipped_new_agent:status',
  'moving_master_skipped_new_agent:history',
  'moving_master_skipped_new_agent:summary',
  'moving_master_skipped_new_agent:preflight',
  'pulse_import_agent:drive-check',
  'skipped_new_auto_review_agent:run',
  'skipped_new_auto_review_agent:status',
  ...PULSE_COMMANDS,
  ...QA_COMMANDS,
  ...QUIZ_COMMANDS,
  ...FAN_CARD_COMMANDS,
] as const;

const RUN_COMMANDS = ['weekly_sync_agent:normal', 'weekly_sync_agent:test'] as const;
const TARGET_COMMANDS = [...RUN_COMMANDS, 'weekly_sync_agent:status', 'weekly_sync_agent:watch'] as const;
const MARKETING_TARGET_COMMANDS = ['marketing_agent:run', 'marketing_agent:start', 'marketing_agent:preview'] as const;
const MOVEMENT_COMMANDS = [
  'moving_master_skipped_new_agent:run',
  'moving_master_skipped_new_agent:status',
  'moving_master_skipped_new_agent:history',
  'moving_master_skipped_new_agent:summary',
  'moving_master_skipped_new_agent:preflight',
] as const;

export async function main(args: string[]) {
  const [command, ...options] = args;
  const fanCard = fanCardOperations.find(operation => command === `fan_card_asset_agent:${operation}`);
  const quizCommand = QUIZ_COMMANDS.find(value => value === command);
  const pulseCommand = PULSE_COMMANDS.includes(command as typeof PULSE_COMMANDS[number]);
  const pulseRun = command === 'pulse_import_agent:run';
  let configFile = path.join(projectRoot, 'agent.config.json');
  let master: string[] = [], skipped: string[] = [];
  let channel: string | undefined;
  let batch: string | undefined;
  let operationsTarget: 'local-test' | 'local' | 'production' | undefined;
  let resume = false;
  let restart = false;
  let overwriteWeek = false;
  let selectedRun: string | undefined;
  let skipSync = false;
  let from: FromStep | undefined;
  let dashboardPort: number | undefined;
  let movementWorkflow: WorkflowSelection = 'all';
  let retryFailed = false;
  let executionId: string | undefined;
  let dryRun = false;
  let historyLimit = 20;
  let qaUseCodex = false;
  let qaUseAg = false;
  let qaMode: QaMode | undefined;
  let qaResumeRunId: string | undefined;
  let qaReinvestigate = false;
  let qaRoutingMode: 'dynamic' | 'single_model' | undefined;
  let qaOverrideRoute: { model: string; effort: QaReasoningEffort } | undefined;
  let qaBugId: string | undefined;
  let qaApprovedBy: string | undefined;
  let qaRejectReason: string | undefined;
  let autoReviewLimit: number | undefined;
  let autoReviewClaimOnly = false;
  let autoReviewSkipAvailability = false;
  const quizSources: string[] = [];
  let quizDecisions: string | undefined;
  let quizArtistMap: string | undefined;
  let fanCardFolder: string | undefined;
  let fanCardAsset: string | undefined;
  let fanCardConfirmed = false;
  const seen = new Set<string>();

  for (let i = 0; i < options.length; i++) {
    const option = options[i]!;
    if (option !== '--master' && option !== '--skipped' && !(quizCommand && option === '--source')) {
      requireValue(!seen.has(option), 'DUPLICATE_OPTION');
      seen.add(option);
    }
    if (option === '--config') {
      requireValue(typeof options[i + 1] === 'string' && !options[i + 1]!.startsWith('--'), 'CONFIG_PATH_REQUIRED');
      configFile = path.resolve(options[++i]!);
    } else if (fanCard && option === '--dry-run' && fanCard === 'upload') {
      dryRun = true;
    } else if (fanCard && option === '--confirm-production' && ['upload', 'finalize', 'repair-upload'].includes(fanCard)) {
      fanCardConfirmed = true;
    } else if (fanCard && (option === '--target' || (option === '--folder' && ['upload', 'preflight'].includes(fanCard))
      || (option === '--batch-id' && fanCard !== 'history') || (option === '--asset-id' && fanCard === 'repair-upload'))) {
      const value = options[++i];
      requireValue(value && !value.startsWith('--'), 'OPTION_VALUE_REQUIRED');
      if (option === '--target') {
        requireValue(value === 'production' || value === 'local' || value === 'local-test', 'INVALID_OPERATIONS_TARGET');
        operationsTarget = value;
      } else if (option === '--folder') fanCardFolder = value;
      else if (option === '--batch-id') executionId = value;
      else fanCardAsset = value;
    } else if (quizCommand && (option === '--target' || (quizCommand !== 'quiz_management_agent:status'
      && ['--source', '--decisions', '--artist-map'].includes(option)))) {
      const value = options[++i];
      requireValue(value && !value.startsWith('--'), 'OPTION_VALUE_REQUIRED');
      if (option === '--target') {
        requireValue(value === 'production' || value === 'local' || value === 'local-test', 'INVALID_OPERATIONS_TARGET');
        operationsTarget = value;
      } else if (option === '--source') quizSources.push(path.resolve(value));
      else if (option === '--decisions') quizDecisions = path.resolve(value);
      else quizArtistMap = path.resolve(value);
    } else if (option === '--resume' && (RUN_COMMANDS.includes(command as any) || command === 'moving_master_skipped_new_agent:run')) {
      resume = true;
    } else if (option === '--restart' && RUN_COMMANDS.includes(command as any)) {
      restart = true;
    } else if (option === '--overwrite-week' && command === 'weekly_sync_agent:normal') {
      overwriteWeek = true;
    } else if (option === '--run' && ['weekly_sync_agent:normal', 'weekly_sync_agent:status'].includes(command ?? '')) {
      const value = options[++i];
      requireValue(value === 'original' || typeof value === 'string'
        && new RegExp(`^${isoWeek()}__rerun_\\d{8}T\\d{9}(?:Z|[+-]\\d{4})_[a-f0-9]{8}$`).test(value), 'INVALID_RUN_LABEL');
      selectedRun = value;
    } else if (option === '--skip-sync' && command === 'weekly_sync_agent:normal') {
      skipSync = true;
    } else if (option === '--batch' && ['weekly_sync_agent:normal', 'weekly_sync_agent:status'].includes(command ?? '')) {
      const value = options[++i];
      requireValue(value && /^(?:0?[1-9]|[1-9]\d)$/.test(value)
        && BATCHES.includes(String(Number(value)).padStart(2, '0')), 'INVALID_BATCH');
      batch = String(Number(value)).padStart(2, '0');
    } else if (option === '--from' && RUN_COMMANDS.includes(command as any)) {
      const value = options[++i];
      requireValue(value === 'prepare' || value === 'execute' || value === 'readback', 'INVALID_FROM_STEP');
      from = value;
    } else if (option === '--target' && MARKETING_TARGET_COMMANDS.includes(command as any)) {
      const value = options[++i];
      requireValue(value && !value.startsWith('--'), 'OPTION_VALUE_REQUIRED');
      requireValue(['local-test', 'local', 'production'].includes(value), 'INVALID_OPERATIONS_TARGET');
      operationsTarget = value as typeof operationsTarget;
    } else if (['--master', '--skipped', '--target', '--channel'].includes(option) && TARGET_COMMANDS.includes(command as any)) {
      const value = options[++i];
      requireValue(value && !value.startsWith('--'), 'OPTION_VALUE_REQUIRED');
      if (option === '--master') {
        requireValue(command === 'weekly_sync_agent:test' || command === 'weekly_sync_agent:status', 'UNSUPPORTED_OPTION');
        master.push(path.resolve(value));
      } else if (option === '--skipped') {
        requireValue(command === 'weekly_sync_agent:test' || command === 'weekly_sync_agent:status', 'UNSUPPORTED_OPTION');
        skipped.push(path.resolve(value));
      } else if (option === '--channel') {
        requireValue((command === 'weekly_sync_agent:normal' || command === 'weekly_sync_agent:status')
          && /^[A-Za-z0-9._@-]{1,128}$/.test(value), 'INVALID_CHANNEL');
        channel = value;
      } else {
        requireValue(['local-test', 'local', 'production'].includes(value), 'INVALID_OPERATIONS_TARGET');
        operationsTarget = value as typeof operationsTarget;
      }
    } else if (option === '--port' && command === 'dashboard') {
      const value = options[++i];
      const parsed = Number(value);
      requireValue(value && Number.isInteger(parsed) && parsed >= 1024 && parsed <= 65535, 'INVALID_SERVER_PORT');
      dashboardPort = parsed;
    } else if (option === '--workflow' && command === 'moving_master_skipped_new_agent:run') {
      const value = options[++i];
      requireValue(value === 'all' || value === 'move-to-master' || value === 'move-to-skipped-new', 'INVALID_WORKFLOW');
      movementWorkflow = value;
    } else if (option === '--target' && (command === 'moving_master_skipped_new_agent:run' || pulseCommand || command === 'skipped_new_auto_review_agent:run')) {
      const value = options[++i];
      requireValue(value && ['local-test', 'local', 'production'].includes(value), 'INVALID_OPERATIONS_TARGET');
      operationsTarget = value as MovementTarget;
    } else if (option === '--retry-failed' && (command === 'moving_master_skipped_new_agent:run' || pulseRun)) {
      retryFailed = true;
    } else if (option === '--dry-run' && (command === 'moving_master_skipped_new_agent:run' || pulseRun || command === 'qa_agent:run' || command === 'skipped_new_auto_review_agent:run')) {
      dryRun = true;
    } else if (option === '--claim-only' && command === 'skipped_new_auto_review_agent:run') {
      autoReviewClaimOnly = true;
    } else if (option === '--skip-availability-check' && command === 'skipped_new_auto_review_agent:run') {
      autoReviewSkipAvailability = true;
    } else if (option === '--use-codex' && command === 'qa_agent:run') {
      qaUseCodex = true;
    } else if (option === '--use-ag' && command === 'qa_agent:run') {
      qaUseAg = true;
    } else if (option === '--mode' && command === 'qa_agent:run') {
      const value = options[++i];
      requireValue(value === 'investigate_only' || value === 'remediate_confirmed', 'INVALID_QA_MODE');
      qaMode = value;
    } else if (option === '--resume-run' && command === 'qa_agent:run') {
      const value = options[++i];
      requireValue(typeof value === 'string' && !value.startsWith('--') && value.length > 0, 'OPTION_VALUE_REQUIRED');
      qaResumeRunId = value;
    } else if (option === '--reinvestigate' && command === 'qa_agent:run') {
      qaReinvestigate = true;
    } else if (option === '--routing-mode' && command === 'qa_agent:run') {
      const value = options[++i];
      requireValue(value === 'dynamic' || value === 'single_model', 'INVALID_QA_ROUTING_MODE');
      qaRoutingMode = value;
    } else if (option === '--override-route' && command === 'qa_agent:run') {
      const value = options[++i];
      const parts = typeof value === 'string' ? value.split(':') : [];
      requireValue(parts.length === 2 && parts[0]!.trim().length > 0 && parts[1]!.trim().length > 0, 'INVALID_QA_OVERRIDE_ROUTE');
      qaOverrideRoute = { model: parts[0]!.trim(), effort: parts[1]!.trim() as QaReasoningEffort };
    } else if (option === '--bug' && (command === 'qa_agent:approve' || command === 'qa_agent:reject')) {
      const value = options[++i];
      requireValue(typeof value === 'string' && !value.startsWith('--') && value.length > 0, 'OPTION_VALUE_REQUIRED');
      qaBugId = value;
    } else if (option === '--approved-by' && (command === 'qa_agent:approve' || command === 'qa_agent:reject')) {
      const value = options[++i];
      requireValue(typeof value === 'string' && !value.startsWith('--') && value.length > 0, 'OPTION_VALUE_REQUIRED');
      qaApprovedBy = value;
    } else if (option === '--reason' && command === 'qa_agent:reject') {
      const value = options[++i];
      requireValue(typeof value === 'string' && !value.startsWith('--') && value.length > 0, 'OPTION_VALUE_REQUIRED');
      qaRejectReason = value;
    } else if (option === '--execution-id' && [
      'moving_master_skipped_new_agent:run',
      'moving_master_skipped_new_agent:status',
      'moving_master_skipped_new_agent:summary',
    ].includes(command ?? '')) {
      const value = options[++i];
      requireValue(typeof value === 'string' && !value.startsWith('--') && value.length > 0, 'OPTION_VALUE_REQUIRED');
      executionId = value;
    } else if (option === '--limit' && (command === 'moving_master_skipped_new_agent:history' || command === 'qa_agent:history' || command === 'skipped_new_auto_review_agent:run')) {
      const value = options[++i];
      const parsed = Number(value);
      if (command === 'skipped_new_auto_review_agent:run') {
        requireValue(value && Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_AUTO_REVIEW_LIMIT, 'INVALID_AUTO_REVIEW_LIMIT');
        autoReviewLimit = parsed;
      } else {
        requireValue(value && Number.isInteger(parsed) && parsed >= 1 && parsed <= 200, 'INVALID_HISTORY_LIMIT');
        historyLimit = parsed;
      }
    } else {
      requireValue(false, 'UNSUPPORTED_OPTION');
    }
  }

  requireValue(COMMANDS.includes(command as typeof COMMANDS[number]), 'UNSUPPORTED_COMMAND');
  requireValue(!(restart && (resume || from)), 'CONFLICTING_RECOVERY_OPTIONS');
  requireValue(!(resume && from), 'CONFLICTING_RECOVERY_OPTIONS');
  requireValue(!overwriteWeek || (!resume && !restart && !from && !batch && !channel && !skipSync && !selectedRun), 'CONFLICTING_OVERWRITE_OPTIONS');
  requireValue(!selectedRun || (!channel && master.length === 0 && skipped.length === 0), 'RUN_ONLY_IN_NORMAL_MODE');

  if (command === 'config:init') {
    requireValue(path.dirname(configFile) === path.resolve(projectRoot), 'CONFIG_MUST_BE_IN_PROJECT_ROOT');
    const example = JSON.parse(fs.readFileSync(path.join(projectRoot, 'agent.config.example.json'), 'utf8'));
    example.importer.executable = process.execPath;
    fs.writeFileSync(configFile, `${JSON.stringify(example, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    return { status: 'configuration-created', next: 'Review paths, then run npm run preflight.' };
  }

  const config = loadConfig(configFile);
  if (process.connected && process.env.FANRYVAL_DASHBOARD_CONFIG) {
    requireValue(launchConfigFingerprint(config) === process.env.FANRYVAL_DASHBOARD_CONFIG, 'DASHBOARD_CONFIGURATION_CHANGED');
  }
  if (fanCard) {
    const target = operationsTarget ?? 'local-test';
    const preview = dryRun || ['preflight', 'status'].includes(fanCard);
    const execute = () => runFanCard(config, { operation: fanCard, target, folder: fanCardFolder, batchId: executionId,
      assetId: fanCardAsset, dryRun, confirmProduction: fanCardConfirmed });
    const result = (fanCard === 'history' || (fanCard === 'status' && !process.connected)) ? await execute()
      : await trackRun(config, { agent: 'fanCard', target, mode: preview ? 'dry-run' : 'live', trigger: 'cli' }, execute);
    if ('status' in result && (result.status === 'failed' || result.status === 'partial')) process.exitCode = 1;
    return result;
  }
  if (quizCommand) {
    const { runQuizManagement } = await import('./quiz-management-agent.ts');
    const operation = quizCommand.slice('quiz_management_agent:'.length) as 'audit' | 'prepare' | 'import' | 'status';
    requireValue(operation !== 'import' || operationsTarget === 'production', 'QUIZ_EXPLICIT_PRODUCTION_REQUIRED');
    const target = operationsTarget ?? 'production';
    const execute = () => runQuizManagement(config, { operation, target,
      roots: quizSources, decisionsFile: quizDecisions, artistMapFile: quizArtistMap });
    const result = operation === 'status' ? await execute() : await trackRun(config,
      { agent: 'quiz', target, mode: operation === 'import' ? 'live' : 'dry-run', trigger: 'cli' }, execute);
    if (result.state === 'failed' || result.state === 'partially_completed') process.exitCode = 1;
    return result;
  }
  if (command === 'marketing_agent:status') return marketingStatus(config);
  if (command === 'marketing_agent:stop') {
    const result = stopMarketing(config);
    if (process.connected) process.send?.({ event: 'stopped' }, () => {});
    return result;
  }
  if (command === 'marketing_agent:preview') {
    const target = operationsTarget ?? 'local';
    return trackRun(config, { agent: 'marketing', target, mode: 'dry-run', trigger: 'cli' }, async () => previewMarketing(config, undefined, target));
  }
  if (command === 'marketing_agent:run' || command === 'marketing_agent:start') {
    const target = operationsTarget ?? 'local';
    requireValue(target !== 'production' || resolveDatabaseUrl(config, target), 'PRODUCTION_TARGET_NOT_CONFIGURED');
    const controller = new AbortController();
    const shutdown = () => controller.abort();
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown);
    try {
      const scope = { agent: 'marketing', target, mode: 'live' } as const;
      const run = (trigger: 'cli' | 'watcher') => trackRun(config, { ...scope, trigger }, () => runMarketing({ config, target, signal: controller.signal }));
      if (command === 'marketing_agent:start') {
        const watch = () => watchMarketing({ config, signal: controller.signal }, () => run('watcher'));
        const result = await trackRun(config, { ...scope, trigger: 'cli' }, watch, 'watcher');
        if (result.status.state === 'held') process.exitCode = 1;
        return result;
      }
      const result = await run('cli');
      if (result.state === 'held' || result.state === 'failed') process.exitCode = 1;
      return result;
    } finally { for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, shutdown); }
  }
  if (command === 'config:check') {
    return {
      status: 'valid',
      storage: storagePaths(config),
      commands: { ...supportedCommands(config), ...supportedMovementCommands(config) },
    };
  }
  if (command === 'preflight') {
    const result = preflight(config);
    if (!result.configurationReady) process.exitCode = 1;
    return result;
  }

  if (command === 'pulse_import_agent:drive-check') {
    const result = await checkPulseDriveAccess(config.pulseImport?.folderId);
    if (result.status !== 'verified') process.exitCode = 1;
    return result;
  }

  if (command === 'skipped_new_auto_review_agent:status') {
    return getSkippedNewAutoReviewStatus(config);
  }

  if (command === 'skipped_new_auto_review_agent:run') {
    const target = operationsTarget ?? 'local';
    requireValue(target !== 'production' || resolveDatabaseUrl(config, target), 'PRODUCTION_TARGET_NOT_CONFIGURED');
    const controller = new AbortController();
    const shutdown = () => controller.abort();
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown);
    try {
      const report = await trackRun(
        config,
        { agent: 'skippedNewAutoReview', target, mode: dryRun ? 'dry-run' : 'live', trigger: 'cli' },
        () => executeSkippedNewAutoReview({
          config,
          target,
          dryRun,
          claimOnly: autoReviewClaimOnly,
          limit: autoReviewLimit,
          skipAvailabilityCheck: autoReviewSkipAvailability,
          signal: controller.signal,
        }),
      );
      if (report.status === 'partial') process.exitCode = 2;
      else if (report.status === 'failed') process.exitCode = 1;
      return report;
    } finally {
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, shutdown);
    }
  }

  if (QA_COMMANDS.includes(command as typeof QA_COMMANDS[number])) {
    if (command === 'qa_agent:status') return getQaStatus(config);
    if (command === 'qa_agent:history') return getQaHistory(config, historyLimit);
    if (command === 'qa_agent:deferred') return getQaDeferredQueue(config);
    if (command === 'qa_agent:pending-approvals') return getQaPendingApprovals(config);
    if (command === 'qa_agent:approve') {
      requireValue(qaBugId && qaApprovedBy, 'QA_APPROVAL_ARGS_REQUIRED');
      return approveQaModelRequest(config, { bugId: qaBugId, approvedBy: qaApprovedBy });
    }
    if (command === 'qa_agent:reject') {
      requireValue(qaBugId && qaApprovedBy, 'QA_APPROVAL_ARGS_REQUIRED');
      return rejectQaModelRequest(config, { bugId: qaBugId, rejectedBy: qaApprovedBy, reason: qaRejectReason });
    }
    requireValue(!(qaUseCodex && qaUseAg), 'QA_PROVIDER_FLAG_CONFLICT');
    const qaProvider: QaProviderName | undefined = qaUseCodex ? 'codex' : qaUseAg ? 'antigravity' : undefined;
    if (!qaResumeRunId) {
      requireValue(qaProvider !== undefined, 'QA_PROVIDER_FLAG_REQUIRED');
    }
    const controller = new AbortController();
    const shutdown = () => controller.abort();
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown);
    try {
      const report = await executeQaAgent({
        config,
        provider: qaProvider,
        mode: qaMode,
        routingMode: qaRoutingMode,
        overrideRoute: qaOverrideRoute,
        resumeRunId: qaResumeRunId,
        reinvestigate: qaReinvestigate,
        dryRun,
        signal: controller.signal,
      });
      if (report.status === 'partial') process.exitCode = 2;
      else if (report.status !== 'completed') process.exitCode = 1;
      return report;
    } finally {
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, shutdown);
    }
  }

  if (pulseCommand) {
    const target = operationsTarget ?? 'local-test';
    if (command === 'pulse_import_agent:status') return getPulseStatus(config, target);
    const pulseOptions = { config, target, dryRun, retryFailed };
    const scope = { agent: 'pulse', target, mode: dryRun ? 'dry-run' : 'live' } as const;
    const prerequisites = () => {
      requireValue(config.pulseImport?.folderId, 'PULSE_DRIVE_FOLDER_NOT_CONFIGURED');
      requireValue(target !== 'production' || resolveDatabaseUrl(config, target), 'PRODUCTION_TARGET_NOT_CONFIGURED');
    };
    if (command === 'pulse_import_agent:watch') {
      return startTrackedWatcher(config, { ...scope, trigger: 'cli' }, () => {
        prerequisites();
        return watchPulseImports(pulseOptions, error => {
          process.stderr.write(`${JSON.stringify({ event: 'pulse-watch-error', code: errorCode(error) })}\n`);
        }, () => trackRun(config, { ...scope, trigger: 'watcher' }, () => executePulseImport(pulseOptions)));
      }, { status: 'watching', target, intervalSeconds: config.pulseImport?.scheduling?.intervalSeconds });
    }
    const report = await trackRun(config, { ...scope, trigger: 'cli' }, async () => {
      prerequisites();
      return executePulseImport(pulseOptions);
    });
    if (report.status === 'attention-required') process.exitCode = report.counts.successful ? 2 : 1;
    return report;
  }

  if (MOVEMENT_COMMANDS.includes(command as typeof MOVEMENT_COMMANDS[number])) {
    if (command === 'moving_master_skipped_new_agent:preflight') {
      const result = movementPreflight(config);
      if (!result.configurationReady) process.exitCode = 1;
      return result;
    }
    if (command === 'moving_master_skipped_new_agent:status') {
      return getMovementStatus(config, executionId);
    }
    if (command === 'moving_master_skipped_new_agent:history') {
      return getMovementHistory(config, historyLimit);
    }
    if (command === 'moving_master_skipped_new_agent:summary') {
      return getMovementSummary(config, executionId);
    }
    const target: MovementTarget = operationsTarget ?? 'local';
    const report = await trackRun(config, { agent: 'movement', target, mode: dryRun ? 'dry-run' : 'live', trigger: 'cli' }, async () => {
      requireValue(
        target !== 'production' || resolveDatabaseUrl(config, target),
        'PRODUCTION_TARGET_NOT_CONFIGURED',
      );
      requireValue(movementPreflight(config).configurationReady, 'PREFLIGHT_BLOCKED');
      const movementReport = await executeMovementAgent({
        config,
        workflow: movementWorkflow,
        target,
        resume,
        retryFailed,
        executionId,
        dryRun,
      });
      const mode = dryRun ? 'dry-run' : 'live';
      const reportsDir = reportDirectory(config);
      if (movementReport.previousExecutionRecovery?.detected && movementReport.previousExecutionRecovery.previousExecutionId) {
        const prevId = movementReport.previousExecutionRecovery.previousExecutionId;
        const prevLogPath = path.join(storagePaths(config).logDirectory, `moving_master_skipped_new_${prevId}.json`);
        if (fs.existsSync(prevLogPath)) {
          try {
            const prevDomainReport = JSON.parse(fs.readFileSync(prevLogPath, 'utf8'));
            reconcileTrackedRuns(reportsDir, 'movement', target, mode, prevId, prevDomainReport);
          } catch { /* Non-fatal if legacy log cannot be parsed. */ }
        }
      }
      if ((resume || retryFailed || executionId) && movementReport.executionId) {
        reconcileTrackedRuns(reportsDir, 'movement', target, mode, movementReport.executionId, movementReport);
      }
      return movementReport;
    });
    if (report.status === 'PARTIALLY_COMPLETED') process.exitCode = 2;
    else if (report.status === 'FAILED' || report.status === 'INTERRUPTED') process.exitCode = 1;
    return report;
  }

  if (command === 'dashboard') {
    const running = await startDashboardServer(config, { port: dashboardPort, configFile });
    const shutdown = () => { void running.close(); };
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown);
    return { status: 'listening', url: running.url, port: running.port };
  }

  if (command === 'weekly_sync_agent:status') {
    const mode = master.length > 0 || skipped.length > 0 ? 'test' : 'normal';
    const target = operationsTarget ?? (mode === 'test' ? 'local-test' : 'local');
    const selection = mode === 'test' ? {
      ...(master.length === 1 ? { master: master[0] } : master.length > 1 ? { master } : {}),
      ...(skipped.length === 1 ? { skipped: skipped[0] } : skipped.length > 1 ? { skipped } : {}),
    } : undefined;
    requireValue(!batch || (mode === 'normal' && !channel), 'BATCH_ONLY_IN_NORMAL_MODE');
    const runLabel = mode === 'normal' && !channel
      ? selectedRun === 'original' ? undefined : selectedRun ?? activeWeekRun(config, target, isoWeek()) : undefined;
    const paths = scopeDirectory(config, { mode, target, channel, batch, selection, runLabel });
    const doc = loadCheckpointDocument(paths.checkpointPath);
    if (mode === 'normal' && !channel && !batch && !doc) return batchPipelineStatus(config, target, undefined, undefined, selectedRun);
    return {
      status: doc?.status ?? 'not-started',
      week: paths.week,
      runLabel: runLabel ?? null,
      scopeKey: paths.scopeKey,
      checkpointPath: paths.checkpointPath,
      reportPath: paths.reportPath,
      nextCheckpoint: doc ? firstIncompleteCheckpoint(doc) : (mode === 'test' ? 'CP-03' : 'CP-01'),
      checkpoint: doc,
    };
  }

  const mode = command === 'weekly_sync_agent:test' ? 'test' : 'normal';
  requireValue(!batch || (mode === 'normal' && !channel), 'BATCH_ONLY_IN_NORMAL_MODE');
  requireValue(mode === 'test' || (master.length === 0 && skipped.length === 0), 'NORMAL_SELECTION_FORBIDDEN');
  requireValue(mode === 'normal' || master.length > 0 || skipped.length > 0, 'TEST_FILES_REQUIRED');
  const target = operationsTarget ?? (mode === 'test' ? 'local-test' : 'local');
  const scope = { agent: 'weekly', target, mode: mode === 'test' ? 'test' : 'live' } as const;
  const execute = mode === 'normal' && !channel ? executeBatchPipeline : executeAutonomously;
  const run = (trigger: 'cli' | 'watcher') => trackRun(config, { ...scope, trigger }, async () => {
    const databaseUrl = resolveDatabaseUrl(config, target);
    const productionConfigured = target === 'production' && Boolean(databaseUrl);
    requireValue(target !== 'production' || productionConfigured, 'PRODUCTION_TARGET_NOT_CONFIGURED');
    requireValue(preflight(config).configurationReady, 'PREFLIGHT_BLOCKED');
    const port = ownerOperationsPort(config, { target, databaseUrl });
    const active = new Map<string, string>();
    const startedAt = Date.now();
    let phase = 'preparing the first batch';
    const logProgress = (message: string) => process.stderr.write(`[${localTimestamp()}] ${message}\n`);
    logProgress(`[weekly-sync] Starting ${mode} run (target: ${target}${mode === 'normal' && !channel ? `, batches: ${BATCHES.length}` : ''})`);
    const heartbeat = setInterval(() => {
      const elapsedSeconds = Math.floor((Date.now() - startedAt) / 1_000);
      const work = active.size > 0
        ? [...active].map(([name, checkpoint]) => `${name} ${checkpoint}`).join(', ')
        : phase;
      logProgress(`[weekly-sync] Still running after ${elapsedSeconds}s: ${work}`);
    }, 5 * 60_000).unref();
    try {
      const reportCheckpoint = (entry: CheckpointEntry, progressBatch?: string) => {
        const name = progressBatch ? `Batch ${progressBatch}` : 'Run';
        reportStage(`${name} ${entry.id} ${entry.status.replace('_', ' ')}`);
        if (entry.status === 'in_progress') {
          active.set(name, entry.id);
          phase = `${name} ${entry.id} started`;
        } else {
          active.delete(name);
          phase = `${name} ${entry.id} ${entry.status}; waiting for next checkpoint`;
        }
        logProgress(`${progressBatch ? `[Batch ${progressBatch}] ` : ''}${formatCheckpointProgressLine(entry)}`);
      };
      const result = await execute({
        mode,
        target,
        productionConfigured,
        config,
        resume,
        from,
        restart,
        overwriteWeek,
        ...(selectedRun ? { runLabel: selectedRun } : {}),
        skipSync,
        onCheckpointStart: reportCheckpoint,
        onCheckpointProgress: reportCheckpoint,
        onPipelineProgress: message => {
          phase = message;
          logProgress(`[weekly-sync] ${message}`);
        },
        ...(channel ? { channel } : {}),
        ...(batch ? { batch } : {}),
        ...(mode === 'test' ? { selection: {
          ...(master.length === 1 ? { master: master[0] } : master.length > 1 ? { master } : {}),
          ...(skipped.length === 1 ? { skipped: skipped[0] } : skipped.length > 1 ? { skipped } : {}),
        } } : {}),
      }, port);
      logProgress(`[weekly-sync] Finished: ${result.status}`);
      return result;
    } finally {
      clearInterval(heartbeat);
    }
  });

  if (command === 'weekly_sync_agent:watch') {
    return startTrackedWatcher(config, { ...scope, trigger: 'cli' },
      () => watchScheduledOperations(config, () => run('watcher'), error => {
        process.stderr.write(`${JSON.stringify({ event: 'operations-scheduler-failed', code: errorCode(error) })}\n`);
      }), { status: 'watching', mode: 'normal', target });
  }

  const result = await run('cli');
  if (result.status !== 'completed') process.exitCode = 1;
  return result;
}

function startTrackedWatcher<T extends object>(config: AgentConfig, scope: RunScope, start: () => () => void, result: T) {
  return new Promise<T>((ready, reject) => {
    void trackRun(config, scope, async () => {
      const stop = start();
      await new Promise<void>(stopped => {
        const shutdown = () => {
          for (const signal of ['SIGINT', 'SIGTERM'] as const) process.removeListener(signal, shutdown);
          stop();
          stopped();
        };
        for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, shutdown);
        ready(result);
      });
      return { status: 'stopped' };
    }, 'watcher').catch(reject);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(`${JSON.stringify(await main(process.argv.slice(2)), null, 2)}\n`); }
  catch (error) {
    const code = errorCode(error);
    if (process.connected) process.send?.({ event: 'failed', code }, () => {});
    process.stderr.write(`${JSON.stringify({ code })}\n`); process.exitCode = 1;
  }
}
