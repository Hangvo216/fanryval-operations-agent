import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { validateConfig } from '../backend/config.ts';
import { executeMovementAgent, createDefaultMovementPort } from '../backend/movement-agent.ts';

const MOVEMENT_REPO = 'A:/CODING/music-history-youtube-channel-import';
const PYTHON_EXE = process.platform === 'win32' ? 'C:/Windows/py.exe' : 'python3';
const PYTHON_ARGS = process.platform === 'win32' ? ['-3'] : [];

function hasRealMovementRepo(): boolean {
  return fs.existsSync(path.join(MOVEMENT_REPO, 'verified_movement.py')) && fs.existsSync(PYTHON_EXE);
}

test('integration: orchestrates fixture exporter with real verified_movement.py including backup recovery and conflict protection', async t => {
  if (!hasRealMovementRepo()) {
    t.skip('music-history-youtube-channel-import checkout or Python runtime unavailable');
    return;
  }

  // Verify Python runtime works before running subprocess integration.
  try {
    execFileSync(PYTHON_EXE, [...PYTHON_ARGS, '--version'], { windowsHide: true, timeout: 5000 });
  } catch {
    t.skip('Python runtime unavailable');
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-move-int-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const agentRoot = path.join(dir, 'agent');
  const exportCheckout = path.join(dir, 'music-history-fixture');
  const musicRoot = path.join(dir, 'music-fixture');
  const masterDir = path.join(musicRoot, 'master_done', 'done');
  const skippedDir = path.join(musicRoot, 'update_logs', 'skipped_new');
  const backupDir = path.join(musicRoot, 'backups');

  for (const d of [
    path.join(agentRoot, 'runtime'),
    path.join(exportCheckout, '.git'),
    path.join(exportCheckout, 'scripts'),
    masterDir,
    skippedDir,
    backupDir,
  ]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const header = 'video id,video title,youtube link,view count,upload date,first seen date,last checked date,release backfill,status,duration\n';
  fs.writeFileSync(
    path.join(skippedDir, 'testch_skipped_new.csv'),
    header +
      'yt_to_master,Move To Master Song,https://www.youtube.com/watch?v=yt_to_master,100,2026-12-01,2026-12-01,2026-12-02,done,pending,180\n' +
      'yt_conflict,Conflict Song,https://www.youtube.com/watch?v=yt_conflict,100,2026-12-01,2026-12-01,2026-12-02,done,pending,190\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(masterDir, 'testch_music_videos_master.csv'),
    header +
      'yt_to_skipped,Move To Skipped Song,https://www.youtube.com/watch?v=yt_to_skipped,200,2026-12-01,2026-12-01,2026-12-02,done,done,210\n',
    'utf8',
  );
  // Historical backup record for yt_from_backup (missing from active skipped_new & master)
  fs.writeFileSync(
    path.join(backupDir, 'testch_skipped_new_backup_20261201_120000.csv'),
    header +
      'yt_from_backup,Recovered From Backup Song,https://www.youtube.com/watch?v=yt_from_backup,50,2026-11-30,2026-11-30,2026-12-01,done,pending,200\n',
    'utf8',
  );

  // Fixture Node exporter matching export-master-skipped-new.js CLI contract
  fs.writeFileSync(path.join(exportCheckout, 'package.json'), '{"type":"module"}\n', 'utf8');
  const fixtureExporter = path.join(exportCheckout, 'scripts', 'export-master-skipped-new.js');
  fs.writeFileSync(
    fixtureExporter,
    `import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
const args = process.argv.slice(2);
const val = k => args[args.indexOf(k) + 1];
const outDir = val('--out-dir');
const executionId = val('--execution-id');
const ts = val('--timestamp');
fs.mkdirSync(outDir, { recursive: true });
const write = (name, rows) => {
  const p = path.join(outDir, ts + '_' + name);
  const body = 'id,youtube_channel,youtube_id\\n' + rows.map(r => r.join(',')).join('\\n') + '\\n';
  fs.writeFileSync(p, body, 'utf8');
  return { p, sha: createHash('sha256').update(body).digest('hex'), count: rows.length };
};
const m = write('move_to_master.csv', [
  ['exp-a1', 'testch', 'yt_to_master'],
  ['exp-a2', 'testch', 'yt_from_backup'],
  ['exp-ac', 'testch', 'yt_conflict'],
]);
const s = write('move_to_skipped_new.csv', [
  ['exp-b1', 'testch', 'yt_to_skipped'],
  ['exp-bc', 'testch', 'yt_conflict'],
]);
process.stdout.write(JSON.stringify({
  executionId,
  timestampPrefix: ts,
  workflow: 'both',
  target: 'local',
  dryRun: false,
  resume: false,
  status: 'completed',
  results: [
    { executionId, workflow: 'master', csvPath: m.p, csvChecksum: m.sha, pendingCount: m.count, exportedCount: m.count, wouldExportCount: m.count, acknowledgedCount: m.count, invalidCount: 0, errors: [], status: 'completed' },
    { executionId, workflow: 'skipped_new', csvPath: s.p, csvChecksum: s.sha, pendingCount: s.count, exportedCount: s.count, wouldExportCount: s.count, acknowledgedCount: s.count, invalidCount: 0, errors: [], status: 'completed' },
  ],
}));
`,
    'utf8',
  );

  const config = validateConfig({
    schemaVersion: 1,
    sync: { checkout: MOVEMENT_REPO, executable: PYTHON_EXE, args: PYTHON_ARGS, entryPoint: 'weekly_sync.py' },
    importer: {
      checkout: exportCheckout,
      executable: process.execPath,
      args: [],
      prepareEntryPoint: 'scripts/prepare-song-csv.js',
      reviewEntryPoint: 'scripts/weekly-import-review.js',
    },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 14791 },
    scheduling: { enabled: false },
    movement: {
      exportCheckout,
      movementCheckout: MOVEMENT_REPO,
      musicRoot,
      subprocessTimeoutMs: 60_000,
    },
  });

  const basePort = createDefaultMovementPort(config);
  const report = await executeMovementAgent({
    config,
    root: agentRoot,
    now: new Date(2026, 11, 2, 17, 0, 0),
    port: {
      ...basePort,
      // Isolate integration test from any host weekly_sync supervisor state on the real repo.
      async inspectWeeklySync() { return { blocked: false, reason: null }; },
    },
  });

  assert.equal(report.status, 'PARTIALLY_COMPLETED');
  assert.equal(report.workflows.workflow_a.successfullyMoved, 1);
  assert.equal(report.workflows.workflow_a.recoveredFromBackup, 1);
  assert.equal(report.workflows.workflow_a.conflictingRecords, 1);
  assert.equal(report.workflows.workflow_b.successfullyMoved, 1);
  assert.equal(report.workflows.workflow_b.conflictingRecords, 1);
  assert.equal(report.overall.totalVerifiedSuccessful, 3);
  assert.equal(report.overall.totalUnresolved, 2);

  // Verify real CSV mutations occurred as expected and yt_conflict was NOT moved!
  const masterContent = fs.readFileSync(path.join(masterDir, 'testch_music_videos_master.csv'), 'utf8');
  const skippedContent = fs.readFileSync(path.join(skippedDir, 'testch_skipped_new.csv'), 'utf8');
  assert.match(masterContent, /yt_to_master/);
  assert.match(masterContent, /yt_from_backup/);
  assert.doesNotMatch(masterContent, /yt_to_skipped/);
  assert.doesNotMatch(masterContent, /yt_conflict/);
  assert.match(skippedContent, /yt_to_skipped/);
  assert.match(skippedContent, /yt_conflict/);
  assert.doesNotMatch(skippedContent, /yt_to_master/);
});
