import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { AgentError, projectRoot, requireValue, resolveMovementConfig, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';
import type { Target } from './checkpoint.ts';
import { resolveDatabaseUrl } from './database-target.ts';
import { movementPreflight, preflight } from './preflight.ts';
import { driveServiceAccountJwt } from './pulse-drive.ts';
import { previewMarketing } from './marketing-agent.ts';
import { readNewRun, summarizeAgent, supportsTarget } from './control-center-data.ts';
import { agents, failReport, newRunId, reportDirectory, runReport, safeCode, safeRuntimePath, targets, writeRunReport } from './run-report.ts';
import type { AgentId, RunMode } from './run-report.ts';

export const launchOptions = {
  weekly: { actions: ['run', 'resume', 'watch'], modes: ['live'], defaultMode: 'live' },
  movement: { actions: ['run', 'resume', 'retry'], modes: ['dry-run', 'live'], defaultMode: 'dry-run' },
  pulse: { actions: ['run', 'retry', 'watch'], modes: ['dry-run', 'live'], defaultMode: 'dry-run' },
  marketing: { actions: ['run', 'watch', 'stop'], modes: ['live'], defaultMode: 'live' },
  qa: { actions: [], modes: ['live'], defaultMode: 'live' },
} as const;

export function launchCommand(input: any) {
  requireValue(input && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).every(key => ['agent', 'target', 'action', 'mode', 'workflow', 'confirmProduction'].includes(key)), 'INVALID_LAUNCH_REQUEST');
  requireValue(typeof input.agent === 'string' && Object.hasOwn(agents, input.agent) && targets.includes(input.target), 'INVALID_LAUNCH_SCOPE');
  const agent = input.agent as AgentId, target = input.target as Target;
  const action = input.action as string, mode = input.mode as RunMode;
  requireValue(agent !== 'qa', 'UNSUPPORTED_LAUNCH_ACTION');
  requireValue(supportsTarget(agent, target), 'UNSUPPORTED_TARGET');
  requireValue((launchOptions[agent].actions as readonly string[]).includes(action), 'UNSUPPORTED_LAUNCH_ACTION');
  requireValue((launchOptions[agent].modes as readonly string[]).includes(mode), 'UNSUPPORTED_LAUNCH_MODE');
  requireValue(input.confirmProduction === undefined || typeof input.confirmProduction === 'boolean', 'INVALID_LAUNCH_REQUEST');
  requireValue(target !== 'production' || mode !== 'live' || input.confirmProduction === true, 'PRODUCTION_CONFIRMATION_REQUIRED');
  requireValue(action === 'run' || mode === 'live', 'LIVE_MODE_REQUIRED_FOR_ACTION');
  requireValue(input.workflow === undefined || (agent === 'movement' && ['all', 'move-to-master', 'move-to-skipped-new'].includes(input.workflow)), 'INVALID_WORKFLOW');
  const args: string[] = [];
  if (agent === 'weekly') {
    args.push(action === 'watch' ? 'weekly_sync_agent:watch' : 'weekly_sync_agent:normal', '--target', target);
  } else if (agent === 'movement') {
    args.push('moving_master_skipped_new_agent:run', '--target', target, '--workflow', input.workflow ?? 'all');
  } else if (agent === 'pulse') {
    args.push(action === 'watch' ? 'pulse_import_agent:watch' : 'pulse_import_agent:run', '--target', target);
  } else {
    args.push(action === 'watch' ? 'marketing_agent:start' : action === 'stop' ? 'marketing_agent:stop' : 'marketing_agent:run');
  }
  if (action === 'resume') args.push('--resume');
  if (action === 'retry') args.push('--retry-failed');
  if (mode === 'dry-run') args.push('--dry-run');
  return { agent, target, action, mode, args };
}

const loopback = ['127.0.0.1', 'localhost', '[::1]'];
export function launchConfigFingerprint(config: AgentConfig) {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}
function validateDatabase(config: AgentConfig, target: Target) {
  const db = URL.parse(resolveDatabaseUrl(config, target) ?? '');
  requireValue(db && ['postgres:', 'postgresql:'].includes(db.protocol) && db.hostname
    && loopback.includes(db.hostname) === (target !== 'production'), 'DATABASE_TARGET_NOT_CONFIGURED');
  if (target !== 'production') {
    const other = URL.parse(resolveDatabaseUrl(config, target === 'local' ? 'local-test' : 'local') ?? '');
    requireValue(!other || !loopback.includes(other.hostname) || (db.port || '5432') !== (other.port || '5432')
      || db.pathname !== other.pathname, 'LOCAL_TARGETS_SHARE_DATABASE');
  }
}

