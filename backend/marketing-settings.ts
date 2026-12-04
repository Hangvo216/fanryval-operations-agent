import path from 'node:path';
import { requireValue } from './config.ts';
import { MARKETING_CONTRACT, record } from './marketing-contract.ts';
import type { MarketingRendererConfig } from './marketing-process.ts';

export interface MarketingConfig {
  enabled: boolean; contractVersion: string; baseUrl: string | null; workerId: string;
  pollSeconds: number; renderer: MarketingRendererConfig;
}
export function validateMarketingConfig(raw: unknown): void {
  record(raw, ['enabled', 'contractVersion', 'baseUrl', 'workerId', 'pollSeconds', 'renderer']);
  requireValue(typeof raw.enabled === 'boolean' && raw.contractVersion === MARKETING_CONTRACT, 'INVALID_MARKETING_CONFIG');
  requireValue(raw.baseUrl === null || typeof raw.baseUrl === 'string', 'INVALID_MARKETING_CONFIG');
  if (typeof raw.baseUrl === 'string') {
    const u = URL.parse(raw.baseUrl);
    requireValue(u && !u.username && !u.password && !u.hash && !u.search && (u.protocol === 'https:'
      || u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)), 'INVALID_MARKETING_ORIGIN');
  }
  requireValue(!raw.enabled || raw.baseUrl !== null, 'MARKETING_CONTROL_PLANE_REQUIRED');
  requireValue(typeof raw.workerId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(raw.workerId)
    && Number.isInteger(raw.pollSeconds) && Number(raw.pollSeconds) >= 5 && Number(raw.pollSeconds) <= 3600, 'INVALID_MARKETING_CONFIG');
  record(raw.renderer, ['checkout', 'executable', 'args', 'ffprobe', 'assetManifest', 'timeoutMs']);
  for (const key of ['checkout', 'executable', 'assetManifest']) {
    const v = raw.renderer[key];
    requireValue(typeof v === 'string' && path.isAbsolute(v) && !v.startsWith('\\\\') && !v.startsWith('//')
      && !/[\x00-\x1f]/.test(v) && !v.includes('://'), 'INVALID_LOCAL_PATH');
  }
  requireValue(typeof raw.renderer.ffprobe === 'string' && (raw.renderer.ffprobe === 'ffprobe'
    || path.isAbsolute(raw.renderer.ffprobe) && !raw.renderer.ffprobe.startsWith('\\\\')
      && !raw.renderer.ffprobe.startsWith('//') && !/[\x00-\x1f]/.test(raw.renderer.ffprobe)
      && !raw.renderer.ffprobe.includes('://')), 'INVALID_LOCAL_PATH');
  requireValue(/^node(\.exe)?$/i.test(path.basename(raw.renderer.executable as string)), 'UNSUPPORTED_NODE_EXECUTABLE');
  requireValue(Array.isArray(raw.renderer.args) && raw.renderer.args.length > 0 && raw.renderer.args.length <= 8
    && raw.renderer.args.every(v => typeof v === 'string' && v.length <= 1024 && !/[\x00-\x1f]/.test(v)), 'INVALID_MARKETING_CONFIG');
  requireValue(Number.isSafeInteger(raw.renderer.timeoutMs) && Number(raw.renderer.timeoutMs) >= 1000
    && Number(raw.renderer.timeoutMs) <= 3_600_000, 'INVALID_MARKETING_CONFIG');
}
