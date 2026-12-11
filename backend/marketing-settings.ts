import path from 'node:path';
import { requireValue } from './config.ts';
import { MARKETING_CONTRACT, record } from './marketing-contract.ts';
import type { MarketingRendererConfig } from './marketing-process.ts';

export interface MarketingConfig {
  enabled: boolean; contractVersion: string; workerId: string;
  pollSeconds: number; renderer: MarketingRendererConfig; blindSongV2?: boolean; blindSongV3?: boolean; edgeBaseUrl?: string;
}
export function validateMarketingConfig(raw: unknown): void {
  record(raw);
  requireValue(Object.keys(raw).every(key => ['enabled', 'contractVersion', 'workerId', 'pollSeconds', 'renderer', 'blindSongV2', 'blindSongV3', 'edgeBaseUrl'].includes(key))
    && (raw.blindSongV2 === undefined || typeof raw.blindSongV2 === 'boolean')
    && (raw.blindSongV3 === undefined || typeof raw.blindSongV3 === 'boolean')
    && (raw.edgeBaseUrl === undefined || typeof raw.edgeBaseUrl === 'string')
    && ((!raw.blindSongV2 && !raw.blindSongV3) || raw.edgeBaseUrl), 'INVALID_MARKETING_CONFIG');
  requireValue(typeof raw.enabled === 'boolean' && raw.contractVersion === MARKETING_CONTRACT, 'INVALID_MARKETING_CONFIG');
  requireValue(typeof raw.workerId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(raw.workerId)
    && Number.isInteger(raw.pollSeconds) && Number(raw.pollSeconds) >= 5 && Number(raw.pollSeconds) <= 3600, 'INVALID_MARKETING_CONFIG');
  record(raw.renderer);
  const rKeys = Object.keys(raw.renderer);
  const allowedRendererKeys = ['checkout', 'executable', 'args', 'ffprobe', 'assetManifest', 'v2AssetManifest', 'timeoutMs'];
  requireValue(['checkout', 'executable', 'args', 'ffprobe', 'timeoutMs'].every(k => Object.hasOwn(raw.renderer as object, k))
    && rKeys.every(k => allowedRendererKeys.includes(k)), 'INVALID_MARKETING_CONFIG');
  for (const key of ['checkout', 'executable', ...['assetManifest', 'v2AssetManifest'].filter(key => raw.renderer && Object.hasOwn(raw.renderer, key))]) {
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
