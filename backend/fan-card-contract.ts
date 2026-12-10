import { createHash } from 'node:crypto';
import { requireValue } from './config.ts';
import { digest } from './marketing-contract.ts';

export const VERSION = 'fan-card-review-v1';
export const TAXONOMY = 'yci-rejection-v2-18';
export const MAX_BYTES = 8 * 1024 * 1024;
// Digest of the ordered catalog shipped in both owner handoffs.
const taxonomyDigest = '3c3a11e31c5150a8c3b52f5411019cd0f4b4ac92f1b4676b573b804df649b7fe';
export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
export const sha = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export const positive = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
export const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
export const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function fields(value: unknown, names: string) {
  const keys = names.split(' ');
  requireValue(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), 'FAN_CARD_CONTRACT_FIELDS');
  return value as Record<string, unknown>;
}

// Check duplicate decoded keys before JSON.parse can discard their earlier values.
export function parseWire(raw: string): any {
  const parsed: unknown = JSON.parse(raw);
  const stack: Array<Set<string> | null> = [];
  const tokens = /"(?:[^"\\]|\\[\s\S])*"|[{}\[\]]/g;
  for (const match of raw.matchAll(tokens)) {
    const token = match[0];
    if (token === '{' || token === '[') stack.push(token === '{' ? new Set() : null);
    else if (token === '}' || token === ']') stack.pop();
    else {
      let next = match.index! + token.length;
      while (/\s/.test(raw[next] ?? '')) next++;
      if (raw[next] !== ':') continue;
      const keys = stack.at(-1)!;
      const key: string = JSON.parse(token);
      requireValue(keys && !keys.has(key), 'FAN_CARD_DUPLICATE_JSON_KEY');
      keys.add(key);
    }
  }
  return parsed;
}

function verifySeal(data: Record<string, unknown>, field: string) {
  const { [field]: seal, ...body } = data;
  requireValue(sha(seal) && digest(body) === seal, 'FAN_CARD_SEAL_MISMATCH');
}

export type UploadItem = {
  asset_id: string; content_sha256: string; artist_key: string; artist_display_name: string | null;
  expected_local_review_id: number | null; byte_size: number; media_type: 'image/webp';
};
type Reason = { reason_code: string; display_name: string; description: string; requires_note: boolean; sort_order: number };
export type Manifest = {
  contract_version: typeof VERSION; taxonomy_version: typeof TAXONOMY; batch_id: string;
  manifest_sha256: string; items: UploadItem[]; rejection_reasons: Reason[];
};
export type LocalManifest = {
  manifest: Manifest; workspace_fingerprint: string; local_manifest_sha256: string;
  sources: Array<{ asset_id: string; source_rel_path: string; local_history_tip: number | null }>;
};
type FinalDecision = 'keep' | 'reject';
export type JournalItem = {
  asset_id: string; content_sha256: string; expected_local_review_id: number | null; final_decision: FinalDecision;
};
export type Journal = {
  contract_version: typeof VERSION; taxonomy_version: typeof TAXONOMY; batch_id: string;
  manifest_sha256: string; journal_sha256: string; items: JournalItem[];
};

