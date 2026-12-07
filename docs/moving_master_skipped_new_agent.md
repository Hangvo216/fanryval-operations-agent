# Moving Master / Skipped New Agent (`moving_master_skipped_new_agent`)

## Purpose

`moving_master_skipped_new_agent` orchestrates verified bidirectional record movements between active Master CSV files and Skipped New CSV files based on database review decisions staged in `master_export` and `skip_new_export`.

## Repository Responsibilities

- **`music-history` (`scripts/export-master-skipped-new.js`):** Queries pending `master_export` and `skip_new_export` rows (`exported_at IS NULL`), joins `youtube_song_review_queue` and `artists`, writes timestamp-prefixed export CSVs (`YYYYMMDD_HHMMSS_move_to_master.csv`, `YYYYMMDD_HHMMSS_move_to_skipped_new.csv`), validates CSV contents, updates `exported_at`, and reconciles interrupted exports.
- **`music-history-youtube-channel-import` (`verified_movement.py`):** Moves records between active Master (`music/master_done/done/`) and Skipped New (`music/update_logs/skipped_new/`) files, recovers missing records from `music/backups` / `music/backup`, maintains atomic journals and pre-execution snapshots, verifies destination/source state via active-file reread, and generates movement verification reports.
- **`fanryval-operations-agent` (`backend/movement-agent.ts`):** Coordinates locking, detects and resumes interrupted executions, invokes export and movement subprocesses sequentially, detects cross-workflow conflicts, retains all CSVs and downstream artifacts, validates and consolidates verification reports, and exposes CLI status/history/summary commands.

## Setup & Configuration

Reuse `agent.config.json` (generated via `npm run config:init`). By default:

- Export checkout defaults to `importer.checkout` (`scripts/export-master-skipped-new.js`).
- Movement checkout defaults to `sync.checkout` (`verified_movement.py`).

Optional `movement` block in `agent.config.json`:

```json
{
  "movement": {
    "exportCheckout": "A:/CODING/music-history",
    "exportEntryPoint": "scripts/export-master-skipped-new.js",
    "movementCheckout": "A:/CODING/music-history-youtube-channel-import",
    "movementEntryPoint": "verified_movement.py",
    "musicRoot": null,
    "subprocessTimeoutMs": 300000,
    "maxRetries": 2,
    "retryDelayMs": 250,
    "lockStaleMs": 900000
  }
}
```

Notes:
- Ensure `music-history` checkout configured for `exportCheckout` contains `scripts/export-master-skipped-new.js` (present on branch `anti/moving_agent`).
- Database targets use the same resolver as weekly sync and Pulse: `TEST_DATABASE_URL` for `local-test` (default `127.0.0.1:57422`), `DATABASE_URL` or `music-history/.env.local` for `local` (default `127.0.0.1:54322`), and `PRODUCTION_DATABASE_URL` or `music-history/.env.production.local` for `production`. The agent passes the selected URL to the export subprocess over stdin; no separate Supabase API key is needed.
- Run `npm run moving_master_skipped_new_agent:preflight` to verify filesystem readiness without executing exports or movements.

## CLI Commands

```powershell
# Static readiness check
npm run moving_master_skipped_new_agent:preflight

# Run both workflows (Workflow A then Workflow B) against local database
npm run moving_master_skipped_new_agent:run

# Run a specific workflow
node backend/cli.ts moving_master_skipped_new_agent:run --workflow move-to-master
node backend/cli.ts moving_master_skipped_new_agent:run --workflow move-to-skipped-new

# Target local-test or production
node backend/cli.ts moving_master_skipped_new_agent:run --target local-test
node backend/cli.ts moving_master_skipped_new_agent:run --target production

# Dry run (non-mutating preview: no DB updates, backups, or active CSV modifications)
node backend/cli.ts moving_master_skipped_new_agent:run --dry-run
node backend/cli.ts moving_master_skipped_new_agent:run --dry-run --execution-id 20261202_163000

# Resume incomplete execution or retry unresolved records
node backend/cli.ts moving_master_skipped_new_agent:run --resume
node backend/cli.ts moving_master_skipped_new_agent:run --retry-failed
node backend/cli.ts moving_master_skipped_new_agent:run --execution-id 20261202_163000 --resume
node backend/cli.ts moving_master_skipped_new_agent:run --execution-id 20261202_163000 --retry-failed

# Read-only status, history, and verification summary
npm run moving_master_skipped_new_agent:status
node backend/cli.ts moving_master_skipped_new_agent:status --execution-id 20261202_163000
npm run moving_master_skipped_new_agent:history
npm run moving_master_skipped_new_agent:summary
node backend/cli.ts moving_master_skipped_new_agent:summary --execution-id 20261202_163000
```

Exit codes for `moving_master_skipped_new_agent:run`:
- `0`: `COMPLETED`, `NO_OP`, or `DRY_RUN`
- `2`: `PARTIALLY_COMPLETED` (some records verified successful, some unresolved)
- `1`: `FAILED` or `INTERRUPTED`

