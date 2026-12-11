import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { AgentConfig } from './config.ts';
import { requireValue, storagePaths } from './config.ts';
import { supervisorAdapter, operationalSupervisorAdapter, parseSupervisorLaunch } from './supervisor.ts';
import { isoWeek } from './week.ts';
import { runSupervisorProcess } from './supervisor-process.ts';
import { scopeDirectory, atomicWriteFile } from './checkpoint.ts';
import type { Counts, Execution, OperationsPort } from './autonomous.ts';
import { resolveDatabaseUrl } from './database-target.ts';
export { resolveDatabaseUrl } from './database-target.ts';

const execFileAsync = promisify(execFile);
type Prepared = { plan: any };
const fields = ['youtube_id', 'artist_id', 'title', 'release_date', 'view_count', 'first_seen_date', 'last_checked_date', 'duration'];
const queueFields = ['youtube_id', 'artist_id', 'artist_name', 'video_title', 'channel_name', 'published_at', 'view_count',
  'first_seen_date', 'last_checked_date', 'duration', 'source_type', 'review_status'];
const pick = (item: any, keys: string[]) => item && Object.fromEntries(keys.map(key => [key, item[key]]));
const code = (error: unknown) => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
  ? error.code : error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'OPERATIONS_FAILED';
const ownerModule = (config: AgentConfig, name: string) => import(pathToFileURL(path.join(config.importer.checkout, 'scripts/lib', name)).href);

// PostgreSQL text and the import plan may spell the same instant differently.
// Normalize both sides; retain invalid values so they cannot silently match null.
export function normalizeReviewRecord(row: any) {
  if (!row) return row;
  const publishedAt = row.published_at;
  const instant = typeof publishedAt === 'string' ? Date.parse(publishedAt) : NaN;
  return { ...row, published_at: Number.isFinite(instant) ? new Date(instant).toISOString() : publishedAt };
}

function reviewsMatchForReadback(contract: any, actualReview: any, expectedReview: any): boolean {
  const normActual = normalizeReviewRecord(actualReview);
  const normExpected = normalizeReviewRecord(expectedReview);
  if (contract.canonical(normActual) === contract.canonical(normExpected)) return true;
  if (!normActual || !normExpected) return false;
  if (normExpected.review_status !== 'pending' || !['keep', 'delete'].includes(normActual.review_status)) {
    return false;
  }
  return contract.canonical({ ...normActual, review_status: 'pending' }) === contract.canonical(normExpected);
}

function diffFields(actual: any, expected: any): string[] {
  if (!actual || !expected) return [!actual ? 'missing_in_db' : 'unexpected_in_db'];
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  return [...keys].filter(key => JSON.stringify(actual[key]) !== JSON.stringify(expected[key]));
}

export async function loadDbRecords(client: any, videoIds: string[]) {
  if (videoIds.length === 0) return { songs: [], queue: [] };
  const songRes = await client.query(
    `SELECT youtube_id, artist_id, title, release_date::text AS release_date, view_count,
            first_seen_date::text AS first_seen_date, last_checked_date::text AS last_checked_date, duration
     FROM public.songs WHERE youtube_id = ANY($1::text[])`, [videoIds]);
  const queueRes = await client.query(
    `SELECT youtube_id, artist_id, artist_name, video_title, channel_name, published_at::text AS published_at,
            view_count, first_seen_date::text AS first_seen_date, last_checked_date::text AS last_checked_date,
            duration, source_type, review_status
     FROM public.youtube_song_review_queue WHERE youtube_id = ANY($1::text[])`, [videoIds]);
  const normalizeViews = (row: any) => ({ ...row, view_count: row.view_count === null ? null : Number(row.view_count) });
  return {
    songs: songRes.rows.map((row: any) => pick(normalizeViews(row), fields)),
    queue: queueRes.rows.map((row: any) => pick(normalizeReviewRecord(normalizeViews(row)), queueFields)),
  };
}

