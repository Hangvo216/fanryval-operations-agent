import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig } from './config.ts';
import { projectRoot, requireValue, storagePaths } from './config.ts';
import { weeklyCalendar } from './scheduling.ts';
import type { Summary } from './autonomous.ts';
import { acquireScopeLock, atomicWriteFile } from './checkpoint.ts';
import { localTimestamp } from './week.ts';

interface ScheduledWeekMarker {
  week: string;
  scheduledFor: string;
  startedAt: string;
  lastAttemptAt: string;
  attempts: number;
  status: 'in_progress' | 'completed' | 'failed' | 'discrepancy';
}

export function scheduledSlot(config: AgentConfig, now = Date.now()) {
  requireValue(config.scheduling.enabled, 'SCHEDULE_NOT_ENABLED');
  const slot = weeklyCalendar(config.scheduling, now)?.previous;
  if (!slot?.at || slot.resolution === 'nonexistent-skipped') return null;
  const at = Date.parse(slot.at);
  return now >= at && now < at + 60_000 ? slot : null;
}

/** Checkpoint-aware weekly slot runner with bounded retries and concurrency locking. */
export async function runScheduledSlot(
  config: AgentConfig,
  run: () => Promise<Summary>,
  now = Date.now(),
  root = projectRoot,
  maxAttempts = 3,
) {
  const slot = scheduledSlot(config, now);
  if (!slot) return { status: 'not-due' as const };
  const { logDirectory, stateDirectory } = storagePaths(config, root);
  fs.mkdirSync(logDirectory, { recursive: true });

  const lockPath = path.join(stateDirectory, 'weekly_sync_agent', slot.week, 'scheduler.lock.json');
  const lock = acquireScopeLock(lockPath, randomUUID());
  try {
    const markerPath = path.join(logDirectory, `scheduled_${slot.week}.json`);
    let marker: ScheduledWeekMarker;
    if (fs.existsSync(markerPath)) {
      marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as ScheduledWeekMarker;
      if (marker.status === 'completed') {
        return { status: 'already-dispatched' as const, week: slot.week };
      }
      if (marker.attempts >= maxAttempts) {
        return { status: 'retry-exhausted' as const, week: slot.week, attempts: marker.attempts };
      }
      marker.attempts += 1;
      marker.lastAttemptAt = localTimestamp(now);
      marker.status = 'in_progress';
    } else {
      const ts = localTimestamp(now);
      marker = {
        week: slot.week,
        scheduledFor: slot.at ? localTimestamp(Date.parse(slot.at)) : ts,
        startedAt: ts,
        lastAttemptAt: ts,
        attempts: 1,
        status: 'in_progress',
      };
    }
    atomicWriteFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`);

    try {
      const summary = await run();
      marker.status = summary.status;
      marker.lastAttemptAt = localTimestamp();
      atomicWriteFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`);
      return { status: 'dispatched' as const, week: slot.week, attempts: marker.attempts, summary };
    } catch (error) {
      marker.status = 'failed';
      marker.lastAttemptAt = localTimestamp();
      atomicWriteFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`);
      throw error;
    }
  } finally {
    lock.release();
  }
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
