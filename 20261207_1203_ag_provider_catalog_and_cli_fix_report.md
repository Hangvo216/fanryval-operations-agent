# AG — Codex Model Catalog & Antigravity CLI Blocker Report

**Timestamp (local):** `2026-12-07 12:03 EST`  
**Target:** AG (`fanryval-operations-agent`) only (changes left uncommitted for review)  
**AG Base Revision:** `863eaee36b089c609916a2731fa0191db17c1376`  
**Source Instruction:** `20261207_1200_ag_provider_catalog_and_cli_fix.md`

---

## 1. Gate 3 Provider Status (Separate)

| Provider | CLI / Launch Readiness | Live Execution & Sandbox Readiness | MH Workspace Readiness |
|---|---|---|---|
| **Codex** | **PARTIAL** — Windows `shell: false` launch (`node.exe` + `codex.js`) verified; `codex-cli 0.117.0` installed (`Logged in using ChatGPT`), but outdated vs latest npm `0.174.0` and fails to decode `"max"` reasoning effort in models catalog. | **BLOCKED (awaiting user model/effort selection & CLI update approval)** — Live `codex exec` failed with HTTP 400 `model_not_in_accessible_catalog` for inherited `gpt-6-sol`. | **READY** — `A:\CODING\music-history-codex` clean at `759c8177deb3f3f64cabb064f93bfa0bf415cc18`. |
| **Antigravity** | **BLOCKED** — `agy` CLI is not installed / not present on `PATH` (separate from Antigravity IDE / App GUI). | **NOT RUN** — Blocked by missing `agy` CLI. | **BLOCKED (dirty)** — `A:\CODING\music-history-antigravity` has pre-existing untracked `20261130_171942_fail_blocked_diff_md/` and `public/badges/overall/` (preserved untouched). |

---

## 2. Codex Investigation & Root Causes

1. **Catalog decode error (`unknown variant 'max'`):**
   - **Installed CLI:** `@openai/codex` `0.117.0` (supports only `none | minimal | low | medium | high | xhigh`).
   - **Proposed update:** `@openai/codex` `0.174.0` (latest on npm).
   - **Cause:** Both the live OpenAI models API response and `~/.codex/models_cache.json` (written by the newer Codex Desktop app `26.1120.6357.0`) now include `"max"` and `"ultra"` reasoning effort levels, which `0.117.0` cannot deserialize.
2. **HTTP 400 `model_not_in_accessible_catalog` for `gpt-6-sol`:**
   - **Cause:** `~/.codex/config.toml` sets `model = "gpt-6-sol"` and `model_reasoning_effort = "medium"`. AG did not hardcode `gpt-6-sol`; it inherited the user's global `~/.codex/config.toml` because no explicit model/effort was configured in AG. Under `codex-cli 0.117.0` + ChatGPT auth, the API rejects `gpt-6-sol` with HTTP 400 `model_not_in_accessible_catalog`.

### Discoverable Codex Models (`~/.codex/models_cache.json` for this ChatGPT account)

| Exact CLI Model ID | Visibility | Default Effort | Supported Reasoning Efforts | Status |
|---|---|---|---|---|
| `gpt-6.2-sol` | `list` | `low` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | catalog-confirmed (not yet live-verified) |
| `gpt-6.2-astra` | `list` | `low` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | catalog-confirmed (not yet live-verified) |
| `gpt-6.1-terra` | `list` | `low` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | catalog-confirmed (not yet live-verified) |
| `gpt-6.1-sol` | `list` | `low` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | catalog-confirmed (not yet live-verified) |
| `gpt-6-astra` | `list` | `low` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | catalog-confirmed (not yet live-verified) |
| `gpt-6-sol` | `list` | `medium` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | catalog-confirmed (HTTP 400 on `codex-cli 0.117.0`) |
| `gpt-6-luna` | `list` | `medium` | `low`, `medium`, `high`, `xhigh`, `max` | catalog-confirmed (not yet live-verified) |
| `gpt-5.6-luna` | `list` | `medium` | `low`, `medium`, `high`, `xhigh`, `max` | catalog-confirmed (not yet live-verified) |
| `gpt-5.6-sol` | `hide` | `low` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | catalog-confirmed (hidden, not yet live-verified) |
| `gpt-5.6-terra` | `hide` | `medium` | `low`, `medium`, `high`, `xhigh`, `max`, `ultra` | catalog-confirmed (hidden, not yet live-verified) |
| `gpt-reserve` | `hide` | `medium` | `low`, `medium`, `high`, `xhigh`, `max` | catalog-confirmed (hidden, not yet live-verified) |
| `codex-auto-review` | `hide` | `medium` | `low`, `medium`, `high`, `xhigh`, `max` | catalog-confirmed (hidden, not yet live-verified) |

