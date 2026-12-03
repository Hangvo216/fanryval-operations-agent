# Moving Master / Skipped New Agent Implementation Plan

- **Timestamp:** `2026-12-02 22:16:00 -05:00` (local)
- **Target Repository:** `fanryval-operations-agent`
- **Orchestrated Repositories:** `music-history` (`scripts/export-master-skipped-new.js`), `music-history-youtube-channel-import` (`verified_movement.py`)

---

## 1. Discovered Cross-Repository Architecture & Interfaces

### `fanryval-operations-agent` (`weekly_sync_agent` reference)
- **Runtime:** Node >= 24.14 executing TypeScript directly (`node backend/cli.ts`, `node --test tests/*.test.ts`, `tsc --noEmit` with `erasableSyntaxOnly` and `verbatimModuleSyntax`).
- **Config (`backend/config.ts`):** `loadConfig`, `validateConfig`, `storagePaths`, `AgentError`, `requireValue`, `errorCode`, `isWithin`, `resolvePhysical`.
- **Checkpoints & Locking (`backend/checkpoint.ts`):** `atomicWriteFile` (`wx` + `fsyncSync` + `renameSync`), `acquireScopeLock` (PID + hostname + `updatedAt` heartbeat + stale lock recovery).
- **Subprocess Transport (`backend/supervisor-process.ts`, `backend/supervisor.ts`):** `runSupervisorProcess`, `supervisorAdapter` (`--status-json`), `parseSupervisorStatus`.
- **Preflight (`backend/preflight.ts`):** Static filesystem & SHA-256 fingerprint checks (existing `preflight()` tests expect exact 5 fingerprints for `weekly_sync_agent`, so movement preflight will be added as a separate `movementPreflight()` without altering the 5-fingerprint contract).

### `music-history` (on branch `anti/moving_agent` at `A:/CODING/music-history-antigravity`)
- **CLI:** `node scripts/export-master-skipped-new.js [--workflow master|skipped_new|both] [--out-dir <dir>] [--history-dir <dir>] [--execution-id <id>] [--timestamp YYYYMMDD_HHMMSS] [--dry-run] [--resume] [--local|--prod] [--page-size N] [--batch-size N]`
- **Database tables:** `public.master_export` (Workflow A) and `public.skip_new_export` (Workflow B), joined through `youtube_song_review_queue` to `artists.youtube_channel`, acknowledged via `exported_at`.
- **Output:** Timestamped CSVs (`YYYYMMDD_HHMMSS_move_to_master.csv`, `YYYYMMDD_HHMMSS_move_to_skipped_new.csv`) with columns `id,youtube_channel,youtube_id`, independent checkpoints in `--history-dir`, and a single stdout JSON envelope.

### `music-history-youtube-channel-import` (`master`)
- **CLI:** `py -3 verified_movement.py <to_master|to_skipped_new> --input-csv <path> --execution-id <id> --output-dir <dir> [--music-root <path>] [--dry-run] [--resume] [--retry-unresolved] [--json]`
- **Behavior:** Acquires `weekly_sync_state/weekly_sync.guard` and `music/.csv_writer.guard`, replays `.movement_journal`, creates pre-execution snapshots, moves records, recovers missing records from `music/backups` / `music/backup`, verifies active files via reread, writes attempt artifacts under `<output-dir>/<execution-id>/<workflow>/attempt-NNNN/`, and emits a single JSON report (`COMPLETED`/`NO_OP` exit 0, `PARTIALLY_COMPLETED` exit 2, `FAILED` exit 1).

---

## 2. Planned Changes

### 2.1 Configuration & Preflight (`backend/config.ts`, `backend/preflight.ts`, `agent.config.example.json`)
- Add optional `movement` configuration section to `AgentConfig` (`exportCheckout`, `exportEntryPoint`, `movementCheckout`, `movementEntryPoint`, `musicRoot`, `subprocessTimeoutMs`, `maxRetries`, `retryDelayMs`, `lockStaleMs`), defaulting `exportCheckout` to `importer.checkout` and `movementCheckout` to `sync.checkout` so all existing `weekly_sync_agent` configs remain 100% valid.
- Add `supportedMovementCommands(config)` and `movementPreflight(config, root)` to verify `scripts/export-master-skipped-new.js` and `verified_movement.py` exist inside their respective checkouts without symlinks/traversal.

### 2.2 Shared-Resource Locking (`backend/resource-lock.ts`, `backend/autonomous.ts`)
- Extract/implement a shared-resource lock helper (`acquireSharedMusicLock`) using `acquireScopeLock` under `<stateDirectory>/locks/music_root_<sha256>.lock.json` (keyed by physical `music` root).
- Update `weekly_sync_agent` (`backend/autonomous.ts`) to acquire this shared-resource lock whenever `config` is provided and the run touches `config.sync.checkout` CSVs (`mode === 'normal'` or test selections inside `config.sync.checkout`).
- Have `moving_master_skipped_new_agent` acquire:
  1. Agent singleton lock (`moving_master_skipped_new_agent/agent.lock.json`)
  2. Shared-resource music root lock (`locks/music_root_<sha256>.lock.json`)
  3. Per-execution lock (`moving_master_skipped_new_agent/executions/<id>/execution.lock.json`)
