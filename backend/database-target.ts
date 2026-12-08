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

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** One database target source for every database-backed operations agent. */
export function resolveDatabaseUrl(config: AgentConfig, target: Target): string | undefined {
  if (target === 'production') {
    const raw = process.env.PRODUCTION_DATABASE_URL?.trim()
      || readEnvVar(path.join(config.importer.checkout, '.env.production.local'), 'PRODUCTION_DATABASE_URL');
    if (!raw) return undefined;
    let parsed: URL;
    try { parsed = new URL(raw); } catch { throw new Error('PRODUCTION_TARGET_NOT_CONFIGURED'); }
    requireValue(['postgres:', 'postgresql:'].includes(parsed.protocol)
      && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()), 'PRODUCTION_TARGET_NOT_CONFIGURED');
    return raw;
  }
  const raw = target === 'local-test'
    ? (process.env.TEST_DATABASE_URL?.trim() || 'postgresql://postgres:postgres@127.0.0.1:57422/postgres')
    : (process.env.DATABASE_URL?.trim()
      || readEnvVar(path.join(config.importer.checkout, '.env.local'), 'DATABASE_URL')
      || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres');
  let parsed: URL | null = null;
  try { parsed = new URL(raw); } catch { parsed = null; }
  requireValue(
    Boolean(parsed && ['postgres:', 'postgresql:'].includes(parsed.protocol)
      && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())),
    'LOCAL_TARGET_MISCONFIGURED',
  );
  return raw;
}

export function databaseTargetIdentity(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  return `${url.username}@${url.hostname.toLowerCase()}:${url.port || '5432'}${url.pathname}`;
}