### AG Configuration Keys & Example Invocation
- **Config keys (`config.json`):**
  - `qa.providers.codex.model` (exact CLI model ID, e.g. `"gpt-6.2-sol"`)
  - `qa.providers.codex.reasoningEffort` (`"none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"`; requires `model` to be set or fails closed with `QA_PROVIDER_EFFORT_REQUIRES_MODEL`)
- **Emitted Codex CLI flags:**
  - `-m <model> -c model_reasoning_effort="<reasoningEffort>"`

---

## 3. Antigravity CLI (`agy`) Discovery

- **Official executable:** `agy` (confirmed via official `antigravity-guide` -> `references/cli.md`; configured via `~/.gemini/antigravity-cli/settings.json`; separate from the Antigravity IDE / App GUI).
- **PATH check:** `C:/Users/nguye/.gemini/antigravity/bin`, `C:\Users\nguye\AppData\Roaming\Antigravity\bin`, and `C:\Users\nguye\AppData\Local\Programs\Antigravity IDE\bin` are on `PATH`, but none of `agy`, `agy.exe`, `agy.cmd`, `antigravity`, `antigravity.exe`, or `antigravity.cmd` were found by `Get-Command`.
- **Workspace check:** `A:\CODING\music-history-antigravity` remains dirty with pre-existing untracked `20261130_171942_fail_blocked_diff_md/` and `public/badges/overall/` (untouched).

---

## 4. AG Files Changed & Verification

- **Changed files (uncommitted):**
  - `backend/qa-types.ts`: Added `QaReasoningEffort` and `reasoningEffort` on `QaProviderConfig` / `ResolvedQaConfig`.
  - `backend/config.ts`: Added strict `model` and `reasoningEffort` validation (fail-closed if `reasoningEffort` is set without `model`).
  - `backend/qa-providers.ts`: Emits `-m <model>` and `-c model_reasoning_effort="<effort>"` for Codex; fails closed if `reasoningEffort` lacks `model`.
  - `tests/qa-agent.test.ts`: Added focused tests for valid model+effort pair, missing-model failure, invalid effort, and invalid model ID.
- **Static check:** `npm run typecheck` -> **PASS** (exit `0`).
- **Focused unit tests:** `node --test tests/qa-agent.test.ts` -> **PENDING USER APPROVAL**.

---

## 5. Decisions & Approvals Needed Before Proceeding

1. **Run focused AG unit tests:** Approve running `node --test tests/qa-agent.test.ts`.
2. **Global Codex CLI update:** Approve updating `@openai/codex` from `0.117.0` to `0.174.0` (`npm install -g @openai/codex@0.174.0`) to resolve the `"max"` catalog decode error.
3. **Select Codex model & reasoning effort:** Choose your preferred exact CLI `model` ID and `reasoningEffort` from the table above so I can run the minimal disposable-fixture Gate 3 read-only sandbox probe.
4. **Antigravity (optional, separate):** Install the official `agy` CLI (per `https://antigravity.google/docs/cli/reference.md`) and clean/archive the untracked files in `A:\CODING\music-history-antigravity`.
