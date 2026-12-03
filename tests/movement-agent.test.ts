import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { acquireScopeLock } from '../backend/checkpoint.ts';
import { main } from '../backend/cli.ts';
import type { AgentConfig } from '../backend/config.ts';
import { validateConfig } from '../backend/config.ts';
import {
  executeMovementAgent,
  getMovementHistory,
  getMovementStatus,
  getMovementSummary,
} from '../backend/movement-agent.ts';
import type {
  ExportInvocationInput,
  MovementInvocationInput,
  MovementSubprocessPort,
} from '../backend/movement-agent.ts';
import type { ExportRecord, SubprocessMovementReport } from '../backend/movement-types.ts';

function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

function makeFixture(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanryval-move-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const root = path.join(dir, 'agent');
  const sync = path.join(dir, 'sync');
  const importer = path.join(dir, 'importer');
  fs.mkdirSync(path.join(root, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(sync, '.git'), { recursive: true });
  fs.mkdirSync(path.join(sync, 'music'), { recursive: true });
  fs.mkdirSync(path.join(importer, '.git'), { recursive: true });
  fs.mkdirSync(path.join(importer, 'scripts'), { recursive: true });

  const python = path.join(dir, process.platform === 'win32' ? 'py.exe' : 'python');
  fs.writeFileSync(python, 'fixture');
  fs.writeFileSync(path.join(sync, 'weekly_sync.py'), 'fixture');
  fs.writeFileSync(path.join(sync, 'sync_provenance.py'), 'fixture');
  fs.writeFileSync(path.join(sync, 'verified_movement.py'), 'fixture');
  fs.writeFileSync(path.join(importer, 'scripts', 'prepare-song-csv.js'), 'fixture');
  fs.writeFileSync(path.join(importer, 'scripts', 'weekly-import-review.js'), 'fixture');
  fs.writeFileSync(path.join(importer, 'scripts', 'export-master-skipped-new.js'), 'fixture');

  const config = validateConfig({
    schemaVersion: 1,
    sync: { checkout: sync, executable: python, args: ['-3'], entryPoint: 'weekly_sync.py' },
    importer: {
      checkout: importer,
      executable: process.execPath,
      args: [],
      prepareEntryPoint: 'scripts/prepare-song-csv.js',
      reviewEntryPoint: 'scripts/weekly-import-review.js',
    },
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
    server: { port: 14790 },
    scheduling: { enabled: false },
    movement: {
      subprocessTimeoutMs: 10_000,
      maxRetries: 2,
      retryDelayMs: 5,
      lockStaleMs: 60_000,
    },
  });

  return { dir, root, sync, importer, config };
}

function writeExportCsv(filePath: string, rows: ExportRecord[]): string {
  const lines = ['id,youtube_channel,youtube_id', ...rows.map(r => `${r.id},${r.youtube_channel},${r.youtube_id}`)];
  const content = `${lines.join('\n')}\n`;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
  return sha256(content);
}

function parseCsvRows(filePath: string): { sha256: string; rows: ExportRecord[] } {
  const bytes = fs.readFileSync(filePath);
  const lines = bytes.toString('utf8').trim().split('\n').slice(1);
  return {
    sha256: sha256(bytes),
    rows: lines.filter(Boolean).map(line => {
      const [id = '', youtube_channel = '', youtube_id = ''] = line.split(',');
      return { id, youtube_channel, youtube_id };
    }),
  };
}

function writeAttemptReport(params: {
  outputDir: string;
  executionId: string;
  workflow: 'to_master' | 'to_skipped_new';
  attemptNumber: number;
  inputCsv: string;
  dryRun: boolean;
  overrides?: (rows: ExportRecord[]) => Array<{
    id: string;
    final_status: string;
    found_in_source?: boolean;
    found_in_backup?: boolean;
    backup_file_path?: string | null;
    backup_timestamp?: string | null;
    reason?: string;
  }>;
  mutateReport?: (report: any, manifestPath: string) => void;
}): { report: SubprocessMovementReport; attemptDir: string } {
  const { sha256: inputSha, rows } = parseCsvRows(params.inputCsv);
  const attemptDir = path.join(
    params.outputDir,
    params.executionId,
    params.workflow,
    `attempt-${String(params.attemptNumber).padStart(4, '0')}`,
  );
  fs.mkdirSync(attemptDir, { recursive: true });

  const manifestPath = path.join(attemptDir, 'execution_manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({
    schema_version: 1,
    input_csv: params.inputCsv,
    input_sha256: inputSha,
    workflow: params.workflow,
    execution_id: params.executionId,
    attempt_number: params.attemptNumber,
  }, null, 2));

  type OverrideSpec = {
    id: string;
    final_status: string;
    found_in_source?: boolean;
    found_in_backup?: boolean;
    backup_file_path?: string | null;
    backup_timestamp?: string | null;
    reason?: string;
  };
  const custom: OverrideSpec[] = params.overrides
    ? params.overrides(rows)
    : rows.map(r => ({ id: r.id, final_status: 'MOVED_SUCCESSFULLY', found_in_source: true }));
  const byId = new Map<string, OverrideSpec>(custom.map(c => [c.id, c]));

  const statusNames = [
    'ALREADY_IN_DESTINATION',
    'BACKUP_RECOVERY_FAILED',
    'DATA_CONFLICT',
    'INVALID_BACKUP_RECORD',
    'INVALID_INPUT',
    'MISSING_EVERYWHERE',
    'MOVE_FAILED',
    'MOVED_SUCCESSFULLY',
    'RECOVERED_FROM_BACKUP',
  ];
  const counts: Record<string, number> = Object.fromEntries(statusNames.map(s => [s, 0]));
  const records = rows.map(row => {
    const spec = byId.get(row.id) ?? { id: row.id, final_status: 'MOVED_SUCCESSFULLY', found_in_source: true };
    counts[spec.final_status] = (counts[spec.final_status] ?? 0) + 1;
    const isSuccess = ['MOVED_SUCCESSFULLY', 'RECOVERED_FROM_BACKUP', 'ALREADY_IN_DESTINATION'].includes(spec.final_status);
    const foundInSource = spec.found_in_source ?? (spec.final_status === 'MOVED_SUCCESSFULLY' || spec.final_status === 'MOVE_FAILED');
    return {
      id: row.id,
      youtube_channel: row.youtube_channel,
      youtube_id: row.youtube_id,
      workflow: params.workflow,
      source_file_path: `/music/src/${row.youtube_channel}.csv`,
      destination_file_path: `/music/dst/${row.youtube_channel}.csv`,
      source_match_count_before: foundInSource ? 1 : 0,
      destination_match_count_before: spec.final_status === 'ALREADY_IN_DESTINATION' ? 1 : 0,
      found_in_backup: Boolean(spec.found_in_backup),
      backup_file_path: spec.backup_file_path ?? null,
      backup_timestamp: spec.backup_timestamp ?? null,
      source_match_count_after: isSuccess ? 0 : (foundInSource ? 1 : 0),
      destination_match_count_after: isSuccess ? 1 : 0,
      final_status: spec.final_status,
      attempt_number: params.attemptNumber,
      reason: spec.reason ?? '',
      execution_timestamp: new Date().toISOString(),
      planned_action: params.dryRun ? 'move' : '',
      journal_path: '',
    };
  });

  const successCount = counts.MOVED_SUCCESSFULLY + counts.RECOVERED_FROM_BACKUP + counts.ALREADY_IN_DESTINATION;
  const unresolvedCount = rows.length - successCount;
  const status: SubprocessMovementReport['status'] = params.dryRun
    ? 'NO_OP'
    : unresolvedCount > 0 && successCount > 0
      ? 'PARTIALLY_COMPLETED'
      : unresolvedCount > 0
        ? 'FAILED'
        : rows.length === 0
          ? 'NO_OP'
          : 'COMPLETED';
  const exitCode = status === 'PARTIALLY_COMPLETED' ? 2 : status === 'FAILED' ? 1 : 0;

  const report: SubprocessMovementReport = {
    schema_version: 1,
    workflow: params.workflow,
    execution_id: params.executionId,
    attempt_number: params.attemptNumber,
    dry_run: params.dryRun,
    status,
    exit_code: exitCode,
    metrics: {
      total_input_rows: rows.length,
      unique_input_export_ids: rows.length,
      unique_valid_input_records: rows.length,
      duplicate_input_rows: 0,
      conflicting_export_id_rows: 0,
      invalid_input_rows: 0,
      unidentified_invalid_rows: 0,
      records_found_in_active_source: records.filter(r => (r.source_match_count_before ?? 0) > 0).length,
      records_not_found_in_active_source: records.filter(r => r.source_match_count_before === 0).length,
      records_already_in_destination: counts.ALREADY_IN_DESTINATION!,
      records_successfully_moved_from_source: counts.MOVED_SUCCESSFULLY!,
      records_failed_movement: counts.MOVE_FAILED!,
      records_requiring_backup_lookup: records.filter(r => r.source_match_count_before === 0 && r.final_status !== 'ALREADY_IN_DESTINATION').length,
      records_found_in_backup: records.filter(r => r.found_in_backup).length,
      records_successfully_recovered_from_backup: counts.RECOVERED_FROM_BACKUP!,
      records_failed_backup_recovery: counts.BACKUP_RECOVERY_FAILED!,
      records_missing_everywhere: counts.MISSING_EVERYWHERE!,
      records_with_data_conflicts: counts.DATA_CONFLICT!,
      total_verified_successful_records: successCount,
      total_unresolved_records: unresolvedCount,
      verified_success_percentage: rows.length ? Math.round((100 * successCount) / rows.length * 100) / 100 : 0,
      final_status_counts: counts,
    },
    records,
    unidentified_invalid_records: [],
    attempt_directory: attemptDir,
    execution_manifest: manifestPath,
    started_at: new Date().toISOString(),
    finished_at: new Date().toISOString(),
    error: '',
  };

  params.mutateReport?.(report, manifestPath);

  fs.writeFileSync(path.join(attemptDir, 'movement_verification_report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(attemptDir, 'movement_verification_summary.md'), `# ${params.workflow}\n`);
  fs.writeFileSync(path.join(attemptDir, 'record_verification.csv'), 'id\n');
  fs.writeFileSync(path.join(attemptDir, 'successful_records.csv'), 'id\n');
  fs.writeFileSync(path.join(attemptDir, 'failed_records.csv'), 'id\n');
  fs.writeFileSync(path.join(attemptDir, 'backup_recovered_records.csv'), 'id\n');
  fs.writeFileSync(path.join(attemptDir, 'missing_records.csv'), 'id\n');
  fs.writeFileSync(path.join(attemptDir, 'movement.log'), '');
  fs.writeFileSync(path.join(attemptDir, 'movement_error.log'), '');

  return { report, attemptDir };
}

test('orchestrates both workflows sequentially and writes consolidated reports', async t => {
  const { root, config } = makeFixture(t);
  const calls: string[] = [];
  const attemptCounts = { to_master: 0, to_skipped_new: 0 };

  const port: MovementSubprocessPort = {
    async runExport(input: ExportInvocationInput) {
      calls.push(`export:${input.workflow}:resume=${input.resume}`);
      const masterRows: ExportRecord[] = [{ id: 'm1', youtube_channel: 'ch1', youtube_id: 'yt1' }];
      const skipRows: ExportRecord[] = [{ id: 's1', youtube_channel: 'ch2', youtube_id: 'yt2' }];
      const mPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_master.csv`);
      const sPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_skipped_new.csv`);
      const mSha = writeExportCsv(mPath, masterRows);
      const sSha = writeExportCsv(sPath, skipRows);
      return {
        exitCode: 0,
        outcome: 'closed',
        stderrText: '',
        json: {
          executionId: input.executionId,
          timestampPrefix: input.timestampPrefix,
          workflow: input.workflow,
          target: 'local',
          dryRun: false,
          resume: input.resume,
          status: 'completed',
          results: [
            {
              executionId: input.executionId,
              workflow: 'master',
              csvPath: mPath,
              csvChecksum: mSha,
              pendingCount: 1,
              exportedCount: 1,
              wouldExportCount: 1,
              acknowledgedCount: 1,
              invalidCount: 0,
              errors: [],
              status: 'completed',
            },
            {
              executionId: input.executionId,
              workflow: 'skipped_new',
              csvPath: sPath,
              csvChecksum: sSha,
              pendingCount: 1,
              exportedCount: 1,
              wouldExportCount: 1,
              acknowledgedCount: 1,
              invalidCount: 0,
              errors: [],
              status: 'completed',
            },
          ],
        },
      };
    },
    async runMovement(input: MovementInvocationInput) {
      calls.push(`movement:${input.workflow}:resume=${input.resume}:retry=${input.retryUnresolved}`);
      attemptCounts[input.workflow] += 1;
      const { report } = writeAttemptReport({
        outputDir: input.outputDir,
        executionId: input.executionId,
        workflow: input.workflow,
        attemptNumber: attemptCounts[input.workflow],
        inputCsv: input.inputCsv,
        dryRun: input.dryRun,
      });
      return { exitCode: report.exit_code, outcome: 'closed', json: report, stderrText: '' };
    },
    async inspectWeeklySync() {
      return { blocked: false, reason: null };
    },
  };

  const now = new Date(2026, 11, 2, 16, 30, 0);
  const report = await executeMovementAgent({ config, root, now, port });

  assert.equal(report.status, 'COMPLETED');
  assert.equal(report.executionId, '20261202_163000');
  assert.deepEqual(calls, [
    'export:both:resume=false',
    'movement:to_master:resume=false:retry=false',
    'movement:to_skipped_new:resume=false:retry=false',
  ]);
  assert.equal(report.overall.exportedRecords, 2);
  assert.equal(report.overall.totalVerifiedSuccessful, 2);
  assert.equal(report.overall.totalUnresolved, 0);
  assert.equal(report.overall.verifiedSuccessPercentage, 100);

  const execDir = path.join(root, 'runtime/state/moving_master_skipped_new_agent/executions/20261202_163000');
  assert.ok(fs.existsSync(path.join(execDir, 'execution_manifest.json')));
  assert.ok(fs.existsSync(path.join(execDir, 'checkpoint.json')));
  assert.ok(fs.existsSync(path.join(execDir, 'verification_report.json')));
  assert.ok(fs.existsSync(path.join(execDir, 'verification_summary.md')));
  assert.ok(fs.existsSync(path.join(execDir, 'workflow_a/export_result.json')));
  assert.ok(fs.existsSync(path.join(execDir, 'workflow_a/movement_verification_report.json')));
  assert.ok(fs.existsSync(path.join(execDir, 'workflow_b/movement_verification_report.json')));

  const md = fs.readFileSync(path.join(execDir, 'verification_summary.md'), 'utf8');
  assert.match(md, /Workflow A \(Skipped New -> Master\)/);
  assert.match(md, /Workflow B \(Master -> Skipped New\)/);
  assert.match(md, /Verified success percentage \| 100% \| 100% \| 100%/);
});

