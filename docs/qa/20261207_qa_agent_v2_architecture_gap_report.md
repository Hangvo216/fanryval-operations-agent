# QA Agent V2 — Architecture Review and Gap Analysis

- **Date:** 2026-12-07
- **Repository (`ag`):** `a:\CODING\fanryval-operations-agent`
- **Branch / HEAD:** `main` @ `3985162529e38ef7f57800f754eee8b3ccd9b64d`
- **Working-Tree Status:** Dirty (uncommitted modifications across `README.md`, `agent.config.example.json`, `backend/cli.ts`, `backend/control-center-*.ts`, `backend/marketing-*.ts`, `backend/pulse-drive.ts`, `package.json`, `tests/dashboard.test.ts`, `tests/marketing-agent.test.ts`, plus untracked `backend/qa-*.ts`, `docs/qa/`, and prompt/requirement docs).
- **Companion Repository (`mh`):** `A:\CODING\music-history` (read-only inspection of `tests/README_playwright.md` and `docs/qa/QA_REMEDIATION_CONTRACT.md`).

---

## 1. Executive Summary & Readiness Verdict

The `ag` repository has a working v1 Muse QA batch orchestrator (`backend/qa-agent.ts`) and a standalone V2 routing/approval helper module (`backend/qa-routing.ts`), but the V2 routing engine is not wired into the orchestrator, CLI, or configuration schema. Mandatory human approval for `gpt-6.2-sol` is enforced only inside the `codex` branch of `backend/qa-providers.ts` and is completely bypassed in the `antigravity` branch, while per-bug `AWAITING_MODEL_APPROVAL` persistence, resume/rejection flows, escalation loops, and token/quota telemetry remain unintegrated. Before autonomous dynamic routing can be enabled, the approval gate must be closed across all providers and entry points, `qa.routing` configuration and per-bug lifecycle orchestration must be integrated into `backend/qa-agent.ts`, and requested model/effort IDs must be verified against local provider catalogs.

**Verdict: `PARTIALLY IMPLEMENTED`**

- **Why not `IMPLEMENTED BUT UNVERIFIED`:** `backend/qa-agent.ts` never imports or invokes `backend/qa-routing.ts`, `backend/config.ts` rejects any `qa.routing` config key, and `antigravity` invocations bypass `assertModelInvocationApproved`.
- **Why not `BLOCKED`:** The v1 orchestrator, contract validator (`backend/qa-contract.ts`), isolated workspace manager (`backend/qa-workspace.ts`), and core V2 routing primitives (`backend/qa-routing.ts`) already exist and provide a clear, low-risk integration path.

---

## 2. Current Architecture & Execution Flow

### 2.1 Representative Bug Trace (Actual Executable Path)

1. **CLI Intake (`backend/cli.ts:168-199`, `package.json:31-34`):** `qa_agent:run` parses `--use-codex`, `--use-ag`, `--mode`, `--resume-run`, `--reinvestigate`, `--dry-run`. No `--model`, `--effort`, `--single-model`, `--approve`, or `--reject` flags exist.
2. **Lock & Workspace (`backend/qa-agent.ts:185-258`, `backend/qa-workspace.ts:172-255`):** Acquires `runtime/state/qa_agent/run.lock.json`, validates `authorization`, blocks `remediate_confirmed` if any prior run is `reconciliation_required`, and creates/verifies an isolated MH branch (forbidding `A:\CODING\music-history`).
3. **Drive Discovery & Parsing (`backend/qa-agent.ts:268-326`, `backend/qa-drive.ts:56-120`, `backend/qa-parser.ts:117-505`):** Downloads latest completed Muse folder, stages reports/evidence, deterministically extracts `failed`/`blocked` cases from `.json`/`.csv`/`.md`, and computes `failure_fingerprint`.
4. **Deduplication (`backend/qa-agent.ts:328-354`):** Skips cases conclusively handled (`false_positive`, `already_resolved`, or `implemented` + `passed`) with identical `source_run_id`, `failure_fingerprint`, `evidence_hash`, and `base_revision`.
5. **Batch Partitioning & Provider Dispatch (`backend/qa-agent.ts:368-415`):** Partitions eligible cases into chunks of `maxBatchCases` (default `25`). If `>1` partition, forces `investigate_only`. Calls `runner.run(...)` **without** `model`, `reasoningEffort`, `bugId`, `attemptNumber`, or `modelApproval`.
6. **Provider Command Construction (`backend/qa-providers.ts:187-262`):**
   - `codex` branch (`:199-242`): Resolves `effectiveModel` / `effectiveEffort`, checks `requiresHumanModelApproval` + `assertModelInvocationApproved`, spawns `codex exec --sandbox <mode> -C <workspace> -o <lastMessagePath> [-m <model>] [-c model_reasoning_effort="<effort>"] -`.
   - `antigravity` branch (`:244-261`): Spawns `agy --sandbox --disable-slash-commands --mode <plan|accept-edits> --add-dir ... [--model ...] -p <prompt>`. **Does not check `requiresHumanModelApproval` or pass `reasoningEffort`.**
