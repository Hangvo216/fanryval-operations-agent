import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFile, scopeDirectory } from './checkpoint.ts';
import { projectRoot, requireValue } from './config.ts';
import type { AgentConfig } from './config.ts';
import type { Target } from './checkpoint.ts';
import { localCompactTimestamp } from './week.ts';

export function activeWeekRun(config: AgentConfig, target: Target, week: string, root = projectRoot): string | undefined {
  const paths = scopeDirectory(config, { mode: 'normal', target, week }, root);
  const pointer = path.join(paths.dir, 'active-run.json');
  if (!fs.existsSync(pointer)) return undefined;
  const saved = JSON.parse(fs.readFileSync(pointer, 'utf8'));
  requireValue(saved.week === week && saved.target === target && typeof saved.runLabel === 'string', 'INVALID_ACTIVE_RUN');
  scopeDirectory(config, { mode: 'normal', target, week, runLabel: saved.runLabel }, root);
  return saved.runLabel;
}

export function newWeekRun(week: string, now: number): string {
  const timestamp = localCompactTimestamp(now);
  return `${week}__rerun_${timestamp}_${randomUUID().slice(0, 8)}`;
}

export function activateWeekRun(config: AgentConfig, target: Target, week: string, runLabel: string, root = projectRoot) {
  const paths = scopeDirectory(config, { mode: 'normal', target, week }, root);
  atomicWriteFile(path.join(paths.dir, 'active-run.json'), `${JSON.stringify({ week, target, runLabel })}\n`);
}
