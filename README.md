# FanRyval Operations Agent

Lightweight orchestrator for autonomous weekly YouTube synchronization, guarded database import, independent readback reconciliation, and execution reporting.

Marketing Studio V1 orchestration is available as `marketing_agent:run/start/stop/status` with a fixture-only `marketing_agent:smoke`. The optional integration uses the accepted renderer CLI and direct signed Storage PUT; enable it with a local scoped worker token and designated synthetic QA jobs. See [the Marketing Agent runbook](docs/marketing/README.md) and [integration handoff](docs/marketing/integration-handoff.md) for configuration and verification boundaries.

The optional Fan Card Asset Agent uploads selected YCI cutouts for MH moderator review, shows batch progress, and finalizes complete batches on request. See the [Fan Card Asset Agent runbook](docs/fan-card-asset-agent.md).

## Commands

Database connections are reused from `music-history` (`.env.local` / `127.0.0.1:54322` for `local`, `127.0.0.1:57422` for `local-test`, and `.env.production.local` / `PRODUCTION_DATABASE_URL` for `production`). No admin email, password, API key, or NTFS ACL pin setup is required.

```powershell
# Configuration and static preflight
npm run config:init
node backend/cli.ts config:check
npm run preflight

# Normal Mode (two workers: sequential batch sync, overlapping batch processing)
node backend/cli.ts weekly_sync_agent:normal

# Run or resume one batch independently (1 through 20)
node backend/cli.ts weekly_sync_agent:normal --batch 3
node backend/cli.ts weekly_sync_agent:status --batch 3

# Test Mode (bypasses YouTube sync, defaults to local test database)
node backend/cli.ts weekly_sync_agent:test --master <absolute-master-path>
node backend/cli.ts weekly_sync_agent:test --skipped <absolute-skipped-path>
node backend/cli.ts weekly_sync_agent:test --master <absolute-master-path> --skipped <absolute-skipped-path>

# Scheduled autonomous watch mode
node backend/cli.ts weekly_sync_agent:watch

# Check current week checkpoint and recovery status
npm run weekly_sync_agent:status

# Moving Master / Skipped New Agent (see docs/moving_master_skipped_new_agent.md)
npm run moving_master_skipped_new_agent:preflight
npm run moving_master_skipped_new_agent:run
npm run moving_master_skipped_new_agent:status
npm run moving_master_skipped_new_agent:history
npm run moving_master_skipped_new_agent:summary

# Pulse spreadsheet imports from Google Drive
npm run pulse_import_agent:drive-check
npm run pulse_import_agent:run -- --dry-run
npm run pulse_import_agent:run
npm run pulse_import_agent:status
npm run pulse_import_agent:watch

# Muse QA investigation and remediation orchestrator (see docs/qa/README.md)
npm run qa_agent:run -- --dry-run
npm run qa_agent:run -- --provider codex --mode investigate_only
npm run qa_agent:status
npm run qa_agent:history
npm run qa_agent:deferred

# Recovery & partial re-run examples (also supported on weekly_sync_agent:test)
npm run weekly_sync_agent:normal -- --resume
npm run weekly_sync_agent:normal -- --from prepare
npm run weekly_sync_agent:normal -- --from execute
npm run weekly_sync_agent:normal -- --from readback
npm run weekly_sync_agent:normal -- --restart
npm run weekly_sync_agent:normal -- --skip-sync

# Start another complete run this week; preserve existing run history in both repos
npm run weekly_sync_agent:normal -- --target production --overwrite-week
# Resume/status automatically select the latest run (do not repeat --overwrite-week)
npm run weekly_sync_agent:normal -- --target production --resume
npm run weekly_sync_agent:status -- --target production
# Inspect the original current-week run, or use --run <printed rerun label>
npm run weekly_sync_agent:status -- --target production --run original
```

## Checkpoints, Recovery & Reporting

`--overwrite-week` starts a fresh full normal-mode run in a sibling folder named
`<week>__rerun_<UTC timestamp>_<unique suffix>`. The original week folder, plans,
snapshots, reports, and execution logs stay in place. Each run retains its semantic
ISO week; status, reports, logs, and dashboard checkpoints also show the rerun label.
The active-run pointer selects the latest run for normal-mode status and resume.
Use `--run original` or `--run <label>` to select a different current-week run.

Before syncing, the source supervisor's guarded `--prepare-week-rerun-json` operation
archives the previous canonical checkpoint and provenance under
`weekly_sync_state/reruns/<label>/`, with hashes and a receipt, and creates fresh
pending state and an empty provenance ledger. Existing source logs, backups, batch
files, CSV data, and the weekly API-limit marker are retained. Canonical source
filenames remain compatible with the import verifier. Historical source evidence
is available in the archive; the verifier's default canonical paths refer to the
latest source run. Both repositories need the matching feature version.