7. **Validation, Ledger & Reporting (`backend/qa-agent.ts:417-590`, `backend/qa-contract.ts:180-369`, `backend/qa-report.ts:53-262`):** Validates `result.json` against v1 schema, updates `ledger.json` and `deferred-queue.json`, and writes consolidated JSON/Markdown reports to `runtime/logs/qa_agent/`.

### 2.2 Execution-Flow Diagram

```mermaid
flowchart TD
  CLI["CLI: qa_agent:run (backend/cli.ts)"] --> LOCK["Acquire run.lock.json & Workspace (qa-agent.ts, qa-workspace.ts)"]
  LOCK --> DRIVE["Drive Discovery & Staging (qa-drive.ts)"]
  DRIVE --> PARSE["Parse .json/.csv/.md & Fingerprint (qa-parser.ts)"]
  PARSE --> DEDUP["Ledger Deduplication (qa-agent.ts:328-354)"]
  DEDUP --> BATCH["Partition by maxBatchCases=25 (qa-agent.ts:369-382)"]
  BATCH --> RUNNER["runner.run() — NO model/effort/bugId/approval passed (qa-agent.ts:406-415)"]
  RUNNER --> CODEX["codex branch (qa-providers.ts:199-242)\nChecks assertModelInvocationApproved"]
  RUNNER --> AGY["antigravity branch (qa-providers.ts:244-261)\nBYPASS: No approval check, no effort"]
  CODEX --> VALIDATE["validateQaResult() (qa-contract.ts:180-369)"]
  AGY --> VALIDATE
  VALIDATE --> PERSIST["ledger.json + deferred-queue.json + report.{json,md} (qa-agent.ts:556-588)"]

  ROUTING["backend/qa-routing.ts (ORPHANED FROM ORCHESTRATOR)\nclassifyQaBugCategory, resolveBugRoute,\ncomputeNextEscalationRoute, buildAttemptTelemetry,\nsave/loadAwaitingApprovalState"] -. "Not imported by qa-agent.ts" .-> BATCH
```

---

## 3. Requirements Gap Matrix

