import { INSPECTION_LIMIT, inspectionShape } from './fan-card-inspection-wire.ts';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWriteFile, acquireScopeLock } from './checkpoint.ts';
import type { Target } from './checkpoint.ts';
import { AgentError, errorCode, isWithin, requireValue, resolvePhysical, storagePaths } from './config.ts';
import type { AgentConfig } from './config.ts';
import { digest } from './marketing-contract.ts';
import { hash, parseWire, positive, sha, uuid, validateJournal, validateLocal } from './fan-card-contract.ts';
import type { Journal, LocalManifest, Manifest, UploadItem } from './fan-card-contract.ts';
import { CutoutWorker, resolveFanCard, runBridge, verifiedBytes } from './fan-card-io.ts';
import type { Locations } from './fan-card-io.ts';
import { reportStage, safeRuntimePath } from './run-report.ts';

export const fanCardOperations = ['upload', 'status', 'finalize', 'preflight', 'history', 'repair-upload'] as const;
type Operation = typeof fanCardOperations[number];
export type FanCardOptions = {
  operation: Operation; target: Target; folder?: string; batchId?: string; assetId?: string;
  dryRun?: boolean; confirmProduction?: boolean; root?: string;
};
type ReviewState = 'uploading' | 'open' | 'sealed' | 'imported' | 'published' | 'cleaned';
type BatchStatus = {
  state: ReviewState; pending: number; keep: number; reject: number; total: number; verified: number; removed: number;
  journal_sha256: string | null; import_sha256: string | null; publish_sha256: string | null; updated_at: string;
};
type State = {
  version: 1; batchId: string; target: Target; binding: string; folder: string;
  localDigest?: string; stage: string; remoteStarted?: boolean; errorCode?: string; errorCount?: number;
  retryAt?: string; startedAt: string; updatedAt: string;
};
type BatchResult = {
  target: Target; batchId: string; reviewUrl: string; elapsedMs: number;
  status: 'checked' | 'dry-run' | 'no-op' | 'completed' | 'partial' | 'failed';
  counts?: { eligible: number; totalBytes: number; skippedReasons: Record<string, number> };
  remote?: BatchStatus | null; checkedAt?: string; checkpoint?: State; retryAt?: string;
  errorCode?: string; errors?: Array<{ asset_id: string; code: string }>; stage?: string; nextCommand?: string[];
  manifestSha256?: string; localManifestSha256?: string; gateway?: string; repair?: object;
};
const lifecycle: ReviewState[] = ['uploading', 'open', 'sealed', 'imported', 'published', 'cleaned'];
const now = () => new Date().toISOString();
const save = (file: string, data: unknown) => atomicWriteFile(file, JSON.stringify(data) + '\n');
const read = (file: string) => fs.existsSync(file) ? parseWire(fs.readFileSync(file, 'utf8')) : undefined;

function batchStatus(data: any, manifest: Manifest): BatchStatus {
  requireValue(data?.batch_id === manifest.batch_id && data.manifest_sha256 === manifest.manifest_sha256
    && lifecycle.includes(data.state) && data.total === manifest.items.length
    && ['pending', 'keep', 'reject', 'verified', 'removed'].every(key =>
      Number.isSafeInteger(data[key]) && data[key] >= 0 && data[key] <= data.total)
    && data.pending + data.keep + data.reject === data.total
    && ['journal_sha256', 'import_sha256', 'publish_sha256'].every((field, index) =>
      lifecycle.indexOf(data.state) >= index + 2 ? sha(data[field]) : data[field] === null)
    && typeof data.updated_at === 'string' && Number.isFinite(Date.parse(data.updated_at)), 'FAN_CARD_BATCH_STATUS');
  return data;
}

function indexItems(result: any, expected: readonly { asset_id: string; content_sha256: string }[]) {
  requireValue(Array.isArray(result?.items) && result.items.length === expected.length, 'FAN_CARD_RECEIPT_COVERAGE');
  const items = new Map<string, any>(result.items.map((item: any) => [item?.asset_id, item]));
  requireValue(items.size === expected.length && expected.every(item => items.get(item.asset_id)?.content_sha256 === item.content_sha256),
    'FAN_CARD_RECEIPT_COVERAGE');
  return items;
}