test('supports independent workflow execution and empty NO_OP exports', async t => {
  const { root, config } = makeFixture(t);
  const calls: string[] = [];

  const port: MovementSubprocessPort = {
    async runExport(input) {
      calls.push(`export:${input.workflow}`);
      if (input.workflow === 'skipped_new') {
        return {
          exitCode: 0,
          outcome: 'closed',
          stderrText: '',
          json: {
            executionId: input.executionId,
            timestampPrefix: input.timestampPrefix,
            workflow: 'skipped_new',
            target: 'local',
            dryRun: false,
            resume: false,
            status: 'no_op',
            results: [{
              executionId: input.executionId,
              workflow: 'skipped_new',
              csvPath: null,
              csvChecksum: null,
              pendingCount: 0,
              exportedCount: 0,
              wouldExportCount: 0,
              acknowledgedCount: 0,
              invalidCount: 0,
              errors: [],
              status: 'no_op',
            }],
          },
        };
      }
      const csvPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_master.csv`);
      const csvSha = writeExportCsv(csvPath, [{ id: 'm1', youtube_channel: 'ch1', youtube_id: 'yt1' }]);
      return {
        exitCode: 0,
        outcome: 'closed',
        stderrText: '',
        json: {
          executionId: input.executionId,
          timestampPrefix: input.timestampPrefix,
          workflow: 'master',
          target: 'local',
          dryRun: false,
          resume: false,
          status: 'completed',
          results: [{
            executionId: input.executionId,
            workflow: 'master',
            csvPath,
            csvChecksum: csvSha,
            pendingCount: 1,
            exportedCount: 1,
            wouldExportCount: 1,
            acknowledgedCount: 1,
            invalidCount: 0,
            errors: [],
            status: 'completed',
          }],
        },
      };
    },
    async runMovement(input) {
      calls.push(`movement:${input.workflow}`);
      const { report } = writeAttemptReport({
        outputDir: input.outputDir,
        executionId: input.executionId,
        workflow: input.workflow,
        attemptNumber: 1,
        inputCsv: input.inputCsv,
        dryRun: false,
      });
      return { exitCode: 0, outcome: 'closed', json: report, stderrText: '' };
    },
  };

  const onlyA = await executeMovementAgent({
    config,
    root,
    workflow: 'move-to-master',
    now: new Date(2026, 11, 2, 16, 31, 0),
    port,
  });
  assert.equal(onlyA.status, 'COMPLETED');
  assert.deepEqual(calls, ['export:master', 'movement:to_master']);

  calls.length = 0;
  const emptyB = await executeMovementAgent({
    config,
    root,
    workflow: 'move-to-skipped-new',
    now: new Date(2026, 11, 2, 16, 32, 0),
    port,
  });
  assert.equal(emptyB.status, 'NO_OP');
  assert.deepEqual(calls, ['export:skipped_new']);
});

test('preserves CSV before ack, handles partial export failure, and resumes without regenerating CSV', async t => {
  const { root, config } = makeFixture(t);
  let failSecondExport = true;
  let originalMasterCsv = '';
  let originalMasterSha = '';
  const calls: string[] = [];

  const port: MovementSubprocessPort = {
    async runExport(input) {
      calls.push(`export:${input.workflow}:resume=${input.resume}`);
      if (failSecondExport) {
        failSecondExport = false;
        // Simulate Workflow A CSV written & acknowledged in export_history, Workflow B CSV written before DB ack failure!
        const mPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_master.csv`);
        const sPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_skipped_new.csv`);
        originalMasterCsv = mPath;
        originalMasterSha = writeExportCsv(mPath, [{ id: 'm1', youtube_channel: 'ch1', youtube_id: 'yt1' }]);
        const sSha = writeExportCsv(sPath, [{ id: 's1', youtube_channel: 'ch2', youtube_id: 'yt2' }]);
        fs.writeFileSync(path.join(input.historyDir, `${input.executionId}__master_checkpoint.json`), JSON.stringify({
          executionId: input.executionId,
          workflow: 'master',
          csvPath: mPath,
          csvChecksum: originalMasterSha,
          exportIds: ['m1'],
          pendingCount: 1,
          invalidCount: 0,
          stage: 'COMPLETED',
          ackStatus: 'COMPLETED',
        }));
        fs.writeFileSync(path.join(input.historyDir, `${input.executionId}__skipped_new_checkpoint.json`), JSON.stringify({
          executionId: input.executionId,
          workflow: 'skipped_new',
          csvPath: sPath,
          csvChecksum: sSha,
          exportIds: ['s1'],
          pendingCount: 1,
          invalidCount: 0,
          stage: 'CSV_VERIFIED',
          ackStatus: 'IN_PROGRESS',
        }));
        return {
          exitCode: 1,
          outcome: 'closed',
          stderrText: '',
          json: { status: 'failed', errorCode: 'DB_ACK_INCOMPLETE', message: 'Permanent ack check mismatch' },
        };
      }

      // On resume, ONLY skipped_new should be requested since Workflow A already completed export & ack!
      assert.equal(input.workflow, 'skipped_new');
      assert.equal(input.resume, true);
      const sPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_skipped_new.csv`);
      const parsed = parseCsvRows(sPath);
      return {
        exitCode: 0,
        outcome: 'closed',
        stderrText: '',
        json: {
          executionId: input.executionId,
          timestampPrefix: input.timestampPrefix,
          workflow: input.workflow,
          target: 'local',
          dryRun: false,
          resume: true,
          status: 'completed',
          results: [{
            executionId: input.executionId,
            workflow: 'skipped_new',
            csvPath: sPath,
            csvChecksum: parsed.sha256,
            pendingCount: 1,
            exportedCount: 1,
            wouldExportCount: 1,
            acknowledgedCount: 1,
            invalidCount: 0,
            errors: [],
            status: 'completed',
          }],
        },
      };
    },
    async runMovement(input) {
      calls.push(`movement:${input.workflow}`);
      if (input.workflow === 'to_master') {
        assert.equal(input.inputCsv, originalMasterCsv);
        assert.equal(parseCsvRows(input.inputCsv).sha256, originalMasterSha);
      }
      const { report } = writeAttemptReport({
        outputDir: input.outputDir,
        executionId: input.executionId,
        workflow: input.workflow,
        attemptNumber: 1,
        inputCsv: input.inputCsv,
        dryRun: false,
      });
      return { exitCode: 0, outcome: 'closed', json: report, stderrText: '' };
    },
  };

  const first = await executeMovementAgent({ config, root, now: new Date(2026, 11, 2, 16, 33, 0), port, maxRetries: 0 });
  assert.equal(first.status, 'FAILED');
  assert.equal(first.errorCode, 'DB_ACK_INCOMPLETE');
  assert.ok(fs.existsSync(originalMasterCsv));

  const resumed = await executeMovementAgent({ config, root, resume: true, executionId: first.executionId, port });
  assert.equal(resumed.status, 'COMPLETED');
  assert.deepEqual(calls, [
    'export:both:resume=false',
    'export:skipped_new:resume=true',
    'movement:to_master',
    'movement:to_skipped_new',
  ]);
  assert.equal(resumed.originalCsvPaths.workflow_a, originalMasterCsv);
});

