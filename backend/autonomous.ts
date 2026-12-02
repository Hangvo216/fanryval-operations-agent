import { randomUUID } from 'node:crypto';

export type Mode = 'normal' | 'test';
export type Counts = { created: number; updated: number };
export type Selection = { master?: string | string[]; skipped?: string | string[] };
export type Execution = { id: string; mode: Mode; target: 'local-test' | 'local' | 'production'; channel?: string; selection?: Selection };
export type Summary = Execution & {
  status: 'completed' | 'discrepancy' | 'failed';
  syncExecutionId: string | null; expected: Counts | null; actual: Counts | null;
  totalSteps: number; code: string | null; startedAt: string; finishedAt: string;
};

/** The owning sync and import implementations supply these operations. */
export interface OperationsPort {
  sync(channel?: string): Promise<{ executionId: string }>;
  syncStatus(executionId: string, channel?: string): Promise<'complete' | 'running' | 'failed'>;
  prepare(input: { mode: Mode; selection?: Selection; syncExecutionId?: string; channel?: string }): Promise<{ expected: Counts; payload: unknown }>;
  execute(payload: unknown, executionId: string): Promise<void>;
  readback(payload: unknown, executionId: string): Promise<Counts>;
  record(summary: Summary): Promise<void>;
  notify(summary: Summary): Promise<void>;
  isRecoverable(error: unknown): boolean;
  code(error: unknown): string;
}

const validCounts = (value: Counts) => [value.created, value.updated].every(n => Number.isSafeInteger(n) && n >= 0);
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Retries are limited to steps before mutation or independent readback. */
async function retry<T>(operation: () => Promise<T>, port: OperationsPort, steps: { count: number }): Promise<T> {
  for (let n = 0; ; n++) {
    try { steps.count++; return await operation(); }
    catch (error) {
      if (n >= 2 || !port.isRecoverable(error)) throw error;
      await pause(250 * 2 ** n);
    }
  }
}

export async function executeAutonomously(input: { mode: Mode; selection?: Selection; target?: Execution['target'];
  productionConfigured?: boolean; channel?: string }, port: OperationsPort): Promise<Summary> {
  const target = input.target ?? (input.mode === 'test' ? 'local-test' : 'local');
  if (target === 'production' && input.productionConfigured !== true) throw new Error('PRODUCTION_TARGET_NOT_CONFIGURED');
  const hasFiles = (value?: string | string[]) => Array.isArray(value) ? value.length > 0 : Boolean(value);
  if (input.mode === 'test' && !hasFiles(input.selection?.master) && !hasFiles(input.selection?.skipped)) throw new Error('TEST_FILES_REQUIRED');
  if (input.mode === 'test' && input.channel) throw new Error('CHANNEL_NOT_ALLOWED_IN_TEST');
  if (input.mode === 'normal' && input.selection) throw new Error('NORMAL_SELECTION_FORBIDDEN');
  const execution: Execution = { id: randomUUID(), mode: input.mode, target,
    ...(input.channel ? { channel: input.channel } : {}),
    ...(input.selection ? { selection: input.selection } : {}) };
  const startedAt = new Date().toISOString();
  const steps = { count: 0 };
  let syncExecutionId: string | null = null, expected: Counts | null = null, actual: Counts | null = null;
  let status: Summary['status'] = 'failed', code: string | null = null;
  try {
    if (input.mode === 'normal') {
      // Sync launch has its own claim and recovery rules; an uncertain launch
      // must be observed through the owner instead of dispatched twice.
      steps.count++;
      const launched = await port.sync(input.channel);
      syncExecutionId = launched.executionId;
      // A launch can mutate sync state. Only status reads are retried afterward.
      const state = await retry(() => port.syncStatus(launched.executionId, input.channel), port, steps);
      if (state !== 'complete') throw new Error(state === 'running' ? 'SYNC_STILL_RUNNING' : 'SYNC_FAILED');
    }
    const prepared = await retry(() => port.prepare({ mode: input.mode, selection: input.selection,
      syncExecutionId: syncExecutionId ?? undefined, channel: input.channel }), port, steps);
    if (!validCounts(prepared.expected)) throw new Error('INVALID_EXPECTED_COUNTS');
    expected = prepared.expected;
    // Never retry an ambiguous mutation. The owning import ledger must decide
    // whether an attempt can be resumed without replaying committed work.
    steps.count++;
    await port.execute(prepared.payload, execution.id);
    actual = await retry(() => port.readback(prepared.payload, execution.id), port, steps);
    if (!validCounts(actual)) throw new Error('INVALID_ACTUAL_COUNTS');
    status = actual.created === expected.created && actual.updated === expected.updated ? 'completed' : 'discrepancy';
    if (status === 'discrepancy') code = 'IMPORT_COUNT_DISCREPANCY';
  } catch (error) {
    code = port.code(error);
    if (code === 'READBACK_MISMATCH') status = 'discrepancy';
  }
  const summary: Summary = { ...execution, status, syncExecutionId, expected, actual,
    totalSteps: steps.count, code, startedAt, finishedAt: new Date().toISOString() };
  await port.record(summary);
  if (status !== 'completed') await port.notify(summary);
  return summary;
}
