# AG — QA Permission Enforcement & Windows Provider Fix Verification Report

**Timestamp (local):** `2026-12-07 11:54 EST`  
**Target:** AG (`fanryval-operations-agent`)  
**AG Base Revision:** `863eaee36b089c609916a2731fa0191db17c1376` (corrections left uncommitted for review)  
**Verified MH Baseline (`origin/main`):** `759c8177deb3f3f64cabb064f93bfa0bf415cc18`  
**Verified MH Effective Origin:** `https://github.com/Hangvo216/music_history.git`  
**Source Instruction:** `20261207_1123_ag_qa_permission_and_provider_fixes.md`

---

## 1. Gate Summary

| Gate / Provider | Status | Summary |
|---|---|---|
| Gate 1 — MH Baseline & Contract | **PASS** | `A:\CODING\music-history-codex` fetched read-only; `origin/main` = `759c8177deb3f3f64cabb064f93bfa0bf415cc18`; origin = `https://github.com/Hangvo216/music_history.git`; all 5 required files verified as `100644 blob` in `origin/main`; working tree clean. |
| Gate 2 — AG Permission & Workspace Enforcement | **PASS** | `npm run typecheck` exit `0`; `node --test tests/qa-agent.test.ts` **10/10 pass** (exit `0`). |
| Gate 3 — Codex (Windows Live Probe) | **BLOCKED** | AG Windows launch defect (`ENOENT`) is **FIXED** and verified live (`node.exe` + `codex.js`, `codex-cli 0.117.0`, `Logged in using ChatGPT`, `shell: false`). Live `codex exec` is **BLOCKED** by Codex CLI 0.117.0 / ChatGPT account model incompatibility (`gpt-6-sol` HTTP 400 `model_not_in_accessible_catalog`; models cache decode error `unknown variant 'max'`). |
| Gate 3 — Antigravity | **BLOCKED** | `agy` CLI not found on `PATH`; `A:\CODING\music-history-antigravity` remains dirty with pre-existing untracked `20261130_171942_fail_blocked_diff_md/` and `public/badges/overall/` (untouched). |
| Gate 4 — Controlled Codex-only `investigate_only` Run | **NOT RUN** | Blocked by Gate 3 live Codex model/CLI error. No branch created on `A:\CODING\music-history-codex`. |

---

## 2. Defects Fixed, Changed Files & Regression Evidence

All unrelated dirty files (`README.md`, `backend/pulse-drive.ts`, `package.json`, and pre-existing untracked files) were preserved untouched.

### 2.1 Gate 2.1 — Strict Focused-Command Allowlist
- **Changed file:** `backend/config.ts`, `backend/qa-agent.ts`
- **Root cause:** `isAllowedFocusedTestCommand` previously used a permissive denylist that admitted broad suites (`npm run test:e2e`, `test:db:all`, `test:unit:ci`, etc.), arbitrary `node`/`npx` commands, and Playwright regex-expansion filters (`-g ".*"`).
- **Correction:** Replaced with a default-deny, tokenized structural allowlist matching MH `QA_REMEDIATION_EXECUTOR.md` Section 4.1:
  - Vitest unit (`npx vitest run src/...`) and integration (`npx vitest run --config vitest.integration.config.js tests/(integration|security)/...`)
  - Playwright guest/signedin desktop (`--config=playwright.(guest|signedin).config.js --project=desktop <spec> -g "<CanonicalID>"`) and root chromium (`--project=chromium <spec> -g "<CanonicalID>"`) with strict canonical ID filter (`/^[A-Za-z][A-Za-z0-9_-]*-\d+$/`)
  - Targeted ESLint (`npx eslint <concrete-files>`)
  - Exact contract validator (`validate-request`, `validate-result`) and `node --test scripts/__tests__/qa-remediation-contract.test.js`
  - Rejects shell metacharacters, globs, traversal, absolute paths, env assignments, production overrides (`PLAYWRIGHT_TARGET`, `fanryval`), and symlink/junction escapes when `workspaceDir` is supplied.