test('detects conflicting movement directions, preserves original CSVs, and excludes conflicting rows from movement', async t => {
  const { root, config } = makeFixture(t);
  const movedIds: string[] = [];

  const port: MovementSubprocessPort = {
    async runExport(input) {
      const mPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_master.csv`);
      const sPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_skipped_new.csv`);
      const mSha = writeExportCsv(mPath, [
        { id: 'm-conflict', youtube_channel: 'shared_ch', youtube_id: 'dup_vid' },
        { id: 'm-safe', youtube_channel: 'ch_a', youtube_id: 'yt_a' },
      ]);
      const sSha = writeExportCsv(sPath, [
        { id: 's-conflict', youtube_channel: 'shared_ch', youtube_id: 'dup_vid' },
        { id: 's-safe', youtube_channel: 'ch_b', youtube_id: 'yt_b' },
      ]);
      return {
        exitCode: 0,
        outcome: 'closed',
        stderrText: '',
        json: {
          executionId: input.executionId,
          timestampPrefix: input.timestampPrefix,
          workflow: 'both',
          target: 'local',
          dryRun: false,
          resume: false,
          status: 'completed',
          results: [
            {
              executionId: input.executionId, workflow: 'master', csvPath: mPath, csvChecksum: mSha,
              pendingCount: 2, exportedCount: 2, wouldExportCount: 2, acknowledgedCount: 2, invalidCount: 0, errors: [], status: 'completed',
            },
            {
              executionId: input.executionId, workflow: 'skipped_new', csvPath: sPath, csvChecksum: sSha,
              pendingCount: 2, exportedCount: 2, wouldExportCount: 2, acknowledgedCount: 2, invalidCount: 0, errors: [], status: 'completed',
            },
          ],
        },
      };
    },
    async runMovement(input) {
      const { rows } = parseCsvRows(input.inputCsv);
      movedIds.push(...rows.map(r => r.id));
      const { report } = writeAttemptReport({
        outputDir: input.outputDir,
        executionId: input.executionId,
        workflow: input.workflow,
        attemptNumber: 1,
        inputCsv: input.inputCsv,
        dryRun: false,
      });
      return { exitCode: 0, outcome: 'closed', json: report, stderrText: '' };
    },
  };

  const report = await executeMovementAgent({ config, root, now: new Date(2026, 11, 2, 16, 34, 0), port });
  assert.equal(report.status, 'PARTIALLY_COMPLETED');
  assert.deepEqual(movedIds, ['m-safe', 's-safe']);
  assert.equal(report.workflows.workflow_a.conflictingRecords, 1);
  assert.equal(report.workflows.workflow_b.conflictingRecords, 1);
  assert.equal(report.overall.totalVerifiedSuccessful, 2);
  assert.equal(report.overall.totalUnresolved, 2);
  assert.ok(fs.existsSync(report.failedRecordLocations.workflow_a.conflictingRecordsCsv!));
  assert.ok(fs.existsSync(report.failedRecordLocations.workflow_b.conflictingRecordsCsv!));
  // Original acknowledged export CSVs remain unmodified
  assert.equal(parseCsvRows(report.originalCsvPaths.workflow_a!).rows.length, 2);
  assert.equal(parseCsvRows(report.originalCsvPaths.workflow_b!).rows.length, 2);
});

