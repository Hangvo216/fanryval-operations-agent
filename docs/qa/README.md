# AG — Muse QA Investigation & Remediation Orchestrator

Manually triggered orchestrator in AG that discovers the latest completed Muse.ai test-result folder on Google Drive, stages reports and evidence, deterministically extracts `failed` and `blocked` cases, deduplicates conclusively handled failures, invokes a selected coding provider (`codex` or `antigravity`) in MH under MH's v1 contract (`docs/qa/QA_REMEDIATION_CONTRACT.md` and `docs/qa/QA_REMEDIATION_EXECUTOR.md`), persists ledger/deferred state, and writes consolidated Markdown + JSON reports.

## Commands

```powershell
# Preview Drive discovery, parsing, and deduplication without invoking a coding provider
npm run qa_agent:run -- --dry-run

# Run investigation using Codex (default mode is investigate_only)
npm run qa_agent:run -- --provider codex --mode investigate_only

# Force re-investigation of previously skipped cases
npm run qa_agent:run -- --provider codex --reinvestigate

# Target an explicit isolated MH worktree
npm run qa_agent:run -- --provider codex --workspace A:\CODING\music-history-qa-worktree

# Inspect latest status, run history, open deferred queue, and pending model approvals
npm run qa_agent:status
npm run qa_agent:history
npm run qa_agent:deferred
npm run qa_agent:pending-approvals

# Approve or reject a paused GPT-6.2 Sol model request
npm run qa_agent:approve -- --bug <BUG_ID> --approved-by <YOUR_NAME>
npm run qa_agent:reject -- --bug <BUG_ID> --approved-by <YOUR_NAME> --reason "<REASON>"

# Dynamic routing vs single-model benchmark/rollback mode (Codex only; agy excluded from auto-routing)
npm run qa_agent:run -- --use-codex --routing-mode dynamic
npm run qa_agent:run -- --use-codex --routing-mode single_model
npm run qa_agent:run -- --use-codex --override-route gpt-6-sol:medium
```

Exit codes: `0` on `completed`, `2` on `partial`, `1` on `failed`, `blocked`, or `reconciliation_required`.

## Configuration (`agent.config.json`)

Add the optional `qa` block (placeholders shown; never commit real folder IDs or secrets):

```json
{
  "qa": {
    "museParentFolderId": "YOUR_MUSE_PARENT_DRIVE_FOLDER_ID",
    "completionMarkerFile": "run-summary.json",
    "workspaceDir": "A:/CODING/music-history",
    "defaultProvider": "codex",
    "defaultMode": "investigate_only",
    "authorization": {
      "allowed_change_scopes": [],
      "allowed_test_commands": [],
      "allowed_test_environments": []
    },
    "maxBatchCases": 25,
    "maxEvidenceBytes": 10485760,
    "maxReportBytes": 5242880,
    "providers": {
      "codex": {
        "executable": "codex",
        "timeoutMs": 900000,
        "remediationCapable": false
      },
      "antigravity": {
        "executable": "agy",
        "timeoutMs": 900000,
        "remediationCapable": false
      }
    }
  }
}
```

Google Drive access reuses AG's existing service-account credentials (`secrets/pulse-drive-service-account.json` or `GOOGLE_APPLICATION_CREDENTIALS`) with **read-only** scope (`https://www.googleapis.com/auth/drive.readonly`). Drive credentials and operational secrets are stripped from child coding-provider environments.

## Provider Read-Only Smoke Procedure (Do Not Run Without Authorization)

1. **Codex (`codex-cli 0.117.0` verified on PATH):**
   - Inspect version/help: `codex --version` and `codex exec --help`.
   - Read-only smoke test (when authorized): invoke `codex exec --sandbox read-only -C <MH_WORKSPACE> --add-dir <TEMP_RESULT_DIR> --color never -` with a synthetic single-case `investigate_only` request and verify `result.json` passes `validateQaResult`.
2. **Google Antigravity (`agy 1.5.25` verified at `%LOCALAPPDATA%\agy\bin\agy.exe`, present in User `PATH`):**
   - Inspect version/help: `agy --version` and `agy --help`.
   - Read-only smoke test (when authorized): invoke `agy --sandbox --disable-slash-commands --mode plan --add-dir <TEMP_RESULT_DIR> -p <PROMPT>` with a synthetic single-case `investigate_only` request and verify `result.json` passes `validateQaResult`.
   - Keep `providers.antigravity.remediationCapable: false` until the read-only smoke test and sandbox enforcement are verified.