function checkResultCounts(result: any, counts: string[]) {
  for (const count of counts) {
    requireValue(result[count] === result.items.filter((item: any) => item.result === count).length,
      'FAN_CARD_RECEIPT_COUNT');
  }
}

function checkImport(result: any, journal: Journal) {
  const imported = indexItems(result, journal.items);
  checkResultCounts(result, ['imported', 'already_imported']);
  return journal.items.map(item => {
    const row = imported.get(item.asset_id);
    requireValue(row.decision === item.final_decision && positive(row.local_review_id)
      && ['imported', 'already_imported'].includes(row.result), 'FAN_CARD_IMPORT_RECEIPT');
    return { asset_id: item.asset_id, content_sha256: item.content_sha256, decision: item.final_decision,
      local_review_id: row.local_review_id as number, import_result: row.result as string };
  });
}

function checkOrganized(locations: Locations, local: LocalManifest, imported: ReturnType<typeof checkImport>,
  movement: any, registry: any, journal: Journal) {
  const moved = indexItems(movement, imported);
  const mapped = indexItems(registry, imported);
  checkResultCounts(movement, ['moved', 'already_applied']);
  requireValue(registry.batch?.batch_id === journal.batch_id && registry.batch.manifest_sha256 === journal.manifest_sha256
    && registry.batch.local_manifest_sha256 === local.local_manifest_sha256
    && registry.batch.journal_sha256 === journal.journal_sha256, 'FAN_CARD_REGISTRY_RECEIPT');
  const names = new Set<string>();
  return imported.map((item, index) => {
    const expected = local.manifest.items[index]!;
    const move = moved.get(item.asset_id), row = mapped.get(item.asset_id);
    const zone = item.decision === 'keep' ? 'approved' : 'rejected';
    const filename = typeof move.dest_rel_path === 'string' ? move.dest_rel_path.split('/').at(-1) : undefined;
    requireValue(filename && /^cutout[1-9]\d*\.webp$/.test(filename)
      && move.dest_rel_path === `${zone}/${expected.artist_key}/${filename}` && !names.has(move.dest_rel_path)
      && move.source_rel_path === local.sources[index]!.source_rel_path
      && row.dest_rel_path === move.dest_rel_path && row.current_rel_path === move.dest_rel_path && row.move_state === 'complete'
      && row.decision === item.decision && move.decision === item.decision && row.final_review_id === item.local_review_id
      && move.review_id === item.local_review_id && ['moved', 'already_applied'].includes(move.result), 'FAN_CARD_MOVE_RECEIPT');
    names.add(move.dest_rel_path);
    verifiedBytes(locations.workspace, move.dest_rel_path, expected);
    const { import_result: _, ...identity } = item;
    return { ...identity, movement_result: move.result as string, localPath: move.dest_rel_path as string,
      publicPath: `${expected.artist_key}/${filename}`, expected };
  });
}

function checkPublish(locations: Locations, organized: ReturnType<typeof checkOrganized>, result: any, plan = false) {
  const keeps = organized.filter(item => item.decision === 'keep');
  const published = indexItems(result, keeps);
  requireValue(result.published === (plan ? 0 : result.items.filter((item: any) => item.result === 'published').length)
    && result.already_identical === result.items.filter((item: any) => item.result === 'already_identical').length,
  'FAN_CARD_PUBLISH_COUNT');
  return organized.map(({ localPath, publicPath, expected, ...identity }) => {
    if (identity.decision === 'reject') return { ...identity, publish_result: null, published_sha256: null };
    const item = published.get(identity.asset_id);
    requireValue(item.source_rel_path === localPath && item.dest_rel_path === publicPath
      && ['already_identical', plan ? 'would_publish' : 'published'].includes(item.result)
      && item.dest_sha256 === (item.result === 'would_publish' ? null : identity.content_sha256), 'FAN_CARD_PUBLISH_RECEIPT');
    if (item.result !== 'would_publish') verifiedBytes(locations.destination, publicPath, expected);
    return { ...identity, publish_result: item.result as string, published_sha256: item.dest_sha256 as string };
  });
}