test('supports backup recovery metrics, resume after partial movement, --retry-failed, and preserves missing records without blocking new work', async t => {
  const { root, config } = makeFixture(t);
  let phase: 'initial' | 'retry' | 'second_batch' = 'initial';
  const calls: string[] = [];

  const port: MovementSubprocessPort = {
    async runExport(input) {
      calls.push(`export:${input.executionId}`);
      const mPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_master.csv`);
      const rows: ExportRecord[] = phase === 'second_batch'
        ? [{ id: 'm-new', youtube_channel: 'ch_new', youtube_id: 'yt_new' }]
        : [
            { id: 'm1', youtube_channel: 'ch1', youtube_id: 'yt1' },
            { id: 'm2', youtube_channel: 'ch1', youtube_id: 'yt2' },
            { id: 'm3', youtube_channel: 'ch1', youtube_id: 'yt3' },
          ];
      const mSha = writeExportCsv(mPath, rows);
      return {
        exitCode: 0,
        outcome: 'closed',
        stderrText: '',
        json: {
          executionId: input.executionId,
          timestampPrefix: input.timestampPrefix,
          workflow: input.workflow,
          target: 'local',
          dryRun: false,
          resume: input.resume,
          status: 'completed',
          results: [
            {
              executionId: input.executionId, workflow: 'master', csvPath: mPath, csvChecksum: mSha,
              pendingCount: rows.length, exportedCount: rows.length, wouldExportCount: rows.length,
              acknowledgedCount: rows.length, invalidCount: 0, errors: [], status: 'completed',
            },
            ...(input.workflow === 'both' ? [{
              executionId: input.executionId, workflow: 'skipped_new' as const, csvPath: null, csvChecksum: null,
              pendingCount: 0, exportedCount: 0, wouldExportCount: 0, acknowledgedCount: 0, invalidCount: 0, errors: [], status: 'no_op',
            }] : []),
          ],
        },
      };
    },
    async runMovement(input) {
      calls.push(`movement:${input.executionId}:retry=${input.retryUnresolved}`);
      if (phase === 'initial') {
        const { report } = writeAttemptReport({
          outputDir: input.outputDir,
          executionId: input.executionId,
          workflow: input.workflow,
          attemptNumber: 1,
          inputCsv: input.inputCsv,
          dryRun: false,
          overrides: () => [
            {
              id: 'm1',
              final_status: 'RECOVERED_FROM_BACKUP',
              found_in_source: false,
              found_in_backup: true,
              backup_file_path: '/music/backups/ch1_backup_20261201_120000.csv',
              backup_timestamp: '20261201_120000',
            },
            { id: 'm2', final_status: 'MOVE_FAILED', found_in_source: true, reason: 'Temporary I/O glitch' },
            { id: 'm3', final_status: 'MISSING_EVERYWHERE', found_in_source: false },
          ],
        });
        return { exitCode: report.exit_code, outcome: 'closed', json: report, stderrText: '' };
      }
      if (phase === 'retry') {
        const { report } = writeAttemptReport({
          outputDir: input.outputDir,
          executionId: input.executionId,
          workflow: input.workflow,
          attemptNumber: 2,
          inputCsv: input.inputCsv,
          dryRun: false,
          overrides: () => [
            { id: 'm1', final_status: 'ALREADY_IN_DESTINATION', found_in_source: false },
            { id: 'm2', final_status: 'MOVED_SUCCESSFULLY', found_in_source: true },
            { id: 'm3', final_status: 'MISSING_EVERYWHERE', found_in_source: false },
          ],
        });
        return { exitCode: report.exit_code, outcome: 'closed', json: report, stderrText: '' };
      }
      const { report } = writeAttemptReport({
        outputDir: input.outputDir,
        executionId: input.executionId,
        workflow: input.workflow,
        attemptNumber: 1,
        inputCsv: input.inputCsv,
        dryRun: false,
      });
      return { exitCode: 0, outcome: 'closed', json: report, stderrText: '' };
    },
  };

  const first = await executeMovementAgent({ config, root, now: new Date(2026, 11, 2, 16, 35, 0), port });
  assert.equal(first.status, 'PARTIALLY_COMPLETED');
  assert.equal(first.workflows.workflow_a.recoveredFromBackup, 1);
  assert.equal(first.workflows.workflow_a.failedMovement, 1);
  assert.equal(first.workflows.workflow_a.missingEverywhere, 1);
  assert.equal(first.backupRecoverySummary.totalRecoveredFromBackup, 1);

  phase = 'retry';
  const retried = await executeMovementAgent({ config, root, retryFailed: true, executionId: first.executionId, port });
  assert.equal(retried.status, 'PARTIALLY_COMPLETED');
  assert.equal(retried.workflows.workflow_a.alreadyCompleted, 1);
  assert.equal(retried.workflows.workflow_a.successfullyMoved, 1);
  assert.equal(retried.workflows.workflow_a.missingEverywhere, 1);
  assert.equal(retried.overall.totalVerifiedSuccessful, 2);
  assert.equal(retried.overall.totalUnresolved, 1);

  // New unrelated work proceeds without being permanently blocked by m3 (MISSING_EVERYWHERE),
  // while m3 remains preserved in unresolved_records.json.
  phase = 'second_batch';
  const second = await executeMovementAgent({ config, root, now: new Date(2026, 11, 2, 16, 36, 0), port });
  assert.equal(second.status, 'COMPLETED');
  assert.equal(second.previousExecutionRecovery.action, 'preserved_permanent_unresolved');
  assert.equal(second.previousExecutionRecovery.preservedUnresolvedCount, 1);
});

test('rejects invalid verification reports, missing backup evidence, and CSV checksum mismatches', async t => {
  const { root, config } = makeFixture(t);
  let scenario: 'bad_json' | 'bad_checksum' | 'missing_backup_evidence' | 'missing_id' = 'bad_json';

  const port: MovementSubprocessPort = {
    async runExport(input) {
      const mPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_master.csv`);
      const mSha = writeExportCsv(mPath, [{ id: 'm1', youtube_channel: 'ch1', youtube_id: 'yt1' }]);
      return {
        exitCode: 0,
        outcome: 'closed',
        stderrText: '',
        json: {
          executionId: input.executionId,
          timestampPrefix: input.timestampPrefix,
          workflow: 'master',
          target: 'local',
          dryRun: false,
          resume: input.resume,
          status: 'completed',
          results: [{
            executionId: input.executionId, workflow: 'master', csvPath: mPath, csvChecksum: mSha,
            pendingCount: 1, exportedCount: 1, wouldExportCount: 1, acknowledgedCount: 1, invalidCount: 0, errors: [], status: 'completed',
          }],
        },
      };
    },
    async runMovement(input) {
      const { report, attemptDir } = writeAttemptReport({
        outputDir: input.outputDir,
        executionId: input.executionId,
        workflow: input.workflow,
        attemptNumber: 1,
        inputCsv: input.inputCsv,
        dryRun: false,
        overrides: scenario === 'missing_backup_evidence'
          ? () => [{ id: 'm1', final_status: 'RECOVERED_FROM_BACKUP', found_in_backup: false, backup_file_path: null }]
          : undefined,
        mutateReport: (rep, manifestPath) => {
          if (scenario === 'bad_checksum') {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            manifest.input_sha256 = '0'.repeat(64);
            fs.writeFileSync(manifestPath, JSON.stringify(manifest));
          } else if (scenario === 'missing_id') {
            rep.records = [];
          }
        },
      });
      if (scenario === 'bad_json') {
        fs.writeFileSync(path.join(attemptDir, 'movement_verification_report.json'), '{broken');
      }
      return { exitCode: report.exit_code, outcome: 'closed', json: report, stderrText: '' };
    },
  };

  for (const [mode, expectedCode] of [
    ['bad_json', 'INVALID_VERIFICATION_REPORT'],
    ['bad_checksum', 'CSV_CHECKSUM_MISMATCH'],
    ['missing_backup_evidence', 'BACKUP_RECOVERY_EVIDENCE_MISSING'],
    ['missing_id', 'MISSING_REPORT_EXPORT_IDS'],
  ] as const) {
    scenario = mode;
    const res = await executeMovementAgent({
      config,
      root,
      workflow: 'move-to-master',
      now: new Date(2026, 11, 2, 16, 40 + ['bad_json', 'bad_checksum', 'missing_backup_evidence', 'missing_id'].indexOf(mode), 0),
      port,
      maxRetries: 0,
    });
    assert.equal(res.status, 'FAILED');
    assert.equal(res.errorCode, expectedCode);
  }
});