| Requirement | Current Behavior | Evidence | Status | Priority | Minimal Change |
|---|---|---|---|---|---|
| **Dynamic routing policy (13 categories + defaults)** | Implemented as pure functions/constants in `qa-routing.ts`, but never called by `qa-agent.ts`. | `backend/qa-routing.ts:68-179,252-336`; `backend/qa-agent.ts:1-46` | Partial | P1 | Wire `resolveBugRoute` into per-bug execution loop in `qa-agent.ts`. |
| **Centralized editable routing config (`qa.routing`)** | `validateQaConfig` strictly allowlists top-level `qa` keys and rejects `routing`; `resolveQaConfig` omits it. | `backend/config.ts:380-476`; `agent.config.example.json:38-64` | Missing | P1 | Extend `QaConfig`/`ResolvedQaConfig`, `validateQaConfig`, and `resolveQaConfig` with validated `routing` block. |
| **Mandatory approval for `gpt-6.2-sol` (all providers/modes)** | Enforced in `codex` branch of `qa-providers.ts` only; bypassed in `antigravity` branch; `qa-agent.ts` never passes `modelApproval` or `bugId`. | `backend/qa-providers.ts:220-261`; `backend/qa-routing.ts:212-239` | Partial | **P0** | Enforce `assertModelInvocationApproved` centrally before provider branching for all providers, aliases, and overrides. |
| **`AWAITING_MODEL_APPROVAL` persistence & queue** | Helper `save/loadAwaitingApprovalState` exists in `qa-routing.ts` (non-atomic `writeFileSync`), unused by `qa-agent.ts` or CLI. | `backend/qa-routing.ts:37-49,431-443`; `backend/qa-agent.ts:63-97` | Partial | **P0** | Persist per-bug approval queue atomically under `runtime/state/qa_agent/awaiting-approval.json`; expose CLI list/approve/reject commands. |
| **Approval scoping, consumption & stale-state check** | `QaModelApprovalGrant` checks `bugId`, `model`, `effort`, `attemptNumber`, `approvedBy`, but has no consumed-grant ledger, no `base_revision`/`evidence_hash` binding, and no stale-source check on resume. | `backend/qa-routing.ts:28-35,219-239` | Partial | **P0** | Add single-use grant ID/consumption tracking plus `base_revision` and `evidence_hash` verification before resuming. |
| **Unrelated bugs continue while one awaits approval** | Batch-level dispatch (`maxBatchCases=25`) cannot pause a single bug for approval while continuing others. | `backend/qa-agent.ts:369-415` | Missing | P1 | Dispatch routed remediation/investigation per bug (or per-route group) and skip `AWAITING_MODEL_APPROVAL` bugs without failing the run. |
| **Escalation loop (max 2 escalations, trigger filtering)** | `computeNextEscalationRoute` exists in `qa-routing.ts` but is never called; `qa-agent.ts` has no retry/escalation loop. | `backend/qa-routing.ts:338-379`; `backend/qa-agent.ts:383-509` | Partial | P1 | Add bounded per-bug attempt/escalation loop in `qa-agent.ts` with workspace patch isolation/review between attempts. |
| **Single-model benchmark / rollback mode & per-task override** | Supported in `resolveBugRoute`, not exposed in `agent.config.json` or `cli.ts`. | `backend/qa-routing.ts:56-66,272-279`; `backend/cli.ts:170-184` | Partial | P1 | Expose `qa.routing.mode` in config and `--routing-mode` / `--override-route` in CLI while preserving approval gate. |
| **Model/effort catalog verification (no silent substitution)** | `resolveSupportedRoute` exists, but if `catalog` is `undefined`/empty it passes any route through unverified; no provider catalog is loaded. | `backend/qa-routing.ts:181-210`; `backend/qa-providers.ts:220-260` | Partial | P1 | Require an explicit configured/verified provider model catalog; fail closed on unknown model/effort unless explicit fallback is configured. |
| **Token & quota telemetry + benchmark metrics** | `buildAttemptTelemetry` exists in `qa-routing.ts`, unused; `qa-providers.ts` does not parse token/quota usage from CLI output (`codex exec --json` not used). | `backend/qa-routing.ts:381-429`; `backend/qa-providers.ts:207-241` | Missing | P2 | Record per-attempt telemetry to JSONL/report; parse structured usage if exposed by CLI, else record `'unavailable'`. |
| **Unit tests for V2 routing & approval** | `tests/qa-routing.test.ts` does not exist. | `read_file` on `tests/qa-routing.test.ts` returned file not found. | Missing | P1 | Add focused unit tests for routing, approval bypass prevention, escalation limits, and telemetry. |

---

## 4. Approval Gate & Queue Lifecycle Findings