- **Regression evidence (fixture):** `tests/qa-agent.test.ts` verifies all 6 documented forms pass and all prohibited broad suites, regex expansions, migrations, env overrides, and shell injections fail.

### 2.2 Gate 2.2 — Exact MH Origin Identity Validation
- **Changed file:** `backend/qa-workspace.ts`
- **Root cause:** `prepareNewQaWorkspace` only checked that `origin` was non-empty, allowing wrong repositories, lookalike hosts, local paths, or `url.<base>.insteadOf` rewrites.
- **Correction:** Added `isAllowedMhOriginUrl` and `assertValidMhOrigin` validating both `git remote get-url origin` and effective `git ls-remote --get-url origin` against exact `github.com/Hangvo216/music_history` (canonical HTTPS or approved SSH with optional `.git`). Called before `git fetch` and during `verifyResumedQaWorkspace`.
- **Regression evidence (fixture):** `tests/qa-agent.test.ts` tests valid HTTPS/SSH forms, rejects wrong repos, lookalike hosts, HTTP, local paths, credentials, query strings, and `insteadOf` rewrites.

### 2.3 Gate 2.3 — Exact Baseline Contract Verification
- **Changed file:** `backend/qa-workspace.ts`
- **Root cause:** `REQUIRED_MH_CONTRACT_PATHS` omitted `scripts/qa-remediation-contract.js` and checked only the working tree instead of the resolved baseline commit.
- **Correction:** Added `scripts/qa-remediation-contract.js` to `REQUIRED_MH_CONTRACT_PATHS`. Added `verifyMhContractAtCommit(workspaceDir, revision)` using `git ls-tree --full-tree` to verify all 5 files are regular tracked blobs (`100644`/`100755`) in `baseRevision` before branch creation. Dry-run verifies the baseline commit without mutating branches or substituting working-tree files. Real runs confirm `HEAD === baseRevision` and regular non-symlink working-tree files after checkout.
- **Regression evidence (fixture):** `tests/qa-agent.test.ts` verifies all 5 paths in `baseRevision` and distinguishes baseline commit presence from deleted working-tree files.

### 2.4 Gate 3 — Windows Codex Launch & Read-Only Result Collection
- **Changed file:** `backend/qa-providers.ts`
- **Root cause:** `spawn('codex', ..., { shell: false })` failed with `ENOENT` on Windows because `codex` is installed as npm shims (`C:\nvm4w\nodejs\codex.cmd`). Additionally, `--sandbox read-only` does not allow provider file writes even with `--add-dir`.
- **Correction:**
  - Added `resolveProviderExecutable` to resolve Windows `.cmd` npm shims to `node.exe` + the installed `.js` entrypoint (or `.exe` directly) while preserving `shell: false`, argument arrays, and non-Windows behavior. Rejects untrusted relative paths, shell metacharacters, and missing executables (`QA_PROVIDER_EXECUTABLE_NOT_FOUND`).
  - In `investigate_only` mode for Codex, uses `--sandbox read-only` without `--add-dir`, passes `-o <lastMessagePath>`, and captures/validates JSON via `extractJsonResultFromOutput` to write only to `resultPath`.
- **Regression evidence (fixture):** `tests/qa-agent.test.ts` tests Windows shim resolution with spaces in paths, missing/unsafe executable rejection, JSON extraction, and a real Node fixture run through `createCliProviderRunner` with `shell: false`.

---

## 3. Exact Verification Commands & Results