test('retries bounded transient export/movement errors without looping on permanent data conflicts', async t => {
  const { root, config } = makeFixture(t);
  let exportTries = 0;
  let moveTries = 0;

  const port: MovementSubprocessPort = {
    async runExport(input) {
      exportTries++;
      if (exportTries === 1) {
        return { exitCode: 1, outcome: 'timeout', json: null, stderrText: 'timeout' };
      }
      const mPath = path.join(input.outDir, `${input.timestampPrefix}_move_to_master.csv`);
      const mSha = writeExportCsv(mPath, [{ id: 'm1', youtube_channel: 'ch1', youtube_id: 'yt1' }]);
      return {
        exitCode: 0,
        outcome: 'closed',
        stderrText: '',
        json: {
          executionId: input.executionId,
          timestampPrefix: input.timestampPrefix,
          workflow: 'master',
          target: 'local',
          dryRun: false,
          resume: input.resume,
          status: 'completed',
          results: [{
            executionId: input.executionId, workflow: 'master', csvPath: mPath, csvChecksum: mSha,
            pendingCount: 1, exportedCount: 1, wouldExportCount: 1, acknowledgedCount: 1, invalidCount: 0, errors: [], status: 'completed',
          }],
        },
      };
    },
    async runMovement(input) {
      moveTries++;
      if (moveTries === 1) {
        return {
          exitCode: 1,
          outcome: 'closed',
          stderrText: '',
          json: { schema_version: 1, status: 'FAILED', exit_code: 1, error: 'Execution guard busy or inaccessible' },
        };
      }
      const { report } = writeAttemptReport({
        outputDir: input.outputDir,
        executionId: input.executionId,
        workflow: input.workflow,
        attemptNumber: 1,
        inputCsv: input.inputCsv,
        dryRun: false,
      });
      return { exitCode: 0, outcome: 'closed', json: report, stderrText: '' };
    },
  };

  const res = await executeMovementAgent({ config, root, workflow: 'move-to-master', now: new Date(2026, 11, 2, 16, 45, 0), port });
  assert.equal(res.status, 'COMPLETED');
  assert.equal(exportTries, 2);
  assert.equal(moveTries, 2);
  assert.equal(res.retryCounts.workflow_a.export, 1);
  assert.equal(res.retryCounts.workflow_a.movement, 1);
});