### 4.1 Bypass Risks
1. **Antigravity provider bypass (`backend/qa-providers.ts:244-261`):** `buildProviderCommand` calls `assertModelInvocationApproved` only inside `if (invocation.provider === 'codex')`. If `providers.antigravity.model` is set to `gpt-6.2-sol`, it executes with zero approval check.
2. **Case-sensitivity / alias bypass (`backend/qa-routing.ts:212-217`):** `requiresHumanModelApproval` uses exact array inclusion (`config.requireApprovalModels.includes(model)`). Variants like `GPT-6.2-SOL`, `openai/gpt-6.2-sol`, or whitespace-padded strings bypass the gate.
3. **Config-override bypass:** `requireApprovalModels` is a mutable field on `QaRoutingConfig` (`backend/qa-routing.ts:62`). If exposed in `agent.config.json`, removing `gpt-6.2-sol` from config would disable the mandatory gate. `gpt-6.2-sol` must be hardcoded as a non-removable protected model.
4. **Implicit default effort in `qa-providers.ts:229`:** When `effectiveEffort` is omitted on a `codex` invocation with `gpt-6.2-sol`, the gate checks `effort: effectiveEffort ?? 'medium'`, which could mismatch an approval grant if the provider's own default differs. Fail closed if `effort` is missing for an approval-gated model.

### 4.2 Queue Lifecycle & Recovery Risks
- **Non-atomic writes:** `saveAwaitingApprovalState` (`backend/qa-routing.ts:431-434`) uses `fs.writeFileSync` instead of `atomicWriteFile` (`backend/checkpoint.ts`), risking corruption on crash/restart.
- **No grant consumption tracking:** A `QaModelApprovalGrant` is not marked consumed after dispatch; re-running with the same `attemptNumber` could replay an old grant.
- **Stale evidence / source drift:** `QaAwaitingModelApprovalRecord` (`backend/qa-routing.ts:37-49`) does not store `base_revision` or `evidence_hash`. Resuming after MH `origin/main` or Muse evidence changes would apply a stale approval.
- **Duplicate dispatch / concurrency:** `run.lock.json` (`backend/qa-agent.ts:196`) prevents concurrent `qa_agent:run` processes, which is good, but per-bug state transitions (`AWAITING_MODEL_APPROVAL` -> `IN_PROGRESS` -> `RESOLVED`/`BLOCKED`) are not persisted per attempt, so a mid-run crash leaves no record of completed attempts or escalation counts.
- **Rejection / cancellation / escalation limit:** No persisted state distinguishes `REJECTED`, `CANCELLED`, or `ESCALATION_LIMIT_REACHED` from `AWAITING_MODEL_APPROVAL`, and no CLI command exists to transition them.

---

## 5. Model & Effort Compatibility Findings and Blockers

Non-invoking local CLI inspection performed on 2026-12-07:
- **Codex CLI:** `codex --version` returned `codex-cli 0.174.0` (newer than `0.117.0` noted in `docs/qa/README.md:68`). `codex exec --help` confirms `-m, --model <MODEL>`, `-c model_reasoning_effort="<effort>"`, `--sandbox <read-only|workspace-write>`, `-o <FILE>`, and `--json` (JSONL event stream).
- **Antigravity CLI (`agy`):** `agy --version` failed with `CommandNotFoundException` in the current shell (`PATH` does not contain `agy`, contradicting `docs/qa/README.md:71`).
- **Requested V2 model IDs (`gpt-6-luna`, `gpt-6.1-terra`, `gpt-5.6-terra`, `gpt-6-sol`, `gpt-6.2-sol`):** **UNVERIFIED.** Neither `codex exec --help` nor local repo config provides a verified model/effort catalog. `resolveSupportedRoute` (`backend/qa-routing.ts:195-197`) currently treats an absent catalog as "allow everything", which violates the requirement to fail closed on unverified routes.
- **Blockers:**
  1. No verified local model/effort catalog for `codex` or `agy` — must be explicitly configured and verified before enabling live dynamic routing.
  2. `agy` is unavailable on `PATH` in this environment and lacks `reasoningEffort` flag support in `backend/qa-providers.ts:244-261`.
  3. Both providers default to `remediationCapable: false` (`agent.config.example.json:55,61`) and have not completed read-only smoke verification (`docs/qa/README.md:85`).

---

## 6. Token Efficiency, Testing & Metrics Gaps