## Execution Directory Structure

```text
runtime/state/moving_master_skipped_new_agent/
├── agent.lock.json
├── state_index.json
├── unresolved_records.json
└── executions/
    └── YYYYMMDD_HHMMSS/
        ├── execution.lock.json
        ├── execution_manifest.json
        ├── checkpoint.json
        ├── execution.log
        ├── error.log
        ├── exports/
        │   ├── YYYYMMDD_HHMMSS_move_to_master.csv
        │   └── YYYYMMDD_HHMMSS_move_to_skipped_new.csv
        ├── export_history/
        ├── movement_artifacts/
        │   └── YYYYMMDD_HHMMSS/
        │       ├── to_master/attempt-0001/...
        │       └── to_skipped_new/attempt-0001/...
        ├── workflow_a/
        │   ├── export_result.json
        │   ├── movement_verification_report.json
        │   ├── movement_verification_summary.md
        │   ├── record_verification.csv
        │   ├── successful_records.csv
        │   ├── failed_records.csv
        │   ├── backup_recovered_records.csv
        │   ├── missing_records.csv
        │   ├── movement.log
        │   └── movement_error.log
        ├── workflow_b/
        │   └── ...
        ├── verification_report.json
        └── verification_summary.md
```

Retained export CSVs in `exports/` are permanent and are never deleted, overwritten, or regenerated during resume.

## Recovery & Retry Behavior

- **Automatic interruption detection:** Fresh runs scan for unfinished interrupted executions (`PENDING`, `EXPORTING`, `EXPORTED`, `EXPORT_ACKNOWLEDGED`, `MOVING`, `VERIFYING`, or failed pre-verification/transient movement) and resume them using their retained CSVs before exporting new pending rows.
- **Permanent unresolved records:** Records ending in `MISSING_EVERYWHERE`, `DATA_CONFLICT`, `INVALID_INPUT`, `INVALID_BACKUP_RECORD`, or cross-workflow `CONFLICTING_MOVEMENT_DIRECTION` are preserved in `unresolved_records.json` and the execution's `failed_records.csv` / `missing_records.csv` / `conflicting_records.csv` without blocking unrelated new pending database exports. Use `--retry-failed --execution-id <id>` to re-attempt them later.
- **Transient retries:** Export and movement subprocesses retry bounded transient failures (timeouts, connection drops, busy locks) with exponential backoff (`maxRetries`, `retryDelayMs`). Permanent data conflicts are never retried in a loop within the same execution.
- **Stale running reconciliation:** Read-only `status` and `history` commands inspect `execution.lock.json` liveness; if a process terminated while `overallStatus === "RUNNING"`, it is reported as `INTERRUPTED` rather than `RUNNING`.

## Verification Report Interpretation

`verification_report.json` and `verification_summary.md` present side-by-side metrics for Workflow A, Workflow B, and Overall:
- **Verified successful outcomes:** `MOVED_SUCCESSFULLY` + `RECOVERED_FROM_BACKUP` + `ALREADY_IN_DESTINATION`.
- **Unresolved outcomes:** `MOVE_FAILED` + `BACKUP_RECOVERY_FAILED` + `MISSING_EVERYWHERE` + `DATA_CONFLICT` + `INVALID_INPUT` + `INVALID_BACKUP_RECORD` + cross-workflow `CONFLICTING_MOVEMENT_DIRECTION` + `invalidExportRecords`.
- The orchestrator validates downstream `movement_verification_report.json` and `execution_manifest.json` SHA-256 checksums, execution IDs, export ID coverage, backup recovery evidence, and count reconciliation before marking any workflow `COMPLETED`.

## Locking & Weekly Sync Guard Behavior

- Under the single-agent execution model, `weekly_sync_agent` is left untouched (no shared-resource lock file).
- `moving_master_skipped_new_agent` acquires:
  1. `agent.lock.json` (prevents concurrent movement agent runs).
  2. `executions/<id>/execution.lock.json` (marks execution ownership and enables stale `RUNNING` -> `INTERRUPTED` detection).
- Before mutating active files, the orchestrator checks `weekly_sync_state/weekly_sync.lock` and `weekly_sync.py --status-json`. Downstream `verified_movement.py` also enforces `weekly_sync_state/weekly_sync.guard` and `music/.csv_writer.guard`.
- Stale locks (dead local PID or expired heartbeat beyond `lockStaleMs`) are recovered automatically without taking ownership from live processes.

## Known Limitations

- Cross-repository filesystem locks apply to cooperating local processes sharing the resolved local `music` directory; external manual edits to CSV files while unlocked are detected as hash/journal mismatches rather than prevented.
- `scripts/export-master-skipped-new.js` currently lives on branch `anti/moving_agent` in `music-history-antigravity` and must be merged into `main` (or configured via `movement.exportCheckout`) before targeting the primary `music-history` checkout.
- Recurring scheduling is not enabled by default (`scheduling.enabled: false`).