test('enforces agent singleton lock and recovers stale locks', async t => {
  const { root, config } = makeFixture(t);

  // 1. Concurrent movement agent blocked by agent.lock.json
  const agentLockPath = path.join(root, 'runtime/state/moving_master_skipped_new_agent/agent.lock.json');
  const activeAgentLock = acquireScopeLock(agentLockPath, 'other-agent-run');
  await assert.rejects(
    executeMovementAgent({ config, root, port: { async runExport() { throw new Error('unexpected'); }, async runMovement() { throw new Error('unexpected'); } } }),
    /CONCURRENT_RUN_IN_PROGRESS/,
  );
  activeAgentLock.release();

  // 2. Stale lock recovery (dead PID) succeeds automatically
  fs.mkdirSync(path.dirname(agentLockPath), { recursive: true });
  fs.writeFileSync(agentLockPath, JSON.stringify({
    pid: 99999999,
    host: os.hostname(),
    runId: 'dead-movement-run',
    acquiredAt: new Date(Date.now() - 120_000).toISOString(),
    updatedAt: new Date(Date.now() - 120_000).toISOString(),
  }));

  const res = await executeMovementAgent({
    config,
    root,
    workflow: 'move-to-master',
    now: new Date(2026, 11, 2, 16, 46, 0),
    port: {
      async runExport(input) {
        return {
          exitCode: 0,
          outcome: 'closed',
          stderrText: '',
          json: {
            executionId: input.executionId,
            timestampPrefix: input.timestampPrefix,
            workflow: 'master',
            target: 'local',
            dryRun: false,
            resume: false,
            status: 'no_op',
            results: [{
              executionId: input.executionId, workflow: 'master', csvPath: null, csvChecksum: null,
              pendingCount: 0, exportedCount: 0, wouldExportCount: 0, acknowledgedCount: 0, invalidCount: 0, errors: [], status: 'no_op',
            }],
          },
        };
      },
      async runMovement() { throw new Error('unexpected'); },
    },
  });
  assert.equal(res.status, 'NO_OP');
});

