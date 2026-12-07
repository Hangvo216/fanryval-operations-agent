import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig } from './config.ts';
import { requireValue } from './config.ts';
import type { Target } from './checkpoint.ts';

function readEnvVar(filePath: string, key: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const match = fs.readFileSync(filePath, 'utf8').match(new RegExp(`^${key}=(.+)$`, 'm'));
  return match ? match[1]!.trim().replace(/^['"]|['"]$/g, '') : undefined;
}

/** One database target source for every database-backed operations agent. */
export function resolveDatabaseUrl(config: AgentConfig, target: Target): string | undefined {
  if (target === 'production') {
    const raw = process.env.PRODUCTION_DATABASE_URL?.trim()
      || readEnvVar(path.join(config.importer.checkout, '.env.production.local'), 'PRODUCTION_DATABASE_URL');
    if (!raw) return undefined;
    let parsed: URL;
    try { parsed = new URL(raw); } catch { throw new Error('PRODUCTION_TARGET_NOT_CONFIGURED'); }
    requireValue(['postgres:', 'postgresql:'].includes(parsed.protocol)
      && !['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname), 'PRODUCTION_TARGET_NOT_CONFIGURED');
    return raw;
  }
  if (target === 'local-test') {
    return process.env.TEST_DATABASE_URL?.trim() || 'postgresql://postgres:postgres@127.0.0.1:57422/postgres';
  }
  return process.env.DATABASE_URL?.trim()
    || readEnvVar(path.join(config.importer.checkout, '.env.local'), 'DATABASE_URL')
    || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
}

export function databaseTargetIdentity(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  return `${url.username}@${url.hostname.toLowerCase()}:${url.port || '5432'}${url.pathname}`;
}
