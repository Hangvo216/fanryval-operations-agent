import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig } from './config.ts';
import { projectRoot, requireValue, storagePaths } from './config.ts';
import { weeklyCalendar } from './scheduling.ts';
import type { Summary } from './autonomous.ts';

export function scheduledSlot(config: AgentConfig, now = Date.now()) {
  requireValue(config.scheduling.enabled, 'SCHEDULE_NOT_ENABLED');
  const slot = weeklyCalendar(config.scheduling, now)?.previous;
  if (!slot?.at || slot.resolution === 'nonexistent-skipped') return null;
  const at = Date.parse(slot.at);
  return now >= at && now < at + 60_000 ? slot : null;
}

/** A durable marker is written before dispatch. A crash leaves the week held. */
export async function runScheduledSlot(config: AgentConfig, run: () => Promise<Summary>, now = Date.now(), root = projectRoot) {
  const slot = scheduledSlot(config, now);
  if (!slot) return { status: 'not-due' as const };
  const { logDirectory } = storagePaths(config, root);
  fs.mkdirSync(logDirectory, { recursive: true });
  const marker = path.join(logDirectory, `scheduled_${slot.week}.json`);
  let fd: number;
  try { fd = fs.openSync(marker, 'wx', 0o600); }
  catch (error: any) {
    if (error?.code === 'EEXIST') return { status: 'already-dispatched' as const, week: slot.week };
    throw error;
  }
  try {
    fs.writeFileSync(fd, `${JSON.stringify({ week: slot.week, scheduledFor: slot.at,
      startedAt: new Date(now).toISOString(), status: 'dispatched' })}\n`);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  const summary = await run();
  return { status: 'dispatched' as const, week: slot.week, summary };
}

export function watchScheduledOperations(config: AgentConfig, run: () => Promise<Summary>,
  onError: (error: unknown) => void, intervalMs = 15_000, root = projectRoot) {
  requireValue(config.scheduling.enabled, 'SCHEDULE_NOT_ENABLED');
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await runScheduledSlot(config, run, Date.now(), root); }
    catch (error) { onError(error); }
    finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, intervalMs);
  void tick();
  return () => clearInterval(timer);
}
