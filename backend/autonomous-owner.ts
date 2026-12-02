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
import type { Counts, Execution, OperationsPort, Selection, Summary } from './autonomous.ts';

const execFileAsync = promisify(execFile);
type Prepared = { plan: any; staging: any; markdown: string; adapter: any; store: any; week: string; runId: string; historyName: string };
const fields = ['youtube_id', 'artist_id', 'title', 'release_date', 'view_count', 'first_seen_date', 'last_checked_date'];
const queueFields = ['youtube_id', 'artist_id', 'artist_name', 'video_title', 'channel_name', 'published_at', 'view_count',
  'first_seen_date', 'last_checked_date', 'source_type', 'review_status'];
const pick = (item: any, keys: string[]) => item && Object.fromEntries(keys.map(key => [key, item[key]]));
const code = (error: unknown) => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
  ? error.code : error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'OPERATIONS_FAILED';
const ownerModule = (config: AgentConfig, name: string) => import(pathToFileURL(path.join(config.importer.checkout, 'scripts/lib', name)).href);

export function ownerOperationsPort(config: AgentConfig, options: { target: Execution['target'];
  apiKey: string; email: string; password: string; productionPinPath?: string; productionOrigin?: string }): OperationsPort {
  const target = options.target;
  const pinName = target === 'local-test' ? 'test-pin.json' : target === 'local' ? 'primary-pin.json' : null;
  if (target === 'production') requireValue(options.productionPinPath && path.isAbsolute(options.productionPinPath)
    && options.productionOrigin && new URL(options.productionOrigin).protocol === 'https:', 'PRODUCTION_TARGET_NOT_CONFIGURED');
  requireValue(options.apiKey && options.email && options.password, 'OPERATOR_CREDENTIALS_REQUIRED');
  let prepared: Prepared | null = null;
  const channelSyncFiles = new Map<string, string[]>();
  const runtime = async () => ownerModule(config, 'guarded-import-runtime.js');
  const auth = async (origin: string) => {
    const response = await fetch(`${origin}/auth/v1/token?grant_type=password`, { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(10_000), headers: { apikey: options.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: options.email, password: options.password }) });
    requireValue(response.ok && !response.redirected, 'OPERATOR_SIGN_IN_FAILED');
    const session = (await response.json()) as { user?: { id?: string }; access_token?: string };
    requireValue(session.user?.id && session.access_token, 'INVALID_OPERATOR_SESSION');
    return { userId: session.user.id, accessToken: session.access_token, apiKey: options.apiKey };
  };
  const restPages = async (origin: string, accessToken: string, query: string, unavailableCode: string, invalidCode: string) => {
    const rows: any[] = [];
    for (let offset = 0; ; offset += 1000) {
      const response = await fetch(`${origin}/rest/v1/${query}&limit=1000&offset=${offset}`,
        { redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { apikey: options.apiKey, Authorization: `Bearer ${accessToken}` } });
      requireValue(response.ok && !response.redirected, unavailableCode);
      const page = await response.json();
      requireValue(Array.isArray(page) && page.length <= 1000, invalidCode);
      rows.push(...page);
      if (page.length < 1000) return rows;
      requireValue(rows.length < 100_000, 'ARTIST_CONTEXT_TOO_LARGE');
    }
  };
  const loadContext = async (origin: string, accessToken: string) => {
    const artistRows = await restPages(origin, accessToken,
      'artists?select=id,name,youtube_channel,slug,unaccented_name&order=id',
      'ARTIST_CONTEXT_UNAVAILABLE', 'INVALID_ARTIST_CONTEXT');
    const byId = new Map(artistRows.map((artist: any) => [artist.id, artist]));
    const mapRows = await restPages(origin, accessToken,
      'import_artist_map?select=normalized_name,artist_id&order=normalized_name',
      'ARTIST_CONTEXT_UNAVAILABLE', 'INVALID_ARTIST_CONTEXT');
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
    return { artists: artistRows, channelMap };
  };
  const counts = (effects: any[]): Counts => ({
    created: effects.filter(effect => !effect.before.song && !effect.before.review && effect.after.review).length,
    updated: effects.filter(effect => (effect.before.song || effect.before.review) && !effect.unchanged).length,
  });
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
        channelSyncFiles.set(executionId, [...files]);
        return { executionId };
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    },
    async syncStatus(executionId, channel) {
      if (channel) return channelSyncFiles.has(executionId) ? 'complete' : 'failed';
      const { status } = await supervisorAdapter(config).status();
      return status.state === 'completed' && status.lastExecutionId === executionId
        && status.checkpointExecutionId === executionId && status.checkpointStatus === 'complete' ? 'complete'
        : status.state === 'running' ? 'running' : 'failed';
    },
    async prepare({ mode, selection, syncExecutionId, channel }) {
      const toList = (value?: string | string[]) => Array.isArray(value) ? value : value ? [value] : [];
      const selectedFiles = mode === 'test' ? [...toList(selection?.master), ...toList(selection?.skipped)]
        : channel ? (channelSyncFiles.get(syncExecutionId ?? '') ?? []) : null;
      if (selectedFiles && selectedFiles.length === 0) {
        return { expected: { created: 0, updated: 0 }, payload: null };
      }
      const guarded = await runtime();
      const pinPath = target === 'production' ? options.productionPinPath! : path.join(guarded.localImportRuntimeRoot, pinName!);
      const pin = guarded.loadProtectedImportPin(pinPath);
      if (target === 'production') requireValue(pin.origin === options.productionOrigin, 'PRODUCTION_TARGET_MISMATCH');
      const operator = await auth(pin.origin);
      const adapter = guarded.createGuardedImportAdapter({ pinPath, mode: 'runtime',
        allowProduction: target === 'production', authProvider: async () => operator });
      const context = await loadContext(pin.origin, operator.accessToken);
      const planner = await ownerModule(config, 'weekly-import-plan.js');
      const sourceRoot = config.sync.checkout;
      const manifestPath = !selectedFiles && syncExecutionId ? path.join(sourceRoot, 'sync_logs', syncExecutionId, 'completion_manifest.json') : null;
      const verified = selectedFiles ? planner.verifySelectedInputs({ sourceRoot, filePaths: selectedFiles })
        : planner.verifyWeeklyInputs({ sourceRoot, manifestPath });
      const preparation = await planner.prepareVerifiedInputs(verified, context);
      requireValue(preparation.files.every((file: any) => ['prepared', 'empty'].includes(file.status)), 'CSV_PREPARATION_FAILED');
      const byArtist = new Map<string, Set<string>>();
      for (const file of preparation.files) for (const row of file.rows) {
        if (!byArtist.has(row.artist_id)) byArtist.set(row.artist_id, new Set());
        byArtist.get(row.artist_id)!.add(row.youtube_id);
      }
      const songs: any[] = [], queue: any[] = [];
      for (const [artistId, videoIds] of byArtist) {
        const result = await adapter.preview({ artistId, videoIds: [...videoIds] });
        requireValue(result.callerId === operator.userId, 'OPERATOR_CHANGED');
        for (const record of result.state.records) {
          if (record.song) songs.push(pick(record.song, fields));
          if (record.review) queue.push(pick(record.review, queueFields));
        }
      }
      const snapshot = { schemaVersion: 1, targetId: pin.deploymentId, timeZone: 'UTC', artists: context.artists, songs, queue };
      const targetBinding = { targetId: pin.deploymentId, endpoint: pin.origin };
      const runId = `auto_${Date.now()}_${process.pid}`;
      const built = selectedFiles ? await planner.buildSelectedFilesPlan({ sourceRoot, filePaths: selectedFiles, context,
        target: targetBinding, snapshot, runId, week: isoWeek(), skipArtistConflicts: true })
        : await planner.buildWeeklyPlan({ sourceRoot, manifestPath, context, target: targetBinding, snapshot, runId, skipArtistConflicts: true });
      const bound = await guarded.bindWeeklyPlanForGuard(built.plan, adapter);
      const expected = counts(bound.artists.flatMap((artist: any) => artist.effects));
      const historyName = mode === 'test' || target === 'local-test' ? 'import_history_test'
        : channel ? 'import_history_channel' : 'import_history';
      prepared = { plan: bound, staging: built.staging, markdown: planner.reviewMarkdown(bound), adapter,
        store: await ownerModule(config, 'import-local-store.js'), week: bound.week, runId, historyName };
      return { expected, payload: prepared };
    },
    async execute(payload, _executionId) {
      if (payload === null) return;
      const work = payload as Prepared;
      requireValue(prepared === work, 'INVALID_PREPARED_WORK');
      if (work.plan.artists.every((artist: any) => artist.effects.every((effect: any) => effect.unchanged))) return;
      const guarded = await runtime();
      const history = path.join(guarded.localImportRuntimeRoot, work.historyName);
      if (!fs.existsSync(history)) work.store.initializeHistory(history);
      const approval = await ownerModule(config, 'weekly-import-approval.js');
      await work.store.withHistory(history, async (store: any) => {
        store.create(work.plan, work.markdown, work.staging);
        await approval.approveWeeklyPlan(store, work.week, work.runId, { confirm: ({ phrase }: any) => phrase });
        const result = await guarded.runGuardedWeeklyPlan(store, work.week, work.runId, work.adapter);
        requireValue(['completed-verified', 'no-op-reviewed'].includes(result.status), 'IMPORT_UNRESOLVED');
      });
    },
    async readback(payload, _executionId) {
      if (payload === null) return { created: 0, updated: 0 };
      const work = payload as Prepared;
      let created = 0, updated = 0;
      let mismatches = 0;
      const contract = await ownerModule(config, 'song-import-contract.js');
      for (const artist of work.plan.artists) {
        const response = await work.adapter.preview({ artistId: artist.artistId, videoIds: artist.videoIds });
        const records = new Map(response.state.records.map((record: any) => [record.youtube_id, record]));
        for (const effect of artist.effects) {
          const actual: any = records.get(effect.youtube_id);
          if (!actual || contract.canonical(pick(actual.song, fields)) !== contract.canonical(effect.after.song)
            || contract.canonical(pick(actual.review, queueFields)) !== contract.canonical(effect.after.review)) {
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
      return ['ARTIST_CONTEXT_UNAVAILABLE', 'SUPERVISOR_STATUS_UNAVAILABLE'].includes(code(error))
        || error instanceof TypeError
        || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name));
    },
    code,
  };
}
