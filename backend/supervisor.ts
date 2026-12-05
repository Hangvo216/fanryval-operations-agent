import type { AgentConfig } from './config.ts';
import { requireValue } from './config.ts';
import type { CommandSpec } from './preflight.ts';
import { runSupervisorProcess } from './supervisor-process.ts';
import type { SupervisorDiagnostics, SupervisorProcessResult } from './supervisor-process.ts';
import { weekPattern } from './week.ts';

const id = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const hash = /^[a-f0-9]{64}$/;
const executionId = (value: unknown): value is string => typeof value === 'string' && id.test(value);
const weekId = (value: unknown): value is string => typeof value === 'string' && weekPattern.test(value);
// Python emits microseconds and explicit offsets, unlike agent timestamps.
const timestamp = (value: unknown) => typeof value === 'string'
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
  && Number.isFinite(Date.parse(value));
const states = ['available', 'running', 'launch_rejected', 'completed', 'failed', 'interrupted', 'stale_or_uncertain', 'recovery_required'] as const;
type State = typeof states[number];
export type SupervisorCondition = 'ready' | 'in-progress' | 'rejected' | 'completed' | 'failed'
  | 'interrupted-or-abandoned' | 'recovery-required' | 'invalid-or-unavailable';
export interface SupervisorStatus {
  state: State; condition: SupervisorCondition; available: boolean; recoveryRequired: boolean;
  ownerExecutionId: string | null; lastExecutionId: string | null;
  checkpointWeek: string | null; checkpointExecutionId: string | null; checkpointStatus: string | null;
}
export interface SupervisorLaunch {
  accepted: boolean; state: State; executionId: string | null; week: string | null;
  exitCode: number; recoveryRequired: boolean; weeklyStatus: string | null;
}
export interface SupervisorAdapter {
  readonly launchEnabled: boolean;
  status(): Promise<{ status: SupervisorStatus; diagnostics: SupervisorDiagnostics }>;
  launch(): Promise<SupervisorProcessResult>;
}
function record(value: unknown): asserts value is Record<string, any> {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), 'INVALID_SUPERVISOR_JSON');
}
function base(value: unknown): asserts value is Record<string, any> {
  record(value);
  requireValue(value.schema_version === 1, 'UNSUPPORTED_SUPERVISOR_VERSION');
  requireValue(states.includes(value.state), 'INVALID_SUPERVISOR_STATE');
}
function owner(value: unknown, terminal = false) {
  record(value);
  requireValue(value.schema_version === 1 && executionId(value.execution_id) && weekId(value.run_id)
    && typeof value.claim_token === 'string' && value.claim_token.length > 0
    && Number.isSafeInteger(value.pid) && value.pid > 0
    && typeof value.host === 'string' && value.host.length > 0
    && timestamp(value.started_at) && ['full', 'targeted_batch', 'manual'].includes(value.invocation), 'INVALID_SUPERVISOR_OWNER');
  if (terminal) requireValue(['completed', 'failed'].includes(value.state)
    && Number.isSafeInteger(value.exit_code) && value.recovery_required === false
    && timestamp(value.ended_at) && (value.state === 'completed' ? value.exit_code === 0 : value.exit_code !== 0), 'INVALID_SUPERVISOR_TERMINAL');
}

export function parseSupervisorStatus(value: unknown): SupervisorStatus {
  base(value);
  requireValue(typeof value.available === 'boolean' && typeof value.recovery_required === 'boolean'
    && Object.hasOwn(value, 'owner') && Object.hasOwn(value, 'claim_sha256')
    && Object.hasOwn(value, 'checkpoint')
    && (value.claim_sha256 === null || typeof value.claim_sha256 === 'string' && hash.test(value.claim_sha256)), 'INVALID_SUPERVISOR_STATUS');
  let ownerExecutionId: string | null = null, lastExecutionId: string | null = null;
  if (value.state === 'running') {
    owner(value.owner);
    requireValue(value.owner.state === 'running' && value.claim_sha256 !== null
      && !value.available && !value.recovery_required, 'INVALID_SUPERVISOR_STATUS');
    ownerExecutionId = value.owner.execution_id;
  }
  if (value.available) requireValue(!value.recovery_required && value.owner === null
    && value.claim_sha256 === null && ['available', 'completed', 'failed'].includes(value.state), 'INVALID_SUPERVISOR_STATUS');
  else requireValue(value.state === 'running' || value.recovery_required, 'INVALID_SUPERVISOR_STATUS');
  if (['completed', 'failed'].includes(value.state) && value.available) {
    owner(value.last_execution, true);
    requireValue(value.last_execution.state === value.state, 'INVALID_SUPERVISOR_TERMINAL');
    lastExecutionId = value.last_execution.execution_id;
  }
  if (value.state === 'available' && value.last_execution !== undefined) {
    const receipt = value.last_execution; record(receipt);
    requireValue(receipt.schema_version === 1 && receipt.state === 'available'
      && receipt.operator_confirmed_quiesced === true && executionId(receipt.recovery_id)
      && typeof receipt.claim_sha256 === 'string' && hash.test(receipt.claim_sha256)
      && timestamp(receipt.recovered_at) && typeof receipt.host === 'string' && receipt.host.length > 0
      && typeof receipt.reason === 'string' && receipt.reason.trim().length > 0, 'INVALID_SUPERVISOR_RECOVERY_RECEIPT');
  }
  let checkpointWeek: string | null = null, checkpointExecutionId: string | null = null, checkpointStatus: string | null = null;
  if (value.checkpoint !== null) {
    record(value.checkpoint);
    requireValue(weekId(value.checkpoint.run_id) && executionId(value.checkpoint.last_execution_id)
      && ['complete', 'complete_with_failures', 'incomplete', 'running'].includes(value.checkpoint.status)
      && value.checkpoint.batches && typeof value.checkpoint.batches === 'object' && !Array.isArray(value.checkpoint.batches), 'INVALID_SUPERVISOR_CHECKPOINT');
    checkpointWeek = value.checkpoint.run_id; checkpointExecutionId = value.checkpoint.last_execution_id;
    checkpointStatus = value.checkpoint.status;
  }
  const condition: SupervisorCondition = ['interrupted', 'stale_or_uncertain'].includes(value.state) ? 'interrupted-or-abandoned'
    : value.recovery_required ? 'recovery-required' : value.state === 'running' ? 'in-progress'
    : value.state === 'launch_rejected' ? 'rejected' : value.state === 'completed' ? 'completed'
    : value.state === 'failed' ? 'failed' : 'ready';
  return { state: value.state, condition, available: value.available, recoveryRequired: value.recovery_required,
    ownerExecutionId, lastExecutionId, checkpointWeek, checkpointExecutionId, checkpointStatus };
}