export async function runFanCard(config: AgentConfig, options: FanCardOptions): Promise<BatchResult | { target: Target; executions: State[] }> {
  const { target, operation, dryRun } = options;
  const upload = operation === 'upload' || operation === 'preflight';
  const preview = operation === 'preflight' || (operation === 'upload' && dryRun);
  requireValue(operation === 'history' || (upload ? Boolean(options.folder) : uuid(options.batchId)), upload
    ? 'FAN_CARD_FOLDER_REQUIRED' : 'FAN_CARD_BATCH_REQUIRED');
  requireValue(options.batchId === undefined || uuid(options.batchId), 'FAN_CARD_BATCH_ID');
  requireValue(operation !== 'repair-upload' || uuid(options.assetId), 'FAN_CARD_ASSET_ID');
  const home = safeRuntimePath(storagePaths(config, options.root).stateDirectory, 'fan_card_asset_agent');
  const batches = safeRuntimePath(home, 'batches');
  if (operation === 'history') {
    const dirs = fs.existsSync(batches) ? fs.readdirSync(batches, { withFileTypes: true }) : [];
    const executions = dirs.filter(entry => entry.isDirectory() && uuid(entry.name))
      .map(entry => read(safeRuntimePath(batches, entry.name, 'checkpoint.json')))
      .filter(state => state?.target === target)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 50);
    return { target, executions };
  }
  const mutates = !preview && operation !== 'status';
  requireValue(target !== 'production' || !mutates || options.confirmProduction, 'FAN_CARD_CONFIRM_PRODUCTION');
  const locations = resolveFanCard(config, target);
  const binding = digest([target, locations.workspace, locations.yci, locations.destination, locations.origin, locations.dbIdentity]);
  const batchId = options.batchId ?? randomUUID();
  const dir = safeRuntimePath(batches, batchId);
  const artifact = (name: string) => safeRuntimePath(dir, name);
  const lock = operation === 'status' ? undefined : acquireScopeLock(safeRuntimePath(home, 'locks', batchId + '.lock'), randomUUID());
  const heartbeat = lock && setInterval(() => lock.heartbeat(), 15_000).unref();
  const started = Date.now();
  const attempt = randomUUID();
  const readback = () => ({ target, batchId, reviewUrl: locations.reviewUrl, elapsedMs: Date.now() - started });
  let state: State | undefined;
  const recovery = () => [`fan_card_asset_agent:${operation}`, ...(upload && state ? ['--folder', state.folder] : []),
    '--batch-id', batchId, '--target', target, ...(options.confirmProduction ? ['--confirm-production'] : []),
    ...(options.assetId ? ['--asset-id', options.assetId] : []), ...(dryRun ? ['--dry-run'] : [])];
  const update = (stage: string, extra: Partial<State> = {}) => {
    state = { ...state!, ...extra, stage, updatedAt: now() };
    save(artifact('checkpoint.json'), state);
    reportStage(stage);
  };
  const bridge = async (name: string, command: string, args: string[]) => {
    const result = await runBridge(locations, command, args, artifact(attempt + '-' + name));
    if (command !== 'review-export' && command !== 'review-status') {
      requireValue(result.batch_id === batchId && Array.isArray(result.items), 'FAN_CARD_YCI_BATCH');
    }
    return result;
  };
  try {
    const previous: State | undefined = read(artifact('checkpoint.json'));
    const folder = upload ? path.resolve(locations.workspace, options.folder!) : previous?.folder;
    requireValue(folder && isWithin(locations.workspace, folder), 'FAN_CARD_UNSAFE_FOLDER');
    if (upload) requireValue(resolvePhysical(folder) === folder && fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory(),
      'FAN_CARD_FOLDER_REQUIRED');
    requireValue(!previous || (previous.version === 1 && previous.binding === binding && previous.folder === folder
      && previous.batchId === batchId && previous.target === target), 'FAN_CARD_BATCH_BINDING');
    requireValue(previous || upload, 'FAN_CARD_UNKNOWN_BATCH');
    state = previous ?? { version: 1, binding, batchId, target, folder, stage: 'export', startedAt: now(), updatedAt: now() };
    const worker = () => new CutoutWorker(locations.origin, config, target);
    const localFile = artifact('local-manifest.json');
    const exportFolder = () => bridge('export', 'review-export', ['--folder', folder, '--batch-id', batchId]);
    const archived = read(artifact('export.json'));
    let exported = archived;
    if (!exported && upload) {
      update('export', { errorCode: undefined, errorCount: undefined });
      exported = await exportFolder();
    }
    const local = validateLocal(exported?.local_manifest, batchId);
    const manifest = local.manifest;
    requireValue(digest(exported.upload_manifest) === digest(manifest) && exported.selected === manifest.items.length
      && (!state.localDigest || state.localDigest === local.local_manifest_sha256), 'FAN_CARD_EXPORT_MISMATCH');
    const inspection = exported.inspection == null ? null : inspectionShape(exported.inspection);
    if (inspection) {
      const { metadata_sha256, ...unsigned } = inspection;
      const artistKeys = new Set(manifest.items.map((item) => item.artist_key));
      requireValue(Buffer.byteLength(JSON.stringify(inspection)) <= INSPECTION_LIMIT
        && digest(unsigned) === metadata_sha256 && inspection.batch_id === manifest.batch_id
        && inspection.manifest_sha256 === manifest.manifest_sha256 && inspection.items.length === manifest.items.length
        && inspection.items.every((item, index) => item.asset_id === manifest.items[index]!.asset_id
          && item.content_sha256 === manifest.items[index]!.content_sha256)
        && (inspection.coverage?.artists.every(({ artist_key }) => artistKeys.has(artist_key)) ?? true),
      'FAN_CARD_INSPECTION_MISMATCH');
    }
    if (!archived) {
      save(artifact('export.json'), exported);
      save(localFile, local);
      update('exported', { localDigest: local.local_manifest_sha256 });
    } else if (!fs.existsSync(localFile) && !state.localDigest && upload) {
      save(localFile, local);
      update('exported', { localDigest: local.local_manifest_sha256 });
    }
    requireValue(digest(read(localFile)) === digest(local), 'FAN_CARD_LOCAL_ARCHIVE');
    requireValue(exported.excluded_counts && typeof exported.excluded_counts === 'object' && !Array.isArray(exported.excluded_counts)
      && Object.entries(exported.excluded_counts).every(([key, count]) => /^[a-z][a-z0-9_]{0,80}$/.test(key) && positive(count)),
    'FAN_CARD_EXPORT_COUNTS');
    const counts: NonNullable<BatchResult['counts']> = { eligible: manifest.items.length,
      totalBytes: manifest.items.reduce((total, item) => total + item.byte_size, 0), skippedReasons: exported.excluded_counts };
    const identity = { batch_id: batchId, manifest_sha256: manifest.manifest_sha256 };
    const status = async (client: CutoutWorker) => batchStatus((await client.call('status', identity)).data, manifest);
    if (operation === 'status') {
      try {
        const remote = state.remoteStarted ? await status(worker()) : null;
        return { ...readback(), status: 'checked', checkedAt: now(), checkpoint: state, counts, remote };
      } catch (error) {
        return { ...readback(), status: 'failed', errorCode: errorCode(error), checkedAt: now(), checkpoint: state, counts };
      }
    }
    if (preview || !manifest.items.length) {
      for (const [index, item] of manifest.items.entries()) verifiedBytes(locations.workspace, local.sources[index]!.source_rel_path, item);
      if (operation === 'preflight' && !state.remoteStarted) await worker().checkRoute();
      if (!state.remoteStarted) update('exported', { errorCode: undefined });
      return { ...readback(), status: preview ? 'dry-run' : 'no-op', counts, manifestSha256: manifest.manifest_sha256,
        localManifestSha256: local.local_manifest_sha256, remote: state.remoteStarted ? await status(worker()) : null,
        gateway: operation === 'preflight' ? state.remoteStarted ? 'batch-verified' : 'route-reachable' : 'unchecked' };
    }
    const client = worker();
    if (operation === 'upload') {
      const resume = state.remoteStarted;
      if (!resume) {
        // Precheck all files before admitting the remote batch. The upload checks again immediately before PUT.
        for (const [index, item] of manifest.items.entries()) verifiedBytes(locations.workspace, local.sources[index]!.source_rel_path, item);
      }
      update('upload', { remoteStarted: true, errorCode: undefined, errorCount: undefined });
      const remote = batchStatus((await client.call('create', manifest)).data, manifest);
      if (inspection) {
        const { data } = await client.call('register-inspection', inspection);
        requireValue(data.metadata_sha256 === inspection.metadata_sha256, 'FAN_CARD_INSPECTION_RECEIPT');
      }
      if (remote.state === 'uploading') {
        const errors: Array<{ asset_id: string; code: string }> = [];
        const receiptDir = safeRuntimePath(dir, 'uploads');
        const uploadOne = async (item: UploadItem, index: number) => {
          try {
            const receipt = await client.upload(identity, item, () =>
              verifiedBytes(locations.workspace, local.sources[index]!.source_rel_path, item));
            save(safeRuntimePath(receiptDir, item.asset_id + '.json'), receipt);
          } catch (error) { errors.push({ asset_id: item.asset_id, code: errorCode(error) }); }
        };
        let index = 0;
        await Promise.all(Array.from({ length: Math.min(4, manifest.items.length) }, async () => {
          while (index < manifest.items.length) {
            const next = index++;
            await uploadOne(manifest.items[next]!, next);
          }
        }));
        save(artifact('upload-errors.json'), errors);
        if (errors.length) {
          update('upload', { errorCount: errors.length, errorCode: 'FAN_CARD_UPLOAD_INCOMPLETE' });
          return { ...readback(), status: 'partial', counts, errors,
            nextCommand: recovery() };
        }
        const verified = await status(client);
        requireValue(verified.verified === manifest.items.length, 'FAN_CARD_UPLOAD_INCOMPLETE');
        const activated = batchStatus((await client.call('activate', identity)).data, manifest);
        requireValue(activated.state !== 'uploading' && activated.verified === manifest.items.length, 'FAN_CARD_BATCH_NOT_OPEN');
        update(activated.state);
        return { ...readback(), status: 'completed', counts, remote: activated };
      }
      update(remote.state);
      return { ...readback(), status: 'completed', counts, remote };
    }
    requireValue(state.remoteStarted, 'FAN_CARD_BATCH_NOT_UPLOADED');
    let remote = await status(client);
    if (operation === 'repair-upload') {
      const item = manifest.items.find(item => item.asset_id === options.assetId);
      requireValue(item && remote.state === 'uploading', 'FAN_CARD_REPAIR_NOT_AVAILABLE');
      const repairFile = artifact('repair-' + item.asset_id + '.json');
      const requestId = read(repairFile)?.requestId ?? randomUUID();
      requireValue(uuid(requestId), 'FAN_CARD_REPAIR_ID');
      save(repairFile, { requestId });
      const { data } = await client.call('repair-upload', { ...identity, asset_id: item.asset_id,
        content_sha256: item.content_sha256, request_id: requestId });
      requireValue(data.status === 'ready' || (data.status === 'waiting' && Number.isFinite(Date.parse(data.retry_at))),
        'FAN_CARD_REPAIR_RECEIPT');
      return { ...readback(), status: data.status === 'ready' ? 'completed' : 'partial', repair: data,
        ...(data.status === 'waiting' ? { nextCommand: recovery() } : {}) };
    }
    if (remote.state === 'uploading' || remote.pending || remote.keep + remote.reject !== manifest.items.length) {
      update(state.stage, { errorCode: 'FAN_CARD_REVIEW_INCOMPLETE' });
      return { ...readback(), status: 'partial', errorCode: 'FAN_CARD_REVIEW_INCOMPLETE', remote, nextCommand: recovery() };
    }

    const journalFile = artifact('journal.json');
    const journalEnvelope = artifact('journal-response.json');
    update('seal', { errorCode: undefined, retryAt: undefined });
    if (remote.state === 'open') {
      const current = validateLocal((await exportFolder()).local_manifest, batchId);
      const candidates = new Map(current.manifest.items.map((item, index) =>
        [item.asset_id, digest([item, current.sources[index]])]));
      requireValue(current.workspace_fingerprint === local.workspace_fingerprint
        && digest(current.manifest.rejection_reasons) === digest(manifest.rejection_reasons)
        && manifest.items.every((item, index) => candidates.get(item.asset_id) === digest([item, local.sources[index]])),
      'FAN_CARD_WORKSPACE_CHANGED');
      for (const [index, item] of manifest.items.entries()) verifiedBytes(locations.workspace, local.sources[index]!.source_rel_path, item);
      const sealed = validateJournal((await client.call('seal', identity)).data, manifest);
      remote = await status(client);
      requireValue(remote.journal_sha256 === sealed.journal_sha256, 'FAN_CARD_JOURNAL_READBACK');
    }
    if (!fs.existsSync(journalEnvelope)) {
      const response = await client.call('journal', identity);
      requireValue(validateJournal(response.data, manifest).journal_sha256 === remote.journal_sha256, 'FAN_CARD_JOURNAL_READBACK');
      atomicWriteFile(journalEnvelope, response.raw);
    }
    const journal = validateJournal(read(journalEnvelope)?.data, manifest);
    requireValue(journal.journal_sha256 === remote.journal_sha256
      && journal.items.filter(item => item.final_decision === 'keep').length === remote.keep, 'FAN_CARD_JOURNAL_READBACK');
    if (!fs.existsSync(journalFile)) save(journalFile, journal);
    requireValue(digest(read(journalFile)) === digest(journal), 'FAN_CARD_JOURNAL_ARCHIVE');
    const seal = { ...identity, journal_sha256: journal.journal_sha256 };

    const importFile = artifact('import-evidence.json');
    const movementFile = artifact('movement-evidence.json');
    const publishFile = artifact('publish-evidence.json');
    const importArgs = ['--manifest', localFile, '--journal', journalFile];
    const destArgs = ['--batch-id', batchId, '--dest', locations.destination];
    const planMutation = async (label: string, command: string, args: string[], validate: (result: any) => unknown) => {
      const planFile = artifact(label + '-plan.json');
      const saved = read(planFile);
      const plan = saved ?? await bridge(label + '-plan', command, [...args, '--dry-run']);
      requireValue(plan?.operation === command && plan.status === 'dry_run' && plan.batch_id === batchId && plan.dry_run,
        'FAN_CARD_PLAN_RECEIPT');
      validate(plan);
      if (!saved) save(planFile, plan);
    };
    update('import');
    requireValue(!remote.import_sha256 || fs.existsSync(importFile), 'FAN_CARD_IMPORT_ARCHIVE_MISSING');
    let importResult = read(importFile);
    if (!importResult) {
      await planMutation('import', 'review-import', importArgs, result => {
        const rows = indexItems(result, journal.items);
        requireValue(journal.items.every(item => {
          const row = rows.get(item.asset_id);
          return row.decision === item.final_decision && ['would_import', 'already_imported'].includes(row.result);
        }), 'FAN_CARD_IMPORT_PLAN');
      });
      importResult = await bridge('import', 'review-import', [...importArgs, '--apply', '--resume']);
      checkImport(importResult, journal);
      atomicWriteFile(importFile, fs.readFileSync(artifact(attempt + '-import.stdout.json'), 'utf8'));
    }
    const imported = checkImport(importResult, journal);
    update('organize');
    requireValue(!remote.publish_sha256 || (fs.existsSync(movementFile) && fs.existsSync(publishFile)), 'FAN_CARD_PUBLISH_ARCHIVE_MISSING');
    const registry = (label: string) => bridge('registry-' + label, 'review-status', ['--batch-id', batchId]);
    // YCI's apply dry-run requires no orphaned lock. Authorized --resume does its own fenced recovery.
    let movement = read(movementFile);
    if (!movement) {
      movement = await bridge('movement', 'review-apply', [...destArgs, '--apply', '--resume']);
      checkOrganized(locations, local, imported, movement, await registry('move'), journal);
      atomicWriteFile(movementFile, fs.readFileSync(artifact(attempt + '-movement.stdout.json'), 'utf8'));
    }
    let organized = checkOrganized(locations, local, imported, movement, await registry('before-publish'), journal);
    update('publish');
    let publication = read(publishFile);
    if (!publication) {
      await planMutation('publish', 'publish', destArgs, result => checkPublish(locations, organized, result, true));
      publication = await bridge('publish', 'publish', [...destArgs, '--apply', '--resume']);
      checkPublish(locations, organized, publication);
      atomicWriteFile(publishFile, fs.readFileSync(artifact(attempt + '-publish.stdout.json'), 'utf8'));
    }
    organized = checkOrganized(locations, local, imported, movement, await registry('before-cleanup'), journal);
    const published = checkPublish(locations, organized, publication);

    update('acknowledge');
    const archive = fs.readFileSync(importFile);
    const publicationBytes = fs.readFileSync(publishFile);
    const movementBytes = fs.readFileSync(movementFile);
    const evidence = { journal_sha256: journal.journal_sha256, movement_sha256: hash(movementBytes),
      publication_sha256: hash(publicationBytes) };
    const ledger = artifact('publish-evidence-index.json');
    const ledgerValue = JSON.stringify(evidence) + '\n';
    if (!fs.existsSync(ledger)) atomicWriteFile(ledger, ledgerValue);
    requireValue(fs.readFileSync(ledger, 'utf8') === ledgerValue
      && digest(parseWire(archive.toString('utf8'))) === digest(importResult)
      && digest(parseWire(movementBytes.toString('utf8'))) === digest(movement)
      && digest(parseWire(publicationBytes.toString('utf8'))) === digest(publication)
      && digest(read(journalFile)) === digest(journal), 'FAN_CARD_EVIDENCE_CHANGED');
    const acknowledge = async (kind: 'import' | 'publish', body: object, existing: string | null) => {
      const file = artifact(kind + '-receipt.json');
      if (!fs.existsSync(file)) {
        requireValue(!existing, 'FAN_CARD_ACK_ARCHIVE_MISSING');
        save(file, body);
      }
      const archived = read(file);
      const receiptSha = digest(archived);
      requireValue(receiptSha === digest(body) && (!existing || existing === receiptSha), 'FAN_CARD_ACK_ARCHIVE_MISMATCH');
      if (!existing) {
        const { data } = await client.call('record-' + kind, archived);
        requireValue(data.receipt_sha256 === receiptSha, 'FAN_CARD_ACK_RECEIPT');
      }
      return receiptSha;
    };
    const importSha = await acknowledge('import', { ...seal, evidence_sha256: hash(archive), items: imported }, remote.import_sha256);
    const publishSha = await acknowledge('publish', { ...seal, evidence_sha256: hash(ledgerValue), items: published }, remote.publish_sha256);
    remote = await status(client);
    requireValue(remote.import_sha256 === importSha && remote.publish_sha256 === publishSha, 'FAN_CARD_ACK_READBACK');
    update('cleanup');
    for (let page = 0; remote.state !== 'cleaned' && page < Math.ceil(manifest.items.length / 12) + 2; page++) {
      const { data } = await client.call('cleanup', seal);
      const verified = await status(client);
      requireValue(verified.state === 'cleaned' || (verified.state === 'published' && verified.removed >= remote.removed),
        'FAN_CARD_CLEANUP_READBACK');
      remote = verified;
      if (remote.state !== 'cleaned' && data.retry_at) {
        requireValue(Number.isFinite(Date.parse(data.retry_at)), 'FAN_CARD_CLEANUP_RECEIPT');
        update('cleanup', { retryAt: data.retry_at });
        return { ...readback(), status: 'partial', retryAt: data.retry_at, remote, nextCommand: recovery() };
      }
    }
    requireValue(remote.state === 'cleaned' && remote.removed === manifest.items.length
      && remote.import_sha256 === importSha && remote.publish_sha256 === publishSha, 'FAN_CARD_CLEANUP_INCOMPLETE');
    update('cleaned', { retryAt: undefined });
    return { ...readback(), status: 'completed', remote };
  } catch (error) {
    if (state && operation !== 'status') {
      const code = errorCode(error);
      update(state.stage, { errorCode: code });
      return { ...readback(), status: 'failed', errorCode: code, stage: state.stage, nextCommand: recovery() };
    }
    throw error instanceof AgentError ? error : new AgentError(errorCode(error));
  } finally {
    clearInterval(heartbeat);
    lock?.release();
  }
}