Preparation is recorded before execution. A normal resume retries an interrupted
preparation using the same label; a completed preparation never resets source
progress again. Every rerun source launch checks the label under its ownership
guard, so a newer source run cannot silently be reused. If preparation fails, no
batch is launched; uncertain partial source writes retain the existing recovery
gate. Busy/unsettled runs are refused. All reruns share the normal week/target lock.
The flag cannot combine with `--resume`, `--restart`, `--from`, `--skip-sync`,
`--batch`, `--channel`, or `--run`. The command performs a live sync and import
when invoked; use it once to start a new run, then resume without the flag.

- **Persistent Checkpoints (`CP-01`–`CP-06`):** Each normal-mode batch has independent progress saved atomically after each stage (`CP-01` Sync dispatch, `CP-02` Sync verification, `CP-03` Plan preparation, `CP-04` Database import, `CP-05` Database readback, `CP-06` Batch report) under `runtime/state/weekly_sync_agent/<isoWeek>/normal__<target>__batch_<01–20>/`. Test and single-channel scopes retain their existing checkpoint layout.
- **Automatic Resume:** Re-running `weekly_sync_agent:normal` or `weekly_sync_agent:test` within the same ISO week automatically resumes from the first incomplete checkpoint after validating saved artifacts (`plan.json` SHA-256). Completed weeks exit cleanly without repeating work.
- **Live Reports:** Each batch's `checkpoint.json` and human-readable `report.md` are updated atomically throughout execution with step timings, retry counts, errors, committed-import history, and recommended recovery commands. The full-run `normal__<target>__all/` scope contains `pipeline.json` and a weekly `report.md`; `weekly_sync_agent:status` lists all twenty batches and `--batch N` shows one batch's checkpoints. The CLI prints UTC ISO timestamps for run start, checkpoint start and completion with batch numbers, a five-minute heartbeat showing active checkpoints, weekly finalization, and the final status.
- **Safeguards:** Concurrent runs in the same `(week, mode, target, batch/channel/selection)` scope are blocked by `lock.json` with automatic stale-lock recovery. Full and individual-batch normal runs also share the existing all-batches scope lock for that week and target. `--from` and `--restart` invalidate downstream checkpoints while preserving committed-import history.

## Behavior

- **Normal Mode:** The sync worker invokes the existing weekly supervisor with `--batch N`, sequentially for batches 01 through 20. After each CP-01 completes, the batch enters a lightweight processing queue for CP-02 through CP-06 while the next batch starts syncing. There is one active sync and one active processing job. Processing retains the existing preparation, import, independent database readback, reconciliation, and report steps. No additional services or dependencies are required.
- **Batch handoff:** Before starting the next sync, the agent verifies the selected batch's outcome and copies its manifest-declared changed CSV bytes into that batch's checkpoint directory under `inputs/<syncExecutionId>/`, retaining their filenames and source paths. CP-02 and preparation verify those saved bytes with the existing selected-input verifier. Processing therefore reads the completed batch's saved inputs while the next batch rewrites live CSVs; it does not wait for the global sync lock or all twenty batches. The source supervisor still owns its weekly pre-sync backup, retry policy, claim, logs, and provenance.
- **Failure and resume:** A failed sync or processing checkpoint does not stop other batches. Re-running the command resumes each batch from its first incomplete checkpoint, reuses its saved plan and inputs, and preserves committed-import history. `--resume`, `--from prepare|execute|readback`, and `--restart` apply to the selected batch or all batches; the supervisor still skips its already completed sync batches. `--skip-sync` uses saved batch inputs, or snapshots a previously completed weekly sync if none exist. A week with an existing pre-refactor whole-run `checkpoint.json` finishes using that saved workflow; later weeks use the batch pipeline automatically. Test Mode and `--channel` retain their existing execution model.
- **Weekly completion:** After both workers finish successfully, the agent invokes the full supervisor once to publish and verify the existing full-week completion manifest. This invocation skips completed sync batches and reuses the weekly backup. It then records the aggregate weekly summary in addition to each batch's existing report in `runtime/logs/autonomous_normal_<id>.json`. Failed weeks retain successful batch progress; a full rerun retries incomplete batches and weekly finalization. `--batch N` reports only that batch and does not publish a full-week completion claim.
- **Test Mode:** Accepts `--master`, `--skipped`, or both, bypasses YouTube synchronization, defaults to the local test database (`local-test`), supports repeated idempotent executions, and records summaries to `runtime/logs/autonomous_test_<id>.json` with `mode: "test"`.
- **Production targeting:** Run `npm run weekly_sync_agent:normal -- --target production` (or `node backend/cli.ts weekly_sync_agent:normal --target production`). It reuses `PRODUCTION_DATABASE_URL` from the environment or `music-history-codex/.env.production.local` and executes via the existing database import pipeline without separate production email/password/pin environment variables.
- **Retries & notifications:** Recoverable transient failures in status/read/prepare steps are retried automatically; ambiguous mutations are never retried blindly. Operator notifications are emitted to `stderr` only on unrecoverable failures or unresolved count discrepancies.

