import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorCode, loadConfig, projectRoot, requireValue, storagePaths } from './config.ts';
import { preflight, supportedCommands } from './preflight.ts';
import { ownerOperationsPort } from './autonomous-owner.ts';
import { executeAutonomously } from './autonomous.ts';
import { watchScheduledOperations } from './autonomous-scheduler.ts';

const COMMANDS = ['config:init', 'config:check', 'preflight', 'operations:normal', 'operations:test', 'operations:watch'] as const;

export async function main(args: string[]) {
  const [command, ...options] = args;
  let configFile = path.join(projectRoot, 'agent.config.json');
  let master: string[] = [], skipped: string[] = [];
  let channel: string | undefined;
  let operationsTarget: 'local-test' | 'local' | 'production' | undefined;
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
    } else if (['--master', '--skipped', '--target', '--channel'].includes(option) && ['operations:normal', 'operations:test', 'operations:watch'].includes(command ?? '')) {
      const value = options[++i];
      requireValue(value && !value.startsWith('--'), 'OPTION_VALUE_REQUIRED');
      if (option === '--master') { requireValue(command === 'operations:test', 'UNSUPPORTED_OPTION'); master.push(path.resolve(value)); }
      else if (option === '--skipped') { requireValue(command === 'operations:test', 'UNSUPPORTED_OPTION'); skipped.push(path.resolve(value)); }
      else if (option === '--channel') {
        requireValue(command === 'operations:normal' && /^[A-Za-z0-9._@-]{1,128}$/.test(value), 'INVALID_CHANNEL');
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
  const mode = command === 'operations:test' ? 'test' : 'normal';
  requireValue(mode === 'test' || (master.length === 0 && skipped.length === 0), 'NORMAL_SELECTION_FORBIDDEN');
  requireValue(mode === 'normal' || master.length > 0 || skipped.length > 0, 'TEST_FILES_REQUIRED');
  const target = operationsTarget ?? (mode === 'test' ? 'local-test' : 'local');
  const productionConfigured = target === 'production' && process.env.FANRYVAL_ENABLE_PRODUCTION === '1'
    && Boolean(process.env.FANRYVAL_PRODUCTION_PIN_PATH && process.env.FANRYVAL_PRODUCTION_ORIGIN
      && process.env.FANRYVAL_PRODUCTION_IMPORT_EMAIL && process.env.FANRYVAL_PRODUCTION_IMPORT_PASSWORD
      && process.env.FANRYVAL_PRODUCTION_IMPORT_API_KEY);
  requireValue(target !== 'production' || productionConfigured, 'PRODUCTION_TARGET_NOT_CONFIGURED');
  requireValue(preflight(config).configurationReady, 'PREFLIGHT_BLOCKED');
  const port = ownerOperationsPort(config, {
    target,
    apiKey: process.env[target === 'production' ? 'FANRYVAL_PRODUCTION_IMPORT_API_KEY' : 'FANRYVAL_IMPORT_API_KEY'] ?? '',
    email: process.env[target === 'production' ? 'FANRYVAL_PRODUCTION_IMPORT_EMAIL' : 'FANRYVAL_IMPORT_EMAIL'] ?? '',
    password: process.env[target === 'production' ? 'FANRYVAL_PRODUCTION_IMPORT_PASSWORD' : 'FANRYVAL_IMPORT_PASSWORD'] ?? '',
    productionPinPath: process.env.FANRYVAL_PRODUCTION_PIN_PATH,
    productionOrigin: process.env.FANRYVAL_PRODUCTION_ORIGIN,
  });
  const run = () => executeAutonomously({
    mode, target, productionConfigured,
    ...(channel ? { channel } : {}),
    ...(mode === 'test' ? { selection: {
      ...(master.length === 1 ? { master: master[0] } : master.length > 1 ? { master } : {}),
      ...(skipped.length === 1 ? { skipped: skipped[0] } : skipped.length > 1 ? { skipped } : {}),
    } } : {}),
  }, port);
  if (command === 'operations:watch') {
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