- Before mutating movement files, also check `weekly_sync_state/weekly_sync.lock` and `supervisorAdapter(config).status()` (when available) so movement never collides with an active or unrecovered weekly sync.

### 2.3 Movement Orchestrator (`backend/movement-agent.ts`, `backend/movement-types.ts`, `backend/movement-report.ts`)
- **Execution ID & Directory:** Local timestamp `YYYYMMDD_HHMMSS` (with collision suffix only if needed on fresh run), rooted at `<stateDirectory>/moving_master_skipped_new_agent/executions/<executionId>/`.
- **Recovery & Resume:**
  - Detect incomplete previous executions on fresh runs; resume unfinished interrupted work using existing CSVs first without letting permanently unresolved records (`MISSING_EVERYWHERE`, `INVALID_INPUT`, `INVALID_BACKUP_RECORD`, `DATA_CONFLICT`, `CONFLICTING_MOVEMENT_DIRECTION`) indefinitely block new pending exports.
  - Support explicit `--resume`, `--retry-failed`, and `--execution-id <id>`.
- **Stage Execution (A01–A06, B01–B06):**
  - Export via `export-master-skipped-new.js` (`--out-dir <execDir>/exports --history-dir <execDir>/export_history --execution-id <id> --timestamp <YYYYMMDD_HHMMSS>`).
  - Verify CSV existence, SHA-256 checksum, and `exported_at` acknowledgment. Never delete, overwrite, or regenerate acknowledged CSVs on resume.
  - Detect conflicting `(youtube_channel, youtube_id)` pairs present in both Workflow A and Workflow B; mark them as conflicting (`CONFLICTING_MOVEMENT_DIRECTION`), preserve original CSVs untouched, and pass conflict-filtered `workflow_*/movement_input.csv` to downstream movement so execution order never picks a winner.
  - Execute Workflow A (`to_master`) then Workflow B (`to_skipped_new`) sequentially via `verified_movement.py`.
  - Bounded retries for transient infrastructure/subprocess errors; no loop retries for permanent data conflicts.
  - Strict verification of `movement_verification_report.json`, `execution_manifest.json` input SHA-256, execution ID, all input export IDs, status validity, backup recovery evidence, and count reconciliation.
  - Materialize `workflow_a/` and `workflow_b/` artifacts while retaining all `movement_artifacts/<id>/<workflow>/attempt-NNNN/` folders.
- **Consolidated Reports:** Generate `verification_report.json` and `verification_summary.md` with all 17 required metrics per workflow and overall, plus duration, retry counts, CSV paths, backup recovery summary, failed/error log paths, and previous execution recovery status.

### 2.4 CLI & Package Scripts (`backend/cli.ts`, `package.json`)
- Add commands:
  - `moving_master_skipped_new_agent:run` (`--workflow all|move-to-master|move-to-skipped-new`, `--target local-test|local|production`, `--resume`, `--retry-failed`, `--execution-id <id>`, `--dry-run`, `--config <path>`)
  - `moving_master_skipped_new_agent:status` (read-only)
  - `moving_master_skipped_new_agent:history` (read-only)
  - `moving_master_skipped_new_agent:summary` (read-only)
  - `moving_master_skipped_new_agent:preflight`
- Add matching `package.json` scripts.

### 2.5 Unit & Integration Tests (`tests/movement-agent.test.ts`, `tests/movement-integration.test.ts`)
- Unit & orchestration tests using controlled temporary fixtures and mock Node/Python subprocess scripts covering all 19 required scenarios (cross-repo orchestration, both workflows, independent workflows, empty exports, partial export failures, CSV persistence before ack, resume after ack, resume after partial movement, automatic backup recovery, failed record retries, conflicting movement directions, duplicate execution prevention, shared-resource locking with `weekly_sync_agent`, stale lock recovery, invalid subprocess results, invalid verification reports, consolidated counts, dry-run/read-only status, and final state reconciliation).
- Integration test exercising real `export-master-skipped-new.js` (if available or against temp/local-test DB fixture) + real `verified_movement.py` against an isolated fixture `music_root` directory (no live production mutations).

### 2.6 Documentation & Implementation Report
- Update `README.md` (and/or dedicated `docs/moving_master_skipped_new_agent.md`) with setup, configuration, CLI commands, directory structure, recovery, verification interpretation, retries, locking, and limitations.
- Create timestamped implementation report `YYYYMMDD_HHMMSS_moving_master_skipped_new_agent_implementation.md`.

---

## 3. Playwright Tests
- `fanryval-operations-agent` is a Node.js TypeScript CLI and backend orchestrator (`node --test tests/*.test.ts`) with a static HTML dashboard (`backend/dashboard-server.ts`) and no Playwright test suite (`playwright` is not a dependency in `package.json`).
- No existing Playwright specs in `tests/signedin/*` or elsewhere are applicable to `moving_master_skipped_new_agent`. All automated verification for this feature is implemented in Node's native test runner (`tests/movement-agent.test.ts`, `tests/movement-integration.test.ts`) and TypeScript typechecking (`npm run typecheck`).