export function validateLocal(input: unknown, batch: string): LocalManifest {
  const local = fields(input, 'manifest workspace_fingerprint sources local_manifest_sha256');
  const manifest = fields(local.manifest, 'contract_version batch_id taxonomy_version manifest_sha256 rejection_reasons items');
  requireValue(uuid(batch) && manifest.batch_id === batch && manifest.contract_version === VERSION
    && manifest.taxonomy_version === TAXONOMY && sha(local.workspace_fingerprint)
    && Array.isArray(manifest.rejection_reasons) && manifest.rejection_reasons.length === 18
    && Array.isArray(manifest.items) && manifest.items.length <= 500 && Array.isArray(local.sources)
    && local.sources.length === manifest.items.length, 'FAN_CARD_MANIFEST_INVALID');
  requireValue(digest(manifest.rejection_reasons) === taxonomyDigest, 'FAN_CARD_TAXONOMY_INVALID');
  const codes = new Set();
  let order = -1, priorCode = '';
  for (const value of manifest.rejection_reasons) {
    const rule = fields(value, 'reason_code display_name description requires_note sort_order');
    requireValue(typeof rule.reason_code === 'string' && /^[a-z][a-z0-9_]+$/.test(rule.reason_code)
      && !codes.has(rule.reason_code) && rule.reason_code !== 'blurry' && typeof rule.display_name === 'string'
      && typeof rule.description === 'string' && typeof rule.requires_note === 'boolean'
      && Number.isSafeInteger(rule.sort_order)
      && (Number(rule.sort_order) > order || (Number(rule.sort_order) === order && rule.reason_code > priorCode)),
    'FAN_CARD_TAXONOMY_INVALID');
    codes.add(rule.reason_code);
    order = Number(rule.sort_order);
    priorCode = rule.reason_code;
  }
  let previous = '';
  for (const [index, value] of manifest.items.entries()) {
    const item = fields(value, 'asset_id content_sha256 artist_key artist_display_name expected_local_review_id byte_size media_type');
    const source = fields(local.sources[index], 'asset_id source_rel_path local_history_tip');
    requireValue(uuid(item.asset_id) && item.asset_id > previous && source.asset_id === item.asset_id && sha(item.content_sha256)
      && typeof item.artist_key === 'string' && item.artist_key.length <= 160 && slug.test(item.artist_key)
      && (item.artist_display_name === null || (typeof item.artist_display_name === 'string' && item.artist_display_name.length <= 200))
      && item.media_type === 'image/webp' && positive(item.byte_size) && item.byte_size <= MAX_BYTES
      && (item.expected_local_review_id === null || positive(item.expected_local_review_id))
      && (source.local_history_tip === null || positive(source.local_history_tip))
      && typeof source.source_rel_path === 'string' && source.source_rel_path.endsWith('.webp'), 'FAN_CARD_ASSET_INVALID');
    previous = item.asset_id;
  }
  verifySeal(manifest, 'manifest_sha256');
  verifySeal(local, 'local_manifest_sha256');
  return input as LocalManifest;
}

export function validateJournal(input: unknown, manifest: Manifest): Journal {
  const journal = fields(input, 'contract_version batch_id manifest_sha256 taxonomy_version journal_sha256 items');
  for (const key of ['contract_version', 'batch_id', 'manifest_sha256', 'taxonomy_version'] as const) {
    requireValue(journal[key] === manifest[key], 'FAN_CARD_JOURNAL_IDENTITY');
  }
  requireValue(Array.isArray(journal.items) && journal.items.length > 0 && journal.items.length === manifest.items.length,
    'FAN_CARD_JOURNAL_COVERAGE');
  const rules = new Map(manifest.rejection_reasons.map(rule => [rule.reason_code, rule.requires_note]));
  const seen = new Set<string>();
  for (const [index, value] of journal.items.entries()) {
    const item = fields(value, 'asset_id content_sha256 expected_local_review_id final_decision events');
    const expected = manifest.items[index]!;
    requireValue(item.asset_id === expected.asset_id && item.content_sha256 === expected.content_sha256
      && item.expected_local_review_id === expected.expected_local_review_id && Array.isArray(item.events)
      && (item.final_decision === 'keep' || item.final_decision === 'reject'), 'FAN_CARD_JOURNAL_ITEM');
    let timestamp = '';
    const effective: Array<{ id: string; decision: unknown }> = [];
    for (const [index, value] of item.events.entries()) {
      const event = fields(value, 'review_event_id reviewer_id reviewed_at revision decision reason_codes note undo_target_event_id');
      const { review_event_id: id, reviewed_at: at, reason_codes: codes, decision, note } = event;
      requireValue(uuid(id) && uuid(event.reviewer_id) && !seen.has(id) && event.revision === index + 1
        && typeof at === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at)
        && at >= timestamp && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at
        && ['keep', 'reject', 'skip', 'undo'].some(label => label === decision)
        && Array.isArray(codes) && new Set(codes).size === codes.length && Boolean(codes.length) === (decision === 'reject')
        && (note === null || typeof note === 'string') && codes.every(code => typeof code === 'string' && rules.has(code)
          && (!rules.get(code) || (typeof note === 'string' && note.trim()))), 'FAN_CARD_JOURNAL_EVENT');
      timestamp = at;
      seen.add(id);
      if (decision === 'undo') {
        requireValue(effective.length && effective.at(-1)?.id === event.undo_target_event_id, 'FAN_CARD_JOURNAL_UNDO');
        effective.pop();
      } else {
        requireValue(event.undo_target_event_id === null, 'FAN_CARD_JOURNAL_UNDO');
        effective.push({ id, decision });
      }
    }
    requireValue(effective.at(-1)?.decision === item.final_decision, 'FAN_CARD_JOURNAL_DECISION');
  }
  verifySeal(journal, 'journal_sha256');
  return input as Journal;
}