test('dry-run makes zero mutations and read-only status/history/summary report stale RUNNING as INTERRUPTED', async t => {
  const { root, config } = makeFixture(t);

  // Read-only status before any execution creates NO runtime/state directories
  const emptyStatus = getMovementStatus(config, undefined, root);
  assert.equal(emptyStatus.status, 'not-started');
  assert.equal(fs.existsSync(path.join(root, 'runtime/state')), false);

  // Dry-run executes non-mutating preview and writes no executions directory
  const dryRunPort: MovementSubprocessPort = {
    async runExport(input) {
      assert.equal(input.dryRun, true);
      return {
        exitCode: 0,
        outcome: 'closed',
        stderrText: '',
        json: {
          executionId: input.executionId,
          timestampPrefix: input.timestampPrefix,
          workflow: 'both',
          target: 'local',
          dryRun: true,
          resume: false,
          status: 'dry_run',
          results: [{
            executionId: input.executionId, workflow: 'master', csvPath: null, csvChecksum: null,
            pendingCount: 2, exportedCount: 0, wouldExportCount: 2, acknowledgedCount: 0, invalidCount: 0, errors: [], status: 'dry_run',
          }],
        },
      };
    },
    async runMovement() { throw new Error('should not move in fresh dry-run'); },
  };
  const preview = await executeMovementAgent({ config, root, dryRun: true, port: dryRunPort });
  assert.equal(preview.status, 'DRY_RUN');
  assert.equal(preview.overall.exportedRecords, 2);
  assert.equal(fs.existsSync(path.join(root, 'runtime/state/moving_master_skipped_new_agent/executions')), false);

  // Simulate a crashed execution left marked RUNNING with no live lock
  const crashedDir = path.join(root, 'runtime/state/moving_master_skipped_new_agent/executions/20261202_160000');
  fs.mkdirSync(crashedDir, { recursive: true });
  fs.writeFileSync(path.join(crashedDir, 'checkpoint.json'), JSON.stringify({
    schemaVersion: 1,
    executionId: '20261202_160000',
    timestampPrefix: '20261202_160000',
    workflowSelection: 'all',
    target: 'local',
    dryRun: false,
    overallStatus: 'RUNNING',
    errorCode: null,
    errorMessage: null,
    previousExecutionRecovery: { detected: false, previousExecutionId: null, action: 'none', outcome: null, preservedUnresolvedCount: 0 },
    workflows: {
      workflow_a: {
        workflowKey: 'workflow_a', enabled: true, stage: 'MOVING', exportWorkflow: 'master', movementWorkflow: 'to_master',
        originalCsvPath: null, csvChecksum: null, movementInputCsvPath: null, movementInputCsvChecksum: null,
        exportedRecordIds: [], exportAckStatus: 'COMPLETED', pendingDatabaseRecords: 1, exportedRecords: 1,
        databaseAcknowledgments: 1, invalidExportRecords: 0, exportErrors: [], conflictingRecords: [],
        movementAttempts: [], verifiedSuccessfulRecordIds: [], unresolvedRecordIds: ['m1'],
        downstreamReportPath: null, downstreamAttemptDirectory: null, retryCounts: { export: 0, movement: 0 },
        startedAt: new Date().toISOString(), completedAt: null, error: null, exportResultPath: null, verifiedReport: null,
      },
      workflow_b: {
        workflowKey: 'workflow_b', enabled: false, stage: 'NO_OP', exportWorkflow: 'skipped_new', movementWorkflow: 'to_skipped_new',
        originalCsvPath: null, csvChecksum: null, movementInputCsvPath: null, movementInputCsvChecksum: null,
        exportedRecordIds: [], exportAckStatus: 'NO_OP', pendingDatabaseRecords: 0, exportedRecords: 0,
        databaseAcknowledgments: 0, invalidExportRecords: 0, exportErrors: [], conflictingRecords: [],
        movementAttempts: [], verifiedSuccessfulRecordIds: [], unresolvedRecordIds: [],
        downstreamReportPath: null, downstreamAttemptDirectory: null, retryCounts: { export: 0, movement: 0 },
        startedAt: null, completedAt: null, error: null, exportResultPath: null, verifiedReport: null,
      },
    },
    startedAt: new Date().toISOString(),
    finishedAt: null,
    updatedAt: new Date().toISOString(),
  }));

  const status = getMovementStatus(config, undefined, root);
  assert.equal(status.status, 'INTERRUPTED');
  assert.equal(status.staleRunningDetected, true);

  const history = getMovementHistory(config, 10, root);
  assert.equal(history.totalExecutions, 1);
  assert.equal(history.executions[0]?.status, 'INTERRUPTED');

  const summary = getMovementSummary(config, '20261202_160000', root);
  assert.equal(summary.status, 'INTERRUPTED');
});

test('CLI routes read-only movement status/history/summary/preflight and validates options', async t => {
  const { root, config } = makeFixture(t);
  const cfgPath = path.join(root, 'agent.config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    ...config,
    storage: { stateDirectory: 'runtime/state', logDirectory: 'runtime/logs' },
  }));

  // Note: CLI uses projectRoot for storagePaths when root isn't passed; test preflight & option validation directly.
  await assert.rejects(main(['moving_master_skipped_new_agent:run', '--config', cfgPath, '--workflow', 'bad']), /INVALID_WORKFLOW/);
  await assert.rejects(main(['moving_master_skipped_new_agent:run', '--config', cfgPath, '--target', 'invalid']), /INVALID_OPERATIONS_TARGET/);
  await assert.rejects(main(['moving_master_skipped_new_agent:status', '--config', cfgPath, '--execution-id', '../escape']), /INVALID_EXECUTION_ID/);
});