## Dynamic Model Routing (V2 — Codex Only)

- **Verified Codex catalog (`codex-cli 0.174.0`):** `gpt-6-luna` (`low`), `gpt-6.1-terra` (`medium`), `gpt-5.6-terra` (`medium`), `gpt-6-sol` (`medium`). `gpt-6.2-sol` (`medium`, `high`) is marked `unverified_approval_required` and is never invoked or probed without explicit human approval.
- **Fail-closed routing:** `resolveSupportedRoute` rejects missing/empty catalogs and unverified `(model, effort)` combinations unless an explicit supported fallback is configured.
- **Mandatory `gpt-6.2-sol` approval gate:** Enforced centrally in `buildProviderCommand` across all providers, aliases/prefixes, overrides, fallbacks, and `single_model` mode. Unapproved `gpt-6.2-sol` bugs pause in `runtime/state/qa_agent/awaiting-approval.json` (`AWAITING_MODEL_APPROVAL`) while unrelated eligible bugs continue. Approval grants are single-use and bound to `bugId`, `model`, `effort`, `attemptNumber`, `baseRevision`, and `evidenceHash`.
- **Provider availability:** `codex` is enabled for automatic routing. `antigravity` (`agy`) is marked unavailable in the current environment and excluded from automatic routing while preserving its integration for future use.
- **Telemetry:** Per-attempt routing and token usage (parsed from `codex exec --json` when exposed, or `'unavailable'`) is written to `runtime/logs/qa_agent/<run_id>-telemetry.jsonl` and summarized in the consolidated report.

## Compact QA Context & Token Optimization

- **Default (`contextMode: "optimized"`):** `backend/qa-context.ts` assembles a deterministic, content-fingerprinted Core Policy Brief (~1,000–1,200 est. tokens) plus bug-specific domain context derived from `classifyQaBugCategory` and bug metadata (`ui_route_responsive`, `gameplay`, `progression_rewards`, `database_security`, `admin_crosscutting`), ordered as a stable core prefix followed by domain context and compact invocation payload.
- **Caching & invalidation:** Core extracts are cached in-memory by workspace path and SHA-256 content fingerprints of tracked MH sources (including `.agents/AGENTS.md`), invalidating automatically on any file or dirty working-tree change.
- **Fail-closed & fallback (`contextMode: "full"`):** Missing mandatory MH sources (`AGENTS.md`, `docs/qa/QA_REMEDIATION_EXECUTOR.md`, `docs/qa/QA_REMEDIATION_CONTRACT.md`) fail closed in `assembleQaContext` (`QA_CONTEXT_MISSING_MANDATORY_SOURCE`) and automatically fall back to legacy full-context source loading in `buildProviderCommand`. To force the legacy full-context workflow explicitly, set `qa.contextMode: "full"` in `agent.config.json` or `QA_CONTEXT_MODE=full` in the environment.

## Recovery & Reconciliation

- State and staged runs live under `runtime/state/qa_agent/` (`ledger.json`, `deferred-queue.json`, `run.lock.json`, `runs/<run_id>/`).
- Consolidated reports live under `runtime/logs/qa_agent/` (`<run_id>.json`, `<run_id>.md`, `latest.json`).
- If a provider times out, crashes, or returns invalid output during `remediate_confirmed`, AG marks the run `reconciliation_required` and blocks further mutating runs until the operator inspects `git status` / `git diff` in MH and preserves or resolves changes.

## Outstanding Blockers & Decisions

- **Muse Drive folder & report format:** `museParentFolderId`, actual Muse report file format, and completion marker remain unconfirmed. Deterministic `.json` and `.csv` adapters are provided as v1 scaffolding.
- **Provider smoke verification:** Neither provider has been smoke-tested against live MH yet; `remediationCapable` defaults to `false`.
- **Permissions & workspace:** `allowed_change_scopes`, `allowed_test_commands`, `allowed_test_environments`, and isolated MH worktree policy remain unapproved. Default remains `investigate_only` with empty authorization lists.
