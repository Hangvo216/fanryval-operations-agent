# FanRyval Operations Agent

Lightweight orchestrator for autonomous weekly YouTube synchronization, guarded database import, independent readback reconciliation, and execution reporting.

## Commands

Configure an admin operator through the process environment (`FANRYVAL_IMPORT_EMAIL`, `FANRYVAL_IMPORT_PASSWORD`, and `FANRYVAL_IMPORT_API_KEY`). Credentials are used in memory and omitted from summaries.

```powershell
# Configuration and static preflight
npm run config:init
node backend/cli.ts config:check
npm run preflight

# Normal Mode (weekly YouTube sync -> status check -> expected counts -> import -> DB readback -> reconcile -> summary)
node backend/cli.ts operations:normal

# Test Mode (bypasses YouTube sync, defaults to local test database)
node backend/cli.ts operations:test --master <absolute-master-path>
node backend/cli.ts operations:test --skipped <absolute-skipped-path>
node backend/cli.ts operations:test --master <absolute-master-path> --skipped <absolute-skipped-path>

# Scheduled autonomous watch mode
node backend/cli.ts operations:watch
```

## Behavior

- **Normal Mode:** Runs the existing weekly YouTube synchronization supervisor, verifies terminal completion status, calculates expected new and updated database records, executes the guarded importer, independently queries the database via the authenticated preview RPC, reconciles expected versus actual counts, and records the execution summary to `runtime/logs/autonomous_normal_<id>.json`.
- **Test Mode:** Accepts `--master`, `--skipped`, or both, bypasses YouTube synchronization, defaults to the local test database (`local-test`), supports repeated idempotent executions, and records summaries to `runtime/logs/autonomous_test_<id>.json` with `mode: "test"`.
- **Production targeting:** Requires `--target production` along with `FANRYVAL_ENABLE_PRODUCTION=1`, `FANRYVAL_PRODUCTION_PIN_PATH`, `FANRYVAL_PRODUCTION_ORIGIN`, `FANRYVAL_PRODUCTION_IMPORT_EMAIL`, `FANRYVAL_PRODUCTION_IMPORT_PASSWORD`, and `FANRYVAL_PRODUCTION_IMPORT_API_KEY`.
- **Retries & notifications:** Recoverable transient failures in status/read/prepare steps are retried automatically; ambiguous mutations are never retried blindly. Operator notifications are emitted to `stderr` only on unrecoverable failures or unresolved count discrepancies.