export function parseSupervisorLaunch(value: unknown, diagnostics: SupervisorDiagnostics): SupervisorLaunch {
  requireValue(diagnostics.outcome === 'closed' && diagnostics.signal === null && diagnostics.exitCode !== null, 'SUPERVISOR_OUTCOME_UNKNOWN');
  base(value);
  requireValue(typeof value.accepted === 'boolean' && Number.isSafeInteger(value.exit_code)
    && value.exit_code >= 0 && value.exit_code === diagnostics.exitCode, 'INVALID_SUPERVISOR_LAUNCH');
  if (!value.accepted) {
    requireValue(value.exit_code !== 0 && ['launch_rejected', 'recovery_required', 'failed'].includes(value.state), 'INVALID_SUPERVISOR_REJECTION');
    // A plain pre-launch error is not ownership proof; treat it as uncertain.
    requireValue(value.status, 'SUPERVISOR_OUTCOME_UNKNOWN');
    const status = parseSupervisorStatus({ ...value.status, checkpoint: value.status.checkpoint ?? null });
    return { accepted: false, state: value.state, executionId: null, week: null,
      exitCode: value.exit_code, recoveryRequired: status.recoveryRequired, weeklyStatus: null };
  }
  requireValue(executionId(value.execution_id), 'INVALID_SUPERVISOR_EXECUTION_ID');
  // The supervisor's finalization-failure variant omits week/status/recovery.
  // Preserve its accepted identity but never infer safe release or completion.
  if (value.state === 'recovery_required') return { accepted: true, state: value.state,
    executionId: value.execution_id, week: null, exitCode: value.exit_code, recoveryRequired: true, weeklyStatus: null };
  requireValue(weekId(value.run_id) && typeof value.recovery_required === 'boolean'
    && ['complete', 'complete_with_failures', 'incomplete'].includes(value.weekly_status)
    && ['completed', 'failed', 'interrupted'].includes(value.state)
    && (value.state === 'completed' ? value.exit_code === 0 : value.exit_code !== 0)
    && (value.state !== 'interrupted' || value.exit_code === 130 && value.recovery_required), 'INVALID_SUPERVISOR_LAUNCH');
  return { accepted: true, state: value.state, executionId: value.execution_id, week: value.run_id,
    exitCode: value.exit_code, recoveryRequired: value.recovery_required, weeklyStatus: value.weekly_status };
}

export function supervisorCommand(config: AgentConfig, mode: 'status' | 'launch', batch?: string, runLabel?: string): CommandSpec {
  return { executable: config.sync.executable, args: [...config.sync.args, '-B', config.sync.entryPoint,
    mode === 'status' ? '--status-json' : '--launch-json', ...(mode === 'launch' && batch ? ['--batch', batch] : []),
    ...(mode === 'launch' && runLabel ? ['--run-label', runLabel] : [])], cwd: config.sync.checkout };
}

// Injection is for isolated verification. Normal application callers use this
// factory without options; there is no live activation switch.
export function supervisorAdapter(config: AgentConfig, fixture?: {
  command: (mode: 'status' | 'launch') => CommandSpec;
  transport?: typeof runSupervisorProcess;
}): SupervisorAdapter {
  const command = fixture?.command ?? ((mode) => supervisorCommand(config, mode));
  const transport = fixture?.transport ?? runSupervisorProcess;
  return {
    launchEnabled: Boolean(fixture),
    async status() {
      const result = await transport(command('status'), 30_000);
      requireValue(result.diagnostics.outcome === 'closed' && result.diagnostics.exitCode === 0
        && result.diagnostics.signal === null, 'SUPERVISOR_STATUS_UNAVAILABLE');
      return { status: parseSupervisorStatus(result.json), diagnostics: result.diagnostics };
    },
    async launch() {
      requireValue(fixture, 'LIVE_SUPERVISOR_LAUNCH_DISABLED');
      return transport(command('launch'), 24 * 60 * 60 * 1000);
    },
  };
}

// The operations command is the explicit live entry point. It uses the same
// command, parser and process transport as the observed supervisor adapter.
export function operationalSupervisorAdapter(config: AgentConfig, batch?: string, runLabel?: string): SupervisorAdapter {
  const statusAdapter = supervisorAdapter(config);
  return {
    launchEnabled: true,
    status: () => statusAdapter.status(),
    launch: () => runSupervisorProcess(supervisorCommand(config, 'launch', batch, runLabel), 24 * 60 * 60 * 1000),
  };
}