function buildChannelMap(artistRows: any[], mapRows: any[]) {
  const byId = new Map(artistRows.map((artist: any) => [artist.id, artist]));
  const channelMap: Record<string, { id: string; name?: string }> = {};
  for (const artist of artistRows) {
    const match = typeof artist?.youtube_channel === 'string' && artist.youtube_channel.match(/\/@([A-Za-z0-9._-]+)/);
    if (match && typeof artist.id === 'string') {
      channelMap[match[1].toLowerCase()] = artist.name ? { id: artist.id, name: artist.name } : { id: artist.id };
    }
  }
  for (const row of mapRows) {
    if (typeof row?.normalized_name === 'string' && typeof row?.artist_id === 'string') {
      const artist = byId.get(row.artist_id);
      channelMap[row.normalized_name] = artist?.name ? { id: row.artist_id, name: artist.name } : { id: row.artist_id };
    }
  }
  return channelMap;
}

export function ownerOperationsPort(config: AgentConfig, options: { target: Execution['target']; databaseUrl?: string }): OperationsPort {
  const target = options.target;
  const dbUrl = options.databaseUrl ?? resolveDatabaseUrl(config, target);
  if (target === 'production') requireValue(dbUrl, 'PRODUCTION_TARGET_NOT_CONFIGURED');
  let prepared: Prepared | null = null;
  const channelSyncFiles = new Map<string, string[]>();
  let runLabel: string | undefined;

  const sourceTypeByVideoId = (plan: any): Map<string, string> | null => {
    const files = plan?.request?.files;
    if (!Array.isArray(files)) return null;
    const map = new Map<string, string>();
    for (const artist of plan.artists ?? []) {
      for (const fileIndex of artist.fileIndexes ?? []) {
        const file = files[fileIndex];
        const sourceType = file?.sourceType ?? file?.source_type;
        if (typeof sourceType !== 'string') continue;
        for (const row of file.rows ?? []) {
          if (typeof row?.youtube_id === 'string' && !map.has(row.youtube_id)) {
            map.set(row.youtube_id, sourceType);
          }
        }
      }
    }
    return map;
  };

  const countsFromPlan = (plan: any, effects: any[]): Counts => {
    const createdEffects = effects.filter(effect => !effect.before.song && !effect.before.review && effect.after.review);
    const updated = effects.filter(effect => (effect.before.song || effect.before.review) && !effect.unchanged).length;
    const sourceMap = sourceTypeByVideoId(plan);
    if (!sourceMap) return { created: createdEffects.length, updated };
    let master = 0;
    let skipped_new = 0;
    for (const effect of createdEffects) {
      const sourceType = sourceMap.get(effect.youtube_id) ?? effect.after?.review?.source_type;
      if (sourceType === 'master') master++;
      else if (sourceType === 'skipped_new') skipped_new++;
    }
    return { created: createdEffects.length, updated, createdBySource: { master, skipped_new } };
  };

  const withDbClient = async <T>(fn: (client: any) => Promise<T>, readOnly = false): Promise<T> => {
    const pgMod = await import(pathToFileURL(path.join(config.importer.checkout, 'node_modules/pg/esm/index.mjs')).href);
    const Client = (pgMod.default ?? pgMod).Client;
    const client = new Client({
      connectionString: dbUrl,
      ...(target === 'production' ? { ssl: { rejectUnauthorized: false } } : {}),
      ...(readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
      connectionTimeoutMillis: 10_000,
    });
    await client.connect();
    try {
      const dbCheck = await client.query('SELECT current_database() AS db');
      requireValue(dbCheck.rows[0]?.db === 'postgres', 'DATABASE_TARGET_MISMATCH');
      return await fn(client);
    } finally {
      await client.end().catch(() => {});
    }
  };

  // Use the supervisor's existing per-batch outcome and file fingerprints. Copy
  // the verified bytes before the sync worker starts its next batch.
  const snapshotBatch = async (batch: string, executionId: string, week: string) => {
    const sourceRoot = config.sync.checkout;
    const manifest = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'sync_logs', executionId, 'completion_manifest.json'), 'utf8'));
    const checkpoint = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'weekly_sync_state', `${week}.json`), 'utf8'));
    const outcome = manifest.batches?.[batch];
    requireValue(manifest.execution_id === executionId && manifest.run_id === week
      && checkpoint.backup?.status === 'complete' && checkpoint.batches?.[batch]?.status === 'complete'
      && outcome?.status === 'complete' && outcome.outcome_known
      && typeof outcome.channels_failed === 'number' && Number.isSafeInteger(outcome.channels_failed) && outcome.channels_failed >= 0
      && Array.isArray(outcome.failed_channels), 'BATCH_SYNC_NOT_COMPLETE');
    const changed = manifest.weekly_changed_files.filter((file: any) => file.origin_batch === batch);
    const planner = await ownerModule(config, 'weekly-import-plan.js');
    const verified = changed.length ? planner.verifySelectedInputs({ sourceRoot,
      filePaths: changed.map((file: any) => path.resolve(sourceRoot, file.path)) }) : null;
    requireValue((checkpoint.run_label ?? undefined) === runLabel, 'SOURCE_RUN_MISMATCH');
    const paths = scopeDirectory(config, { mode: 'normal', target, batch, week, runLabel });
    const syncSourceRoot = path.join(paths.dir, 'inputs', executionId);
    fs.mkdirSync(syncSourceRoot, { recursive: true });
    const files: string[] = [];
    for (const input of verified?.inputs ?? []) {
      const expected = changed.find((file: any) => file.path === input.entry.path);
      requireValue(expected?.sha256 === input.entry.sha256 && expected.byte_size === input.entry.byte_size,
        'CSV_BYTES_CHANGED');
      const destination = path.join(syncSourceRoot, input.entry.path);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, input.bytes);
      files.push(destination);
    }
    atomicWriteFile(path.join(syncSourceRoot, 'batch.json'), `${JSON.stringify({ batch, executionId, week,
      files: verified?.inputs.map((input: any) => input.entry) ?? [] })}\n`);
    return { executionId, channelSyncFiles: files, syncSourceRoot };
  };

  const verifyBatchSnapshot = async (batch: string, executionId: string, syncSourceRoot?: string, files?: string[]) => {
    requireValue(syncSourceRoot && files, 'BATCH_INPUTS_NOT_FOUND');
    const receipt = JSON.parse(fs.readFileSync(path.join(syncSourceRoot, 'batch.json'), 'utf8'));
    requireValue(receipt.batch === batch && receipt.executionId === executionId && receipt.files.length === files.length,
      'BATCH_INPUTS_NOT_FOUND');
    if (files.length) {
      const planner = await ownerModule(config, 'weekly-import-plan.js');
      const verified = planner.verifySelectedInputs({ sourceRoot: syncSourceRoot, filePaths: files });
      requireValue(JSON.stringify(verified.inputs.map((input: any) => input.entry)) === JSON.stringify(receipt.files),
        'CSV_BYTES_CHANGED');
    }
  };

  return {
    selectRun(label) { runLabel = label; },
    async prepareWeekRerun(label) {
      const result = await runSupervisorProcess({ executable: config.sync.executable,
        args: [...config.sync.args, '-B', config.sync.entryPoint, '--prepare-week-rerun-json', label],
        cwd: config.sync.checkout }, 60_000);
      const receipt = result.json as any;
      requireValue(result.diagnostics.outcome === 'closed' && result.diagnostics.exitCode === 0
        && receipt?.schema_version === 1 && receipt.run_label === label && receipt.week === isoWeek()
        && receipt.sync_launched === false && typeof receipt.archive_directory === 'string', 'SOURCE_RERUN_PREPARATION_FAILED');
      return receipt;
    },
    async sync(channel, batch) {
      if (batch) {
        const response = await operationalSupervisorAdapter(config, batch, runLabel).launch();
        const result = parseSupervisorLaunch(response.json, response.diagnostics);
        // Exit 2 can describe a previously failed *other* batch. The selected
        // batch's existing result and manifest decide whether it may proceed.
        requireValue(result.accepted && !result.recoveryRequired && result.executionId && result.week
          && (result.exitCode === 0 || result.exitCode === 2), 'BATCH_SYNC_NOT_COMPLETE');
        return snapshotBatch(batch, result.executionId, result.week);
      }
      if (!channel) {
        const response = await operationalSupervisorAdapter(config, undefined, runLabel).launch();
        const result = parseSupervisorLaunch(response.json, response.diagnostics);
        requireValue(result.accepted && result.state === 'completed' && result.weeklyStatus === 'complete'
          && !result.recoveryRequired && result.executionId, 'SYNC_NOT_COMPLETE');
        return { executionId: result.executionId };
      }
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-channel-sync-'));
      try {
        const channelsFile = path.join(tempDir, 'channels.txt');
        const resultFile = path.join(tempDir, 'result.json');
        const journalDir = path.join(tempDir, 'journal');
        fs.writeFileSync(channelsFile, `${channel}\n`, 'utf8');
        fs.mkdirSync(journalDir);
        await execFileAsync(config.sync.executable, [
          ...config.sync.args, '-B', 'download.py', 'sync',
          '--channels-file', channelsFile, '--result-file', resultFile,
        ], {
          cwd: config.sync.checkout,
          env: { ...process.env, FANRYVAL_SYNC_JOURNAL: journalDir },
          windowsHide: true,
          maxBuffer: 10 * 1024 * 1024,
        });
        const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
        requireValue(result.channels_total === 1 && result.channels_succeeded === 1
          && result.channels_failed === 0 && !result.fatal_system_error, 'CHANNEL_SYNC_FAILED');
        const childComplete = JSON.parse(fs.readFileSync(path.join(journalDir, 'child_complete.json'), 'utf8'));
        requireValue(childComplete.status === 'complete', 'CHANNEL_SYNC_INCOMPLETE');
        const files = new Set<string>();
        for (const name of fs.readdirSync(journalDir)) {
          if (name === 'child_complete.json' || !name.endsWith('.json')) continue;
          const entry = JSON.parse(fs.readFileSync(path.join(journalDir, name), 'utf8'));
          if (entry.status === 'complete' && typeof entry.path === 'string' && fs.existsSync(entry.path)) {
            files.add(entry.path);
          }
        }
        const executionId = `channel_${Date.now()}_${process.pid}`;
        const fileList = [...files];
        channelSyncFiles.set(executionId, fileList);
        return { executionId, channelSyncFiles: fileList };
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    },
    async inspectSync(channel, week, batch) {
      if (channel) return { state: 'ready' };
      const { status } = await supervisorAdapter(config).status();
      if (status.recoveryRequired) {
        return {
          state: 'recovery_required',
          executionId: status.ownerExecutionId ?? status.lastExecutionId,
          week: status.checkpointWeek,
          weeklyStatus: status.checkpointStatus,
        };
      }
      if (batch) {
        requireValue(status.state !== 'running', 'SYNC_STILL_RUNNING');
        return { state: 'ready' };
      }
      if (status.state === 'running') {
        return {
          state: 'running',
          executionId: status.ownerExecutionId,
          week: status.checkpointWeek,
          weeklyStatus: status.checkpointStatus,
        };
      }
      if (status.state === 'completed' && (!week || status.checkpointWeek === week) && status.checkpointStatus === 'complete') {
        return {
          state: 'completed',
          executionId: status.lastExecutionId,
          week: status.checkpointWeek,
          weeklyStatus: status.checkpointStatus,
        };
      }
      return { state: 'ready' };
    },
    async syncStatus(executionId, channel, persistedFiles, batch, syncSourceRoot) {
      if (batch) {
        await verifyBatchSnapshot(batch, executionId, syncSourceRoot, persistedFiles);
        return 'complete';
      }
      if (channel) return (persistedFiles ?? channelSyncFiles.get(executionId)) ? 'complete' : 'failed';
      const { status } = await supervisorAdapter(config).status();
      return status.state === 'completed' && status.lastExecutionId === executionId
        && status.checkpointExecutionId === executionId && status.checkpointStatus === 'complete' ? 'complete'
        : status.state === 'running' ? 'running' : 'failed';
    },
    async prepare({ mode, selection, syncExecutionId, channel, batch, channelSyncFiles: persistedFiles, syncSourceRoot }) {
      // Preserve --skip-sync: use a previously completed weekly sync rather
      // than launching YouTube work when this batch has no saved input copy.
      if (batch && !syncSourceRoot) {
        const { status } = await supervisorAdapter(config).status();
        requireValue(status.state === 'completed' && status.checkpointWeek === isoWeek()
          && status.checkpointStatus === 'complete' && status.checkpointExecutionId, 'SYNC_MANIFEST_NOT_FOUND');
        const saved = await snapshotBatch(batch, status.checkpointExecutionId, status.checkpointWeek);
        syncSourceRoot = saved.syncSourceRoot;
        persistedFiles = saved.channelSyncFiles;
        syncExecutionId = saved.executionId;
      }
      if (batch) await verifyBatchSnapshot(batch, syncExecutionId!, syncSourceRoot, persistedFiles);
      const toList = (value?: string | string[]) => Array.isArray(value) ? value : value ? [value] : [];
      const selectedFiles = mode === 'test' ? [...toList(selection?.master), ...toList(selection?.skipped)]
        : batch ? persistedFiles! : channel ? (persistedFiles ?? channelSyncFiles.get(syncExecutionId ?? '') ?? []) : null;
      if (selectedFiles && selectedFiles.length === 0) {
        return { expected: { created: 0, updated: 0 }, payload: null };
      }
      const planner = await ownerModule(config, 'weekly-import-plan.js');
      const sourceRoot = batch ? syncSourceRoot! : config.sync.checkout;
      let resolvedSyncId = syncExecutionId;
      if (!selectedFiles && !resolvedSyncId) {
        const { status } = await supervisorAdapter(config).status();
        requireValue(
          status.checkpointWeek === isoWeek() && status.checkpointStatus === 'complete' && status.checkpointExecutionId,
          'SYNC_MANIFEST_NOT_FOUND',
        );
        resolvedSyncId = status.checkpointExecutionId;
      }
      const manifestPath = !selectedFiles && resolvedSyncId ? path.join(sourceRoot, 'sync_logs', resolvedSyncId, 'completion_manifest.json') : null;
      const verified = selectedFiles ? planner.verifySelectedInputs({ sourceRoot, filePaths: selectedFiles })
        : planner.verifyWeeklyInputs({ sourceRoot, manifestPath });
      const runId = `auto_${Date.now()}_${process.pid}`;

      return withDbClient(async client => {
        const artistRes = await client.query('SELECT id, name, youtube_channel, slug, unaccented_name FROM public.artists ORDER BY id');
        const mapRes = await client.query('SELECT normalized_name, artist_id FROM public.import_artist_map ORDER BY normalized_name');
        const artistRows = artistRes.rows.map((r: any) => ({ ...r }));
        const context = { artists: artistRows, channelMap: buildChannelMap(artistRows, mapRes.rows) };
        const preparation = await planner.prepareVerifiedInputs(verified, context);
        requireValue(preparation.files.every((file: any) => ['prepared', 'empty'].includes(file.status)), 'CSV_PREPARATION_FAILED');
        const videoIds = [...new Set<string>(preparation.files.flatMap((file: any) => file.rows.map((row: any) => row.youtube_id)))];
        const { songs, queue } = await loadDbRecords(client, videoIds);
        const targetId = '00000000-0000-4000-8000-000000000001';
        const endpoint = target === 'production' ? `https://${new URL(dbUrl!).hostname}` : `http://127.0.0.1:${target === 'local-test' ? 57421 : 54321}`;
        const snapshot = { schemaVersion: 1, targetId, timeZone: 'UTC', artists: context.artists, songs, queue };
        const targetBinding = { targetId, endpoint };
        const built = selectedFiles ? await planner.buildSelectedFilesPlan({ sourceRoot, filePaths: selectedFiles, context,
          target: targetBinding, snapshot, runId, week: isoWeek(), skipArtistConflicts: true })
          : await planner.buildWeeklyPlan({ sourceRoot, manifestPath, context, target: targetBinding, snapshot, runId, skipArtistConflicts: true });
        const expected = countsFromPlan(built.plan, built.plan.artists.flatMap((artist: any) => artist.effects));
        prepared = { plan: built.plan };
        return { expected, payload: prepared };
      });
    },
    async execute(payload, _executionId) {
      if (payload === null) return;
      const work = payload as Prepared;
      requireValue(work && typeof work === 'object' && work.plan && Array.isArray(work.plan.artists), 'INVALID_PREPARED_WORK');
      if (work.plan.artists.every((artist: any) => artist.effects.every((effect: any) => effect.unchanged))) return;
      await withDbClient(async client => {
        await client.query('BEGIN');
        try {
          const adminRes = await client.query('SELECT user_id FROM public.admin_users ORDER BY user_id LIMIT 1');
          requireValue(adminRes.rows[0]?.user_id, 'ADMIN_USER_NOT_FOUND');
          await client.query(
            "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', 'authenticated', true)",
            [adminRes.rows[0].user_id]);
          for (const artist of work.plan.artists) {
            if (artist.changedRows === 0) continue;
            const rows = artist.fileIndexes.flatMap((index: number) => work.plan.request.files[index].rows);
            if (rows.length > 0) {
              await client.query('SELECT public.admin_import_song_csv_rows($1::jsonb)', [JSON.stringify(rows)]);
            }
          }
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK').catch(() => {});
          throw error;
        }
      });
    },
    async readback(payload, _executionId) {
      if (payload === null) return { created: 0, updated: 0 };
      const work = payload as Prepared;
      let mismatches = 0;
      const matchedEffects: any[] = [];
      const mismatchSamples: Array<{ youtube_id: string; songDiffs?: string[]; reviewDiffs?: string[] }> = [];
      const contract = await ownerModule(config, 'song-import-contract.js');
      const allIds = [...new Set<string>(work.plan.artists.flatMap((a: any) => a.videoIds))];
      const { songs, queue } = await withDbClient(client => loadDbRecords(client, allIds), true);
      const songById = new Map(songs.map((s: any) => [s.youtube_id, s]));
      const queueById = new Map(queue.map((q: any) => [q.youtube_id, q]));
      for (const artist of work.plan.artists) {
        for (const effect of artist.effects) {
          // Unchanged effects were not imported; older plans may also have
          // recorded an unknown song duration as null for these rows.
          if (effect.unchanged) continue;
          const actualSong = songById.get(effect.youtube_id) ?? null;
          const actualReview = queueById.get(effect.youtube_id) ?? null;
          const songMatches = contract.canonical(actualSong) === contract.canonical(effect.after.song);
          const reviewMatches = reviewsMatchForReadback(contract, actualReview, effect.after.review);
          if (!songMatches || !reviewMatches) {
            mismatches++;
            if (mismatchSamples.length < 10) {
              mismatchSamples.push({
                youtube_id: effect.youtube_id,
                ...(!songMatches ? { songDiffs: diffFields(actualSong, effect.after.song) } : {}),
                ...(!reviewMatches ? { reviewDiffs: diffFields(normalizeReviewRecord(actualReview), normalizeReviewRecord(effect.after.review)) } : {}),
              });
            }
            continue;
          }
          matchedEffects.push(effect);
        }
      }
      if (mismatches > 0) {
        console.error(`[readback] READBACK_MISMATCH (${mismatches} total): ${JSON.stringify(mismatchSamples)}`);
      }
      requireValue(mismatches === 0, 'READBACK_MISMATCH');
      return countsFromPlan(work.plan, matchedEffects);
    },
    async record(summary) {
      const { logDirectory } = storagePaths(config);
      fs.mkdirSync(logDirectory, { recursive: true });
      const file = path.join(logDirectory, `autonomous_${summary.mode}_${summary.id}.json`);
      fs.writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    },
    async finalizeWeeklySync() {
      // All CP-01 jobs have finished. A full invocation reuses the weekly
      // backup, skips completed batches, and emits the existing global manifest.
      const response = await operationalSupervisorAdapter(config, undefined, runLabel).launch();
      const result = parseSupervisorLaunch(response.json, response.diagnostics);
      requireValue(result.accepted && result.state === 'completed' && result.weeklyStatus === 'complete'
        && !result.recoveryRequired && result.executionId, 'SYNC_NOT_COMPLETE');
      const planner = await ownerModule(config, 'weekly-import-plan.js');
      planner.verifyWeeklyInputs({ sourceRoot: config.sync.checkout,
        manifestPath: path.join(config.sync.checkout, 'sync_logs', result.executionId, 'completion_manifest.json') });
      return result.executionId;
    },
    async notify(summary) {
      process.stderr.write(`${JSON.stringify({ event: 'operations-attention-required', mode: summary.mode,
        target: summary.target, runId: summary.id, status: summary.status, code: summary.code })}\n`);
    },
    isRecoverable(error) {
      return ['SUPERVISOR_STATUS_UNAVAILABLE', 'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED',
        '57P01', '08006', '08001', '55P03'].includes(code(error))
        || error instanceof TypeError
        || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name));
    },
    code,
  };
}
