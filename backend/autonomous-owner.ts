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
import type { Counts, Execution, OperationsPort } from './autonomous.ts';

const execFileAsync = promisify(execFile);
type Prepared = { plan: any };
const fields = ['youtube_id', 'artist_id', 'title', 'release_date', 'view_count', 'first_seen_date', 'last_checked_date', 'duration'];
const queueFields = ['youtube_id', 'artist_id', 'artist_name', 'video_title', 'channel_name', 'published_at', 'view_count',
  'first_seen_date', 'last_checked_date', 'duration', 'source_type', 'review_status'];
const pick = (item: any, keys: string[]) => item && Object.fromEntries(keys.map(key => [key, item[key]]));
const code = (error: unknown) => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
  ? error.code : error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'OPERATIONS_FAILED';
const ownerModule = (config: AgentConfig, name: string) => import(pathToFileURL(path.join(config.importer.checkout, 'scripts/lib', name)).href);

function readEnvVar(filePath: string, key: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const match = fs.readFileSync(filePath, 'utf8').match(new RegExp(`^${key}=(.+)$`, 'm'));
  return match ? match[1]!.trim().replace(/^['"]|['"]$/g, '') : undefined;
}

export function resolveDatabaseUrl(config: AgentConfig, target: Execution['target']): string | undefined {
  let raw: string | undefined;
  if (target === 'production') {
    raw = process.env.PRODUCTION_DATABASE_URL?.trim()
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

  const counts = (effects: any[]): Counts => ({
    created: effects.filter(effect => !effect.before.song && !effect.before.review && effect.after.review).length,
    updated: effects.filter(effect => (effect.before.song || effect.before.review) && !effect.unchanged).length,
  });

  const withDbClient = async <T>(fn: (client: any) => Promise<T>): Promise<T> => {
    const pgMod = await import(pathToFileURL(path.join(config.importer.checkout, 'node_modules/pg/esm/index.mjs')).href);
    const Client = (pgMod.default ?? pgMod).Client;
    const client = new Client({
      connectionString: dbUrl,
      ...(target === 'production' ? { ssl: { rejectUnauthorized: false } } : {}),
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

  const loadDbRecords = async (client: any, videoIds: string[]) => {
    if (videoIds.length === 0) return { songs: [], queue: [] };
    const songRes = await client.query(
      `SELECT youtube_id, artist_id, title, release_date::text AS release_date, view_count,
              first_seen_date::text AS first_seen_date, last_checked_date::text AS last_checked_date
       FROM public.songs WHERE youtube_id = ANY($1::text[])`, [videoIds]);
    const queueRes = await client.query(
      `SELECT youtube_id, artist_id, artist_name, video_title, channel_name, published_at::text AS published_at,
              view_count, first_seen_date::text AS first_seen_date, last_checked_date::text AS last_checked_date,
              source_type, review_status
       FROM public.youtube_song_review_queue WHERE youtube_id = ANY($1::text[])`, [videoIds]);
    const normalize = (row: any) => ({ ...row, view_count: row.view_count === null ? null : Number(row.view_count), duration: null });
    return {
      songs: songRes.rows.map((r: any) => pick(normalize(r), fields)),
      queue: queueRes.rows.map((r: any) => pick(normalize(r), queueFields)),
    };
  };

  return {
    async sync(channel) {
      if (!channel) {
        const response = await operationalSupervisorAdapter(config).launch();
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
    async inspectSync(channel, week) {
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
    async syncStatus(executionId, channel, persistedFiles) {
      if (channel) return (persistedFiles ?? channelSyncFiles.get(executionId)) ? 'complete' : 'failed';
      const { status } = await supervisorAdapter(config).status();
      return status.state === 'completed' && status.lastExecutionId === executionId
        && status.checkpointExecutionId === executionId && status.checkpointStatus === 'complete' ? 'complete'
        : status.state === 'running' ? 'running' : 'failed';
    },
    async prepare({ mode, selection, syncExecutionId, channel, channelSyncFiles: persistedFiles }) {
      const toList = (value?: string | string[]) => Array.isArray(value) ? value : value ? [value] : [];
      const selectedFiles = mode === 'test' ? [...toList(selection?.master), ...toList(selection?.skipped)]
        : channel ? (persistedFiles ?? channelSyncFiles.get(syncExecutionId ?? '') ?? []) : null;
      if (selectedFiles && selectedFiles.length === 0) {
        return { expected: { created: 0, updated: 0 }, payload: null };
      }
      const planner = await ownerModule(config, 'weekly-import-plan.js');
      const sourceRoot = config.sync.checkout;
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
        const expected = counts(built.plan.artists.flatMap((artist: any) => artist.effects));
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
      let created = 0, updated = 0, mismatches = 0;
      const contract = await ownerModule(config, 'song-import-contract.js');
      const allIds = [...new Set<string>(work.plan.artists.flatMap((a: any) => a.videoIds))];
      const { songs, queue } = await withDbClient(client => loadDbRecords(client, allIds));
      const songById = new Map(songs.map((s: any) => [s.youtube_id, s]));
      const queueById = new Map(queue.map((q: any) => [q.youtube_id, q]));
      for (const artist of work.plan.artists) {
        for (const effect of artist.effects) {
          const actualSong = songById.get(effect.youtube_id) ?? null;
          const actualReview = queueById.get(effect.youtube_id) ?? null;
          if (contract.canonical(actualSong) !== contract.canonical(effect.after.song)
            || contract.canonical(actualReview) !== contract.canonical(effect.after.review)) {
            mismatches++;
            continue;
          }
          if (!effect.before.song && !effect.before.review && effect.after.review) created++;
          else if ((effect.before.song || effect.before.review) && !effect.unchanged) updated++;
        }
      }
      requireValue(mismatches === 0, 'READBACK_MISMATCH');
      return { created, updated };
    },
    async record(summary) {
      const { logDirectory } = storagePaths(config);
      fs.mkdirSync(logDirectory, { recursive: true });
      const file = path.join(logDirectory, `autonomous_${summary.mode}_${summary.id}.json`);
      fs.writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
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