## Pulse spreadsheet imports

The Pulse agent polls one Google Drive folder for Google Sheets and Excel workbooks (`.xlsx`, `.xls`, `.xlsm`, or `.xlsb`). It exports or converts the first worksheet to CSV and runs `scripts/pulse-import.js` from the configured `music-history` checkout. The command uses the same CSV validation, preview, and apply flow as the Pulse admin dialog. The agent sets one `starts_at` for every row in a file, five minutes after preparing its review, using an ISO 8601 UTC timestamp. Recovery uses the same timestamp from the saved review. Pulse and weekly sync resolve database targets through the same configuration: `TEST_DATABASE_URL` for `local-test` (default `127.0.0.1:57422`), `DATABASE_URL` or the checkout's `.env.local` for `local` (default `127.0.0.1:54322`), and `PRODUCTION_DATABASE_URL` or the checkout's `.env.production.local` for `production`. Pulse calls the existing admin review/apply functions over that database connection, so it does not need separate Pulse API credentials or a production API origin.

Add this optional block to `agent.config.json` and replace the folder ID with the ID from its Drive URL.

```json
{
  "pulseImport": {
    "folderId": "YOUR_DRIVE_FOLDER_ID",
    "processedFolderId": "YOUR_PROCESSED_FOLDER_ID",
    "scheduling": { "enabled": false, "intervalSeconds": 300 }
  }
}
```

Enable the Drive API for a service account and share the source and Processed folders with that account as an Editor when `processedFolderId` is configured. Moving files requires the Drive write scope and permission to move the source files; Shared Drives may require a Content manager role. Without `processedFolderId`, Viewer access and the read-only scope remain sufficient. Save the downloaded service-account JSON as `secrets/pulse-drive-service-account.json`. Git ignores this local directory. If this file is absent, the agent also accepts the existing `GOOGLE_APPLICATION_CREDENTIALS` environment variable.

Place a supported spreadsheet directly inside the folder and run `npm run pulse_import_agent:drive-check`. A `verified` result confirms that the agent listed the folder and obtained CSV from a spreadsheet. A `folder-readable` result confirms listing when the folder has no supported spreadsheet. The command only reads Drive and does not need Supabase credentials.

The database connection must have permission to enter the `authenticated` role and the target must contain an admin user. Pulse checks both before calling the admin functions. Use `--target local` or `--target production` to select another database; omitting `--target` selects `local-test`.

Run `npm run pulse_import_agent:run -- --dry-run` to review files already in the folder. `npm run pulse_import_agent:run` then processes eligible spreadsheets directly inside that folder, oldest first. Downloads and converted CSVs may be up to 2 MiB. With `pulseImport.processedFolderId` configured, the agent moves each successfully imported and independently verified original into that destination folder. Dry runs, validation failures, unresolved imports, duplicate uploads, and no-change files remain in the source folder. Files previously recorded as successful are also moved if still in the source. Move failures are reported separately in `moves` and `pendingMoves`; later runs retry them without reapplying the import, including when a timed-out move already removed the file from the source. Omitting the destination keeps files in place. To poll automatically, enable `pulseImport.scheduling` and start `npm run pulse_import_agent:watch`. The watcher polls immediately, then at the configured interval while the process remains running. Windows Task Scheduler can also invoke the one-shot `run` command on an external schedule.

The agent records successful and skipped Drive IDs and SHA-256 hashes of the extracted CSV before adding the start time. Renames, edits to a processed Drive file, and byte-identical CSV exports are skipped. Upload a corrected file under a fresh Drive ID for a new import. Include Pulse IDs in the worksheet for updates to existing posts. Keep the same runtime state directory for all Pulse runs against a target so they share the ledger and lock.

Run `npm run pulse_import_agent:status` to see the latest report and pending recoveries. Each run writes a JSON report and JSON Lines log under `runtime/logs/pulse_import_agent/`. The ledger under `runtime/state/pulse_import_agent/` retains reviewed row IDs and payloads while an apply is unresolved. Keep that directory private. Routine runs recover pending work and retry transient reads. `npm run pulse_import_agent:run -- --retry-failed` rechecks recorded validation failures and unresolved holds. A confirmed apply with mismatched readback remains on hold until the intended row state can be verified. The command exits `0` on completion, `1` if attention is required with zero successful imports, or `2` for mixed success.
