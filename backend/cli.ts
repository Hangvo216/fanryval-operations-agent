import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorCode, loadConfig, projectRoot, requireValue, storagePaths } from './config.ts';
import { preflight, supportedCommands } from './preflight.ts';
import { ownerOperationsPort, resolveDatabaseUrl } from './autonomous-owner.ts';
import { executeAutonomously } from './autonomous.ts';
import type { FromStep } from './autonomous.ts';
import { watchScheduledOperations } from './autonomous-scheduler.ts';
import { firstIncompleteCheckpoint, loadCheckpointDocument, scopeDirectory } from './checkpoint.ts';

const COMMANDS = [
  'config:init',
  'config:check',
  'preflight',
  'weekly_sync_agent:normal',
  'weekly_sync_agent:test',
  'weekly_sync_agent:status',
  'weekly_sync_agent:watch',
] as const;

const RUN_COMMANDS = ['weekly_sync_agent:normal', 'weekly_sync_agent:test'] as const;
const TARGET_COMMANDS = [...RUN_COMMANDS, 'weekly_sync_agent:status', 'weekly_sync_agent:watch'] as const;

export async function main(args: string[]) {
  const [command, ...options] = args;
  let configFile = path.join(projectRoot, 'agent.config.json');
  let master: string[] = [], skipped: string[] = [];
  let channel: string | undefined;
  let operationsTarget: 'local-test' | 'local' | 'production' | undefined;
  let resume = false;
  let restart = false;
  let skipSync = false;
  let from: FromStep | undefined;
  const seen = new Set<string>();

  for (let i = 0; i < options.length; i++) {
    const option = options[i]!;
    if (option !== '--master' && option !== '--skipped') {
      requireValue(!seen.has(option), 'DUPLICATE_OPTION');
      seen.add(option);
    }
    if (option === '--config') {
      requireValue(typeof options[i + 1] === 'string' && !options[i + 1]!.startsWith('--'), 'CONFIG_PATH_REQUIRED');
      configFile = path.resolve(options[++i]!);
    } else if (option === '--resume' && RUN_COMMANDS.includes(command as any)) {
      resume = true;
    } else if (option === '--restart' && RUN_COMMANDS.includes(command as any)) {
      restart = true;
    } else if (option === '--skip-sync' && command === 'weekly_sync_agent:normal') {
      skipSync = true;
    } else if (option === '--from' && RUN_COMMANDS.includes(command as any)) {
      const value = options[++i];
      requireValue(value === 'prepare' || value === 'execute' || value === 'readback', 'INVALID_FROM_STEP');
      from = value;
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
    } else {
      requireValue(false, 'UNSUPPORTED_OPTION');
    }
  }

  requireValue(COMMANDS.includes(command as typeof COMMANDS[number]), 'UNSUPPORTED_COMMAND');
  requireValue(!(restart && (resume || from)), 'CONFLICTING_RECOVERY_OPTIONS');
  requireValue(!(resume && from), 'CONFLICTING_RECOVERY_OPTIONS');

  if (command === 'config:init') {
    requireValue(path.dirname(configFile) === path.resolve(projectRoot), 'CONFIG_MUST_BE_IN_PROJECT_ROOT');
    const example = JSON.parse(fs.readFileSync(path.join(projectRoot, 'agent.config.example.json'), 'utf8'));
    example.importer.executable = process.execPath;
    fs.writeFileSync(configFile, `${JSON.stringify(example, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    return { status: 'configuration-created', next: 'Review paths, then run npm run preflight.' };
  }

  const config = loadConfig(configFile);
  if (command === 'config:check') return { status: 'valid', storage: storagePaths(config), commands: supportedCommands(config) };
  if (command === 'preflight') {
    const result = preflight(config);
    if (!result.configurationReady) process.exitCode = 1;
    return result;
  }

  if (command === 'weekly_sync_agent:status') {
    const mode = master.length > 0 || skipped.length > 0 ? 'test' : 'normal';
    const target = operationsTarget ?? (mode === 'test' ? 'local-test' : 'local');
    const selection = mode === 'test' ? {
      ...(master.length === 1 ? { master: master[0] } : master.length > 1 ? { master } : {}),
      ...(skipped.length === 1 ? { skipped: skipped[0] } : skipped.length > 1 ? { skipped } : {}),
    } : undefined;
    const paths = scopeDirectory(config, { mode, target, channel, selection });
    const doc = loadCheckpointDocument(paths.checkpointPath);
    return {
      status: doc?.status ?? 'not-started',
      week: paths.week,
      scopeKey: paths.scopeKey,
      checkpointPath: paths.checkpointPath,
      reportPath: paths.reportPath,
      nextCheckpoint: doc ? firstIncompleteCheckpoint(doc) : (mode === 'test' ? 'CP-03' : 'CP-01'),
      checkpoint: doc,
    };
  }

  const mode = command === 'weekly_sync_agent:test' ? 'test' : 'normal';
  requireValue(mode === 'test' || (master.length === 0 && skipped.length === 0), 'NORMAL_SELECTION_FORBIDDEN');
  requireValue(mode === 'normal' || master.length > 0 || skipped.length > 0, 'TEST_FILES_REQUIRED');
  const target = operationsTarget ?? (mode === 'test' ? 'local-test' : 'local');
  const databaseUrl = resolveDatabaseUrl(config, target);
  const productionConfigured = target === 'production' && Boolean(databaseUrl);
  requireValue(target !== 'production' || productionConfigured, 'PRODUCTION_TARGET_NOT_CONFIGURED');
  requireValue(preflight(config).configurationReady, 'PREFLIGHT_BLOCKED');

  const port = ownerOperationsPort(config, { target, databaseUrl });
  const run = () => executeAutonomously({
    mode,
    target,
    productionConfigured,
    config,
    resume,
    from,
    restart,
    skipSync,
    ...(channel ? { channel } : {}),
    ...(mode === 'test' ? { selection: {
      ...(master.length === 1 ? { master: master[0] } : master.length > 1 ? { master } : {}),
      ...(skipped.length === 1 ? { skipped: skipped[0] } : skipped.length > 1 ? { skipped } : {}),
    } } : {}),
  }, port);

  if (command === 'weekly_sync_agent:watch') {
    const stop = watchScheduledOperations(config, run, error => {
      process.stderr.write(`${JSON.stringify({ event: 'operations-scheduler-failed', code: errorCode(error) })}\n`);
    });
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, stop);
    return { status: 'watching', mode: 'normal', target };
  }

  const result = await run();
  if (result.status !== 'completed') process.exitCode = 1;
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(`${JSON.stringify(await main(process.argv.slice(2)), null, 2)}\n`); }
  catch (error) { process.stderr.write(`${JSON.stringify({ code: errorCode(error) })}\n`); process.exitCode = 1; }
}