async function validatePrerequisites(config: AgentConfig, launch: ReturnType<typeof launchCommand>, root: string) {
  const { agent, target, action, mode } = launch;
  if (agent !== 'marketing') validateDatabase(config, target);
  if (agent === 'weekly') {
    requireValue(preflight(config, root).configurationReady, 'WEEKLY_PREFLIGHT_BLOCKED');
    requireValue(action !== 'watch' || config.scheduling.enabled, 'SCHEDULE_NOT_ENABLED');
  } else if (agent === 'movement') {
    requireValue(movementPreflight(config, root).configurationReady, 'MOVEMENT_PREFLIGHT_BLOCKED');
  } else if (agent === 'pulse') {
    requireValue(config.pulseImport?.folderId, 'PULSE_DRIVE_FOLDER_NOT_CONFIGURED');
    requireValue(action !== 'watch' || config.pulseImport.scheduling?.enabled, 'PULSE_SCHEDULE_NOT_ENABLED');
    requireValue(fs.existsSync(path.join(config.importer.checkout, 'scripts', 'pulse-import.js')), 'PULSE_IMPORTER_NOT_FOUND');
    await driveServiceAccountJwt(root, mode === 'live' && Boolean(config.pulseImport.processedFolderId));
  } else if (action !== 'stop') {
    const preview = previewMarketing(config, root);
    requireValue(!preview.workerLockPresent, 'MARKETING_WORKER_LOCKED');
    requireValue(action === 'watch' || !preview.stopRequested, 'MARKETING_STOP_REQUESTED');
  }
}

function guardActivity(config: AgentConfig, launch: ReturnType<typeof launchCommand>, root: string) {
  const { agent, target, action } = launch;
  const row = summarizeAgent(config, agent, target, root);
  if (action === 'stop') {
    requireValue(row.watcher, 'MARKETING_WATCHER_NOT_VERIFIED');
    return;
  }
  requireValue(row.state === 'not-running' && !row.watcher, 'AGENT_BUSY_OR_UNVERIFIED');
  if (agent === 'weekly' || agent === 'movement') {
    const peer = agent === 'weekly' ? 'movement' : 'weekly';
    for (const scope of targets) {
      const related = summarizeAgent(config, peer, scope, root);
      requireValue(related.state === 'not-running', 'SHARED_WEEKLY_RESOURCE_BUSY_OR_UNVERIFIED');
      if (scope !== target) requireValue(summarizeAgent(config, agent, scope, root).state === 'not-running', 'SHARED_WEEKLY_RESOURCE_BUSY_OR_UNVERIFIED');
    }
    const movement = resolveMovementConfig(config);
    for (const checkout of new Set([config.sync.checkout, movement.movementCheckout])) {
      requireValue(!fs.existsSync(path.join(checkout, 'weekly_sync_state', 'weekly_sync.lock')), 'WEEKLY_SYNC_LOCK_ACTIVE');
    }
  }
}

/** Reservation closes the request/start race. Native agent and owner guards remain authoritative after start. */
export async function launchAgent(config: AgentConfig, input: unknown, configFile: string, root = projectRoot) {
  const launch = launchCommand(input);
  const { agent, action, mode, target } = launch;
  const reservationGroup = agent === 'weekly' || agent === 'movement' ? 'weekly-movement' : agent === 'pulse' ? `${agent}-${target}` : agent;
  const launchDir = safeRuntimePath(storagePaths(config, root).stateDirectory, 'control_center');
  fs.mkdirSync(launchDir, { recursive: true });
  const reservation = safeRuntimePath(launchDir, `${reservationGroup}.launch`);
  let fd: number;
  try { fd = fs.openSync(reservation, 'wx', 0o600); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new AgentError('LAUNCH_ALREADY_RESERVED'); throw error; }
  const runId = newRunId();
  const kind = action === 'watch' ? 'watcher' : 'run';
  try {
    guardActivity(config, launch, root);
    await validatePrerequisites(config, launch, root);
    // Recheck after asynchronous prerequisite validation. Normal CLI executions can start independently.
    guardActivity(config, launch, root);
    const dir = reportDirectory(config, root);
    const outcome = await new Promise<{ started: boolean; code?: string }>(resolve => {
      const child = spawn(process.execPath, [path.join(projectRoot, 'backend', 'cli.ts'), ...launch.args, '--config', configFile], {
        cwd: root, shell: false, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        env: { ...process.env, FANRYVAL_DASHBOARD_RUN_ID: runId, FANRYVAL_DASHBOARD_CONFIG: launchConfigFingerprint(config) },
      });
      let settled = false;
      const done = (result: { started: boolean; code?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (child.connected) child.disconnect();
        child.unref();
        resolve(result);
      };
      const timeout = setTimeout(() => done({ started: false, code: 'PROCESS_START_TIMEOUT' }), 8_000);
      child.on('message', (event: any) => {
        if (event?.event === 'registered' && event.runId === runId && !settled) {
          child.send(runId, error => { if (error) done({ started: false, code: 'PROCESS_START_FAILED' }); });
        }
        if (event?.event === 'started' && event.runId === runId) done({ started: true });
        if (event?.event === 'stopped' && action === 'stop') done({ started: true });
        if (event?.event === 'failed') done({ started: false, code: safeCode(event.code) ?? 'AGENT_START_FAILED' });
      });
      child.once('error', () => done({ started: false, code: 'PROCESS_START_FAILED' }));
      child.once('exit', () => done({ started: false, code: 'AGENT_EXITED_BEFORE_REGISTERING' }));
    });
    if (!outcome.started) {
      if (action !== 'stop' && !readNewRun(dir, agent, target, mode, kind, runId)) {
        const report = runReport({ agent, mode, target, trigger: 'dashboard' }, runId, kind);
        failReport(report, outcome.code);
        writeRunReport(dir, report);
      }
      return { started: false, runId, code: outcome.code };
    }
    return { started: true, runId, registered: action !== 'stop' && Boolean(readNewRun(dir, agent, target, mode, kind, runId)) };
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(reservation);
  }
}
