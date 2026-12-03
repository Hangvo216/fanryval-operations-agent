# FanRyval Operations Agent

Lightweight orchestrator for autonomous weekly YouTube synchronization, guarded database import, independent readback reconciliation, and execution reporting.

## Commands

Database connections are reused from `music-history` (`.env.local` / `127.0.0.1:54322` for `local`, `127.0.0.1:57422` for `local-test`, and `.env.production.local` / `PRODUCTION_DATABASE_URL` for `production`). No admin email, password, API key, or NTFS ACL pin setup is required.

```powershell
# Configuration and static preflight
npm run config:init
node backend/cli.ts config:check
npm run preflight

# Normal Mode (weekly YouTube sync -> status check -> expected counts -> import -> DB readback -> reconcile -> summary)
node backend/cli.ts weekly_sync_agent:normal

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

# Recovery & partial re-run examples (also supported on weekly_sync_agent:test)
npm run weekly_sync_agent:normal -- --resume
npm run weekly_sync_agent:normal -- --from prepare
npm run weekly_sync_agent:normal -- --from execute
npm run weekly_sync_agent:normal -- --from readback
npm run weekly_sync_agent:normal -- --restart
npm run weekly_sync_agent:normal -- --skip-sync
```

## Checkpoints, Recovery & Reporting

- **Persistent Checkpoints (`CP-01`–`CP-06`):** Progress is saved atomically after each stage (`CP-01` Sync dispatch, `CP-02` Sync verification, `CP-03` Plan preparation, `CP-04` Database import, `CP-05` Database readback, `CP-06` Final report) under `runtime/state/weekly_sync_agent/<isoWeek>/<scopeKey>/`.
- **Automatic Resume:** Re-running `weekly_sync_agent:normal` or `weekly_sync_agent:test` within the same ISO week automatically resumes from the first incomplete checkpoint after validating saved artifacts (`plan.json` SHA-256). Completed weeks exit cleanly without repeating work.
- **Live Reports:** `checkpoint.json` and human-readable `report.md` are updated atomically throughout execution with step timings, retry counts, errors, committed-import history, and recommended recovery commands.
- **Safeguards:** Concurrent runs in the same `(week, mode, target, channel/selection)` scope are blocked by `lock.json` with automatic stale-lock recovery. `--from` and `--restart` invalidate downstream checkpoints while preserving committed-import history.

## Behavior

- **Normal Mode:** Runs the existing weekly YouTube synchronization supervisor, verifies terminal completion status, calculates expected new and updated database records, executes the guarded importer, independently queries the database via the authenticated preview RPC, reconciles expected versus actual counts, and records the execution summary to `runtime/logs/autonomous_normal_<id>.json`.
- **Test Mode:** Accepts `--master`, `--skipped`, or both, bypasses YouTube synchronization, defaults to the local test database (`local-test`), supports repeated idempotent executions, and records summaries to `runtime/logs/autonomous_test_<id>.json` with `mode: "test"`.
- **Production targeting:** Run `npm run weekly_sync_agent:normal -- --target production` (or `node backend/cli.ts weekly_sync_agent:normal --target production`). It reuses `PRODUCTION_DATABASE_URL` from the environment or `music-history-codex/.env.production.local` and executes via the existing database import pipeline without separate production email/password/pin environment variables.
- **Retries & notifications:** Recoverable transient failures in status/read/prepare steps are retried automatically; ambiguous mutations are never retried blindly. Operator notifications are emitted to `stderr` only on unrecoverable failures or unresolved count discrepancies.