### 6.1 Efficiency & Context Gaps
- **Repeated pre-reading per batch/bug:** `buildExecutorPrompt` (`backend/qa-contract.ts:371-393`) instructs the model to read 7+ MH governance/testing docs on every invocation. Moving to per-bug routing without a compact, pre-extracted context brief will multiply input token overhead.
- **Batch-to-bug mismatch:** Sending up to 25 heterogeneous bugs in one `codex exec` call (`backend/qa-agent.ts:370`) prevents per-bug model routing and forces all bugs onto the highest-tier model.
- **Log cap:** `qa-providers.ts:10` caps stdout/stderr at 2 MiB, which is safe, but `codex exec` currently runs without `--json`, so structured token/usage events are not captured.

### 6.2 MH Testing Alignment (`A:\CODING\music-history\tests\README_playwright.md`)
- `ag` already enforces strict focused test command allowlisting in `isAllowedFocusedTestCommand` (`backend/config.ts:240-313`), covering Vitest unit (`src/`), Vitest integration (`tests/integration/`, `tests/security/`), Playwright guest/signed-in desktop (`--config=playwright.(guest|signedin).config.js --project=desktop <master-spec> -g "<CanonicalID>"`), Playwright Chromium (`--project=chromium`), and targeted ESLint.
- **Preserved MH rules:** Guest (`tests/guest/`), Signed-in (`tests/signedin/`), and Admin (`tests/admin/admin.spec.js`) separation; one canonical master spec per route/feature/progression/boundary; `<SuitePrefix>-<NN>` naming; targeted TDD; no duplicate spec files; static checks never count as runtime verification (`QA_REMEDIATION_CONTRACT.md:142`).
- **Gap:** `qa-agent.ts` does not distinguish flaky/infrastructure failures from product regressions when deciding whether to escalate, and `remediate_confirmed` has no automated pre-escalation patch isolation/revert check.

### 6.3 Metrics & Benchmark Readiness
- **Current state:** Zero token, quota, model/effort, escalation, or latency metrics are persisted in `ledger.json` or `QaConsolidatedReport` (`backend/qa-report.ts:16-51`).
- **Required definitions (for V2 telemetry):**
  - *Observation window:* Per `source_run_id` and rolling N-bug benchmark cohort.
  - *First-attempt resolution rate:* `(bugs with verified_fix on attempt 1) / (total eligible bugs attempted)`.
  - *Escalation rate:* `(bugs with escalation_count > 0) / (total eligible bugs attempted)`.
  - *Verification success rate:* `(attempts with test_outcome === 'passed') / (attempts where remediation_status === 'implemented')`.
  - *Regression rate:* `(verified fixes that later fail targeted/impacted checks) / (total verified fixes)`.
  - *Total tokens per verified fix:* `sum(input + output + reasoning tokens across all attempts including failed/escalated) / count(verified_fix)` — only computed when token counts are measured (never substitute `0` for `'unavailable'`).
- **Proposed representative fixed benchmark corpus (6–8 bugs, single-model vs. dynamic, identical verification):**
  1. 1 CSS/spacing/icon bug (`gpt-6-luna` low) — e.g., Explore/Artist card styling.
  2. 1 text/translation bug (`gpt-6-luna` low) — label/copy mismatch.
  3. 1 responsive layout or filtering/sorting bug (`gpt-6.1-terra` medium).
  4. 1 button/modal behavior bug (`gpt-5.6-terra` medium) — e.g., AuthDialog or modal close.
  5. 1 Blind Song audio or Mini Quiz gameplay bug (`gpt-6-sol` medium).
  6. 1 XP/badge or Supabase RPC bug (`gpt-6.2-sol` medium, approval-gated).
  7. 1 Auth/RLS or multiplayer sync bug (`gpt-6.2-sol` high, approval-gated).

---

## 7. Minimal Phased Implementation Proposal