### Gate 1 (Actual Runtime — Read-Only)
- `git -C A:\CODING\music-history-codex remote get-url origin` -> exit `0` (`https://github.com/Hangvo216/music_history.git`)
- `git -C A:\CODING\music-history-codex fetch origin main` -> exit `0`
- `git -C A:\CODING\music-history-codex rev-parse origin/main` -> exit `0` (`759c8177deb3f3f64cabb064f93bfa0bf415cc18`)
- `git -C A:\CODING\music-history-codex status --short` -> exit `0` (clean)
- `git -C A:\CODING\music-history-codex ls-tree -r --full-tree origin/main -- docs/qa/QA_REMEDIATION_CONTRACT.md docs/qa/QA_REMEDIATION_EXECUTOR.md docs/qa/schemas/qa-remediation-request.v1.schema.json docs/qa/schemas/qa-remediation-result.v1.schema.json scripts/qa-remediation-contract.js` -> exit `0` (all 5 `100644 blob`)

### Gate 2 (Fixture / Static)
- `npm run typecheck` -> exit `0`
- `node --test tests/qa-agent.test.ts` -> exit `0` (**10 tests, 10 pass, 0 fail**)

### Gate 3 (Actual Runtime Probes)
- `node "C:\nvm4w\nodejs\node_modules\@openai\codex\bin\codex.js" --version` -> exit `0` (`codex-cli 0.117.0`)
- `node "C:\nvm4w\nodejs\node_modules\@openai\codex\bin\codex.js" login status` -> exit `0` (`Logged in using ChatGPT`)
- Live AG runner probe (`resolveProviderExecutable('codex')` -> `C:\nvm4w\nodejs\node.exe` + `C:\nvm4w\nodejs\node_modules\@openai\codex\bin\codex.js`, `shell: false`, `--sandbox read-only`):
  - Process launched cleanly (no `ENOENT`).
  - Disposable workspace remained untouched (`[".git", "README.md"]`).
  - Failed at OpenAI API layer (exit `1`):
    - `ERROR codex_core::models_manager::manager: failed to refresh available models: ... unknown variant 'max'`
    - `ERROR: {"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The 'gpt-6-sol' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found","subreason":"model_not_in_accessible_catalog"}}`
- Antigravity check:
  - `Get-Command agy -All` -> not found.
  - `git -C A:\CODING\music-history-antigravity status --short --untracked-files=all` -> dirty (`20261130_171942_fail_blocked_diff_md/` and `public/badges/overall/`, untouched).

---

## 4. Readiness Verdicts

- **Codex Investigation (`investigate_only`):** **BLOCKED** — AG launcher and Gate 2 controls are fixed and verified, but live `codex exec` cannot complete until the installed Codex CLI / configured model (`gpt-6-sol`) is updated or configured to a model supported by the ChatGPT account, allowing Gate 3 live sandbox/result-collection and Gate 4 to complete.
- **Antigravity Investigation (`investigate_only`):** **BLOCKED** — `agy` CLI is not installed/on `PATH`, and `A:\CODING\music-history-antigravity` has pre-existing untracked files.
- **Autonomous Remediation (`remediate_confirmed`):** **BLOCKED / DISABLED** — Requires Gate 3 and Gate 4 investigation readiness plus separate authorization.

---

## 5. Exact Next User Actions

1. **Unblock Codex live execution (Gate 3 & Gate 4):** Update the installed `@openai/codex` CLI (to fix the `unknown variant 'max'` models catalog decode error) or configure a ChatGPT-supported Codex model in `config.json` (`qa.providers.codex.model`) / `~/.codex/config.toml`, then re-run Gate 3 live probe and Gate 4 Codex-only `investigate_only`.
2. **Unblock Antigravity (optional, separate):** Install/expose the `agy` CLI on `PATH` and clean or archive the untracked `20261130_171942_fail_blocked_diff_md/` and `public/badges/overall/` directories in `A:\CODING\music-history-antigravity`.
3. **Review AG edits:** Inspect the uncommitted AG changes in `backend/config.ts`, `backend/qa-workspace.ts`, `backend/qa-agent.ts`, `backend/qa-providers.ts`, and `tests/qa-agent.test.ts`.