### Phase 1 — Mandatory Safety & Approval Gate Hardening (Mandatory, P0)
- **Reuse:** `backend/qa-routing.ts` (`requiresHumanModelApproval`, `assertModelInvocationApproved`), `backend/qa-providers.ts` (`buildProviderCommand`), `backend/checkpoint.ts` (`atomicWriteFile`).
- **Changes:**
  - Normalize model IDs (lowercase, trim, strip provider prefix) and hardcode `gpt-6.2-sol` as non-removable in `requiresHumanModelApproval`.
  - Move `assertModelInvocationApproved` above provider branching in `buildProviderCommand` so both `codex` and `antigravity` fail closed; require explicit `effort` when approval is required.
  - Extend `QaModelApprovalGrant` with `grantId`, `baseRevision`, `evidenceHash`, and consumed-grant persistence using `atomicWriteFile`.
  - Add `tests/qa-routing.test.ts` verifying zero bypasses across `codex`, `antigravity`, single-model mode, overrides, fallbacks, and effort upgrades.
- **Acceptance check:** Unit tests prove `gpt-6.2-sol` cannot be invoked under any provider, alias, override, or mode without a fresh, matching, unconsumed approval grant.

### Phase 2 — Config, Per-Bug Routing & Approval Queue Lifecycle (Mandatory, P1)
- **Reuse:** `backend/config.ts` (`validateQaConfig`, `resolveQaConfig`), `backend/qa-routing.ts` (`resolveBugRoute`, `computeNextEscalationRoute`), `backend/qa-agent.ts` (`executeQaAgent`), `backend/cli.ts`.
- **Changes:**
  - Add validated `qa.routing` schema to `backend/config.ts` and `agent.config.example.json` (including `mode`, `singleModel`, `categories`, `maxEscalations`, `modelCatalog`, `fallbacks`).
  - Fail closed in `resolveSupportedRoute` when a provider catalog is missing or does not list the requested `(model, effort)` pair.
  - Refactor `qa-agent.ts` execution loop to route per bug, persist `AWAITING_MODEL_APPROVAL` bugs without blocking unrelated bugs, and support bounded escalation (max 2) with patch-state checks between attempts.
  - Add CLI subcommands/flags: `qa_agent:approve`, `qa_agent:reject`, `qa_agent:pending-approvals`, plus `--routing-mode` and `--override-route`.
- **Acceptance check:** Simulated multi-bug run pauses a `gpt-6.2-sol` bug in `AWAITING_MODEL_APPROVAL` while completing a `gpt-6-luna` bug; restart preserves state; rejection keeps bug blocked.

### Phase 3 — Telemetry, Efficiency & Benchmark Harness (Optional / Follow-up, P2)
- **Reuse:** `backend/qa-routing.ts` (`buildAttemptTelemetry`), `backend/qa-report.ts` (`buildConsolidatedReport`, `renderConsolidatedMarkdown`).
- **Changes:**
  - Optionally enable `codex exec --json` parsing to extract real token counts when exposed, recording `'unavailable'` otherwise.
  - Persist per-attempt telemetry to `runtime/logs/qa_agent/<run_id>-telemetry.jsonl` and add a routing/metrics summary section to consolidated reports.
  - Add a compact context-brief builder so per-bug invocations do not re-read all 7 MH docs unnecessarily.

---

## 8. Recommended Next Task, Unresolved Decisions & Limitations

- **Recommended Next Implementation Task:** Execute **Phase 1** (harden `backend/qa-routing.ts` + `backend/qa-providers.ts` approval gate across all providers/aliases/modes, add `tests/qa-routing.test.ts`, and verify with targeted unit tests after user authorization).
- **Unresolved Decisions:**
  1. Exact verified model/effort catalog supported by the user's `codex-cli 0.174.0` account and `agy` installation (including whether `gpt-6-luna`, `gpt-6.1-terra`, `gpt-5.6-terra`, `gpt-6-sol`, `gpt-6.2-sol` are valid API/CLI identifiers).
  2. Whether `antigravity` (`agy`) is in scope for V2 dynamic routing or if V2 should target `codex` only until `agy` PATH and effort flags are resolved.
  3. Whether per-bug escalation should `git checkout -- .` / stash failed patches automatically or pause for human review before retrying.
  4. Exact `allowed_change_scopes`, `allowed_test_commands`, and `allowed_test_environments` for live `remediate_confirmed` runs.
- **Limitations:** Static read-only review only. No tests, builds, provider smoke tests, or live model invocations were executed; runtime behavior of `codex-cli 0.174.0` and `agy` remains unverified.
