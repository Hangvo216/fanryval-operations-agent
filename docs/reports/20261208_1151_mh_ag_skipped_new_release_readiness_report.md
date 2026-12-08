# MH + AG — Centralized Skipped New Auto Review: Release Readiness Report

Timestamp: 2026-12-08 11:51 ET (Updated 2026-12-08 12:15 ET)  
Executed from: AG (`A:\CODING\fanryval-operations-agent`) with read/test access to MH (`A:\CODING\music-history`).

---

## 1. Executive Summary & Verdicts

| Gate | Verdict | Summary |
|---|---|---|
| **Step 1 — Final Release-Readiness Audit** | **PASS** | Architecture, centralized policy, narrow RPCs, permissions, and isolated release candidate commits (MH `ee7b61ab`, AG `fb5f501`) verified. Documented MH browser runtime limitation (`probeVideo = null`, no `yt-dlp` in browser). |
| **Step 2 — Local Integration & Test Verification** | **PASS** | AG typecheck, AG unit tests (9/9), MH Vitest (32/32), MH CLI tests (21/21), MH ESLint (0 errors), MH pgTAP (2 files / 28 tests on `127.0.0.1:57422`), `Admin-69` real browser-to-DB Playwright (1/1), and bounded `yt-dlp` smoke all PASS. All E01–E14 criteria PASS. |
| **Step 3 — Production Preflight (Read-Only)** | **COMPATIBLE (PENDING OWNER BACKUP CHECK)** | Production migration ledger (`260` applied vs `262` local) has **zero drift** and **zero unrelated pending migrations**—only the 2 feature migrations are pending. Prerequisites (`admin_is_current_user`, `service_auto_delete_skipped_new_reviews`) exist and `service_role` has no broad `private` schema grant. Backup/PITR freshness requires owner confirmation. |
| **Overall Release Recommendation** | **CONDITIONAL GO** | Ready for Step 4–5 approval once the owner confirms Supabase production backup freshness / PITR window. |
| **Steps 4–5 — Production Rollout & Smoke** | **NOT AUTHORIZED / NOT RUN** | Stopped at Mandatory Approval Gate. No production writes, migrations, deployments, or pushes were performed. |

---

## 2. Candidate Scope, Revisions & Working-Tree Hygiene

### AG (`A:\CODING\fanryval-operations-agent`)
- **Release Candidate Commit SHA:** `fb5f501` (parent `22a11c379413b4c1cd29ac763fe4d841f5af5e20`)
- **Intended Feature Files:**
  - `backend/skipped-new-auto-review-agent.ts`
  - `backend/skipped-new-auto-review-control.ts`
  - `backend/skipped-new-auto-review-policy.ts`
  - `backend/database-target.ts`
  - `tests/skipped-new-auto-review-agent.test.ts`
- **Unrelated Working-Tree Changes (MUST EXCLUDE):** `backend/config.ts`, `backend/control-center-data.ts`, `backend/marketing-*.ts`, `backend/pulse-drive.ts`, `backend/qa-*.ts`, `docs/qa/*`, `tests/marketing-agent.test.ts`, `tests/qa-context.test.ts`, `README.md`, untracked requirement/prompt `.md` files, and untracked `=`.

### MH (`A:\CODING\music-history`)
- **Release Candidate Commit SHA:** `ee7b61ab` (parent `0ac85f3cbbf6798fbf20faebbb57f8cade0c6dba`)
- **Intended Feature Files & Migrations (committed):**
  - `supabase/migrations/20261207233600_skipped_new_auto_review_agent_integration.sql`
  - `supabase/migrations/20261208111500_centralized_skipped_new_auto_review_policy.sql`
  - `supabase/tests/skipped_new_auto_review_agent_test.sql`
  - `supabase/tests/centralized_skipped_new_auto_review_policy_test.sql`
  - `src/admin/skippedNewAutoReviewPolicy.js`
  - `src/admin/youtubeReviewService.js`
  - `src/admin/YoutubeVideoReviewPage.jsx`
  - `src/admin/YoutubeVideoReviewPage.test.jsx`
  - `scripts/auto-review-skipped-new.js`
  - `scripts/__tests__/auto-review-skipped-new.test.js`
  - `tests/admin/admin.spec.js` (`Admin-69`)
- **Unrelated Working-Tree Changes (MUST EXCLUDE):** `docs/qa/*`, `src/components/*`, `src/pages/*`, `supabase/functions/marketing-worker/*`, `tests/guest/*`, `tests/signedin/*`, `tests/README_playwright.md`, `tests/muse-id-registry.js`, `tests/production-journeys.config.js`, `public/badges/overall/*`, `1517235965203.jpg`, `20261207_2319_mh_skipped_new_auto_review_requirements.md`.

---

## 3. Architecture, Runtime & Permission Audit (Step 1)

| Area | Status | Evidence |
|---|---|---|
| **MH Admin Button Runtime** | **PASS (WITH LIMITATION)** | `YoutubeVideoReviewPage.jsx` -> `runIndependentSkippedNewAutoReview` (`youtubeReviewService.js`) -> `admin_get_active_skipped_new_auto_review_policy` -> `admin_start_skipped_new_auto_review_run` -> `admin_fetch_skipped_new_auto_review_candidates` -> `admin_apply_skipped_new_auto_review_results` -> `admin_finish_skipped_new_auto_review_run`. No AG invocation, no queue-only polling. **Runtime limitation:** Runs in the browser (`probeVideo = null`), so it cannot execute `yt-dlp`. Blocked-keyword and stored short-duration (`<60s`, non-intro/outro) deletes persist immediately; candidates requiring external availability/duration probes safely record `pending` / `transient_error` (`completed: false`, `auto_review_filter_version = NULL`) for retry via AG CLI/Control Center or MH CLI (`scripts/auto-review-skipped-new.js`). |
| **AG CLI / Control Center Path** | **PASS** | `executeSkippedNewAutoReview` loads one policy snapshot via `service_get_active_skipped_new_auto_review_policy`, compiles via `compileAutoReviewPolicy`, starts direct runs via `service_start_skipped_new_auto_review_run` (no raw `INSERT INTO private.*`), fetches candidates, evaluates with `yt-dlp` (`2026.11.23` verified on host), applies in batches, reconciles persisted counts, and calls `service_finish_skipped_new_auto_review_run`. |
| **Centralized Policy & Immutability** | **PASS** | `private.skipped_new_auto_review_policies` enforces `is_active` single-active partial unique index, `BEFORE UPDATE` immutability trigger (`22023`), RLS enabled (`service_role` only), seeded with `skipped-new-auto-review-v1`. Active hardcoded rules removed from both MH and AG runtimes. |
| **Permissions & Status Semantics** | **PASS** | `has_schema_privilege('service_role', 'private', 'USAGE') = false` verified on both `local-test` and `production`. `service_*` RPCs granted only to `service_role`; `admin_*` RPCs guarded by `public.admin_is_current_user()`. Deletions transition `review_status = 'delete'` via `service_auto_delete_skipped_new_reviews` (no physical deletion). |
| **Duration Reuse & Probe Counters** | **PASS** | Valid stored `duration_seconds` is reused (`needDuration: false`, zero duration-specific `yt-dlp` lookups); missing/invalid duration uses single combined fallback (`needDuration: true`). `availabilityProbes` and `probeAttempts` tracked separately. |
| **Known Policy False-Positive Risks** | **UNCHANGED** | Broad keywords (`live`, `beat`, `review`, `dance`, `highlight`) and upcoming-live/offline stream patterns (`: offline.`, `this live event will begin`) preserved unchanged per scope. |

---

## 4. Test Execution Results & E01–E14 Matrix (Step 2)

### Executed Commands (2026-12-08)

| Command | Target / Type | Exit | Result |
|---|---|---|---|
| `npm run typecheck` (AG) | Static (`tsc --noEmit`) | 0 | **PASS** |
| `node --test tests/skipped-new-auto-review-agent.test.ts` (AG) | Unit (injected probes/control) | 0 | **PASS** (9 passed, 0 failed, 0 skipped) |
| `npx vitest run src/admin/csvImportUtils.test.js src/admin/YoutubeVideoReviewPage.test.jsx` (MH) | Unit (mocked RPCs) | 0 | **PASS** (32 passed, 0 failed, 0 skipped) |
| `npx eslint src/admin/skippedNewAutoReviewPolicy.js ...` (MH) | Static lint | 0 | **PASS** (0 errors) |
| `node --test scripts/__tests__/auto-review-skipped-new.test.js` (MH) | Unit (MH CLI) | 0 | **PASS** (21 passed, 0 failed, 0 skipped) |
| `npx supabase test db supabase/tests/skipped_new_auto_review_agent_test.sql supabase/tests/centralized_skipped_new_auto_review_policy_test.sql --db-url "postgresql://postgres:postgres@127.0.0.1:57422/postgres?sslmode=disable"` (MH) | Real DB pgTAP (`local-test`) | 0 | **PASS** (2 files, 28 tests passed) |
| `yt-dlp --no-warnings --skip-download --no-playlist --print id "https://www.youtube.com/watch?v=jNQXAC9IVRw"` | Actual external runtime | 0 | **PASS** (`jNQXAC9IVRw`) |
| `yt-dlp --no-warnings --skip-download --no-playlist --print "%(id)s %(duration)s" "https://www.youtube.com/watch?v=jNQXAC9IVRw"` | Actual external runtime | 0 | **PASS** (`jNQXAC9IVRw 19`) |
| `npx playwright test --project=chromium tests/admin/admin.spec.js -g "Admin-69"` (MH) | Real Browser-to-DB E2E | 0 | **PASS** (1 passed, 28.0s) |

### Revised E01–E14 Acceptance Matrix

| ID | Status | Evidence Type & Notes |
|---|---|---|
| E01 | **PASS** | Real DB (`127.0.0.1:57422`) MH & AG independent runs passed (`1996cd25-...`, `7471a319-...`), and `Admin-69` real browser-to-DB Playwright run passed (28.0s). |
| E02 | **PASS** | Real DB (`local-test`) + pgTAP (14/14) confirm shared `service_fetch_skipped_new_auto_review_candidates` selection. |
| E03 | **PASS** | Real DB (`local-test`) + pgTAP confirm `review_status='delete'` via `service_auto_delete_skipped_new_reviews` with no physical deletion. |
| E04 | **PASS** | Real DB (`local-test`) + pgTAP confirm completed pending rows retain `pending` and record active `auto_review_filter_version`. |
| E05 | **PASS** | Real DB (`local-test`) + AG unit tests confirm transient/incomplete outcomes leave `auto_review_filter_version=NULL` and remain retryable. |
| E06 | **PASS** | Real DB (`local-test`) confirms same-version completed pending rows skipped across MH and AG. |
| E07 | **PASS** | Real DB (`local-test`) controlled bump to `v2-test` re-opened eligible pending rows without code edits; `v1` restored. |
| E08 | **PASS** | Real DB (`local-test`) + pgTAP confirm manually kept/deleted rows are not reopened. |
| E09 | **PASS** | Real DB (`local-test`), dedicated pgTAP (`centralized_skipped_new_auto_review_policy_test.sql`, 14/14), and AG unit test confirm immutability (`22023`), single-active index (`23505`), and fail-closed `INVALID_AUTO_REVIEW_POLICY`. |
| E10 | **PASS** | AG unit test confirms dry-run performs 0 writes (`writeCalls === 0`, `persisted === null`). |
| E11 | **PASS** | Real DB (`local-test`) + AG unit tests confirm reconciled persisted counts, partial failure reporting, and separate `availabilityProbes`/`probeAttempts`. |
| E12 | **PASS** | MH Vitest (32/32) and `Admin-69` Playwright (1/1, real browser-to-DB independent MH run + manual review controls + Master page check) passed. |
| E13 | **PASS** | AG unit tests confirm fail-closed `LOCAL_TARGET_MISCONFIGURED`; `has_schema_privilege('service_role', 'private', 'USAGE') = false` verified on `local-test` and `production`. |
| E14 | **PASS** | Independent MH and AG entry points retained; no duplicate hardcoded active policy, queue-only dependency, scheduler, or polling worker. |

### Playwright Impact Assessment
- **Affected Master Spec:** `tests/admin/admin.spec.js` (`Admin-69`).
- **Required Update:** Replace stale queue-only mocks (`admin_get_skipped_new_auto_review_status` polling) with assertions covering independent MH execution (`admin_get_active_skipped_new_auto_review_policy`, `admin_start_skipped_new_auto_review_run`, `admin_fetch_skipped_new_auto_review_candidates`, `admin_apply_skipped_new_auto_review_results`, `admin_finish_skipped_new_auto_review_run`), progress/completion/error banners, persisted counts, and a real local browser-to-database flow plus manual review regression.

---

## 5. Production Preflight & Migration Compatibility (Step 3 — Read-Only)

- **Sanitized Production Target:** `postgres@db.lbpbeyrckxnwdehcyutf.supabase.co:5432/postgres`
- **Migration Ledger Comparison:**
  - Production applied: `260`
  - Local `supabase/migrations`: `262`
  - Remote-only (drift): `0` (`[]`)
  - Local-only (pending): **Exactly 2** (no unrelated pending migrations):
    1. `20261207233600_skipped_new_auto_review_agent_integration.sql`
    2. `20261208111500_centralized_skipped_new_auto_review_policy.sql`
- **Current Production Schema State:**
  - `private.skipped_new_auto_review_runs`: Not yet created
  - `private.skipped_new_auto_review_policies`: Not yet created
  - New `service_*` / `admin_*` skipped_new_auto_review RPCs: Not yet created
  - Prerequisite RPCs present: `public.admin_is_current_user`, `public.service_auto_delete_skipped_new_reviews`
  - `has_schema_privilege('service_role', 'private', 'USAGE')`: `false`
- **Backup / Recovery Status:** **UNVERIFIED (OWNER ACTION REQUIRED)** — Supabase backup freshness and PITR recovery window could not be verified via SQL read-only inspection and must be confirmed in the Supabase Dashboard before Step 4.

---

## 6. Prioritized Release Blockers

| Priority | Blocker | Owner | Status |
|---|---|---|---|
| **P0 (B1)** | `scripts/__tests__/auto-review-skipped-new.test.js` failed (9/21 tests, `INVALID_AUTO_REVIEW_POLICY`). | MH | **RESOLVED** (21/21 pass, ESLint 0 errors, committed in `ee7b61ab`). |
| **P0 (B2)** | `Admin-69` in `tests/admin/admin.spec.js` was stale and unexecuted. | MH | **RESOLVED** (updated to real browser-to-DB flow, 1/1 pass in 28.0s, committed in `ee7b61ab`). |
| **P0 (B3)** | Dirty working trees in AG and MH contained unrelated changes. | AG + MH | **RESOLVED** (isolated feature commits MH `ee7b61ab` and AG `fb5f501`; unrelated files preserved). |
| **P1 (B4)** | Production backup freshness / PITR recovery window not yet confirmed. | Owner | **OPEN** — Confirm latest Supabase backup / PITR status in Supabase Dashboard before approving Step 4. |
| **P2 (B5)** | No dedicated pgTAP test for `20261208111500_centralized_skipped_new_auto_review_policy.sql`. | MH | **RESOLVED** (`centralized_skipped_new_auto_review_policy_test.sql` added, 14/14 pass, committed in `ee7b61ab`). |

---

## 7. Database-First Rollout & Rollback Runbook (For Future Approval Only)

### Step 4 — Database Migration (Requires Separate Explicit Approval)
1. Re-verify `supabase_migrations.schema_migrations` still has only `20261207233600` and `20261208111500` pending and confirm fresh backup/PITR.
2. Apply migrations in order (`20261207233600` -> `20261208111500`) using the supported MH migration workflow (`npx supabase db push` after explicit approval).
3. Read-only post-migration verification: confirm both versions in `schema_migrations`, `skipped-new-auto-review-v1` active in `private.skipped_new_auto_review_policies`, all `service_*`/`admin_*` RPC signatures, and `has_schema_privilege('service_role', 'private', 'USAGE') = false`.

### Step 5 — Application Deployment & Controlled Smoke (Requires Separate Explicit Approval)
1. Deploy clean MH frontend candidate and AG candidate (in either order once Step 4 is verified).
2. Run AG `--dry-run` against `production` first (`--limit 5`) and confirm 0 status/metadata writes.
3. For any mutating production smoke, require explicit approval of exact candidate scope/limit, executor, and expected policy version (`skipped-new-auto-review-v1`). Note that MH browser button has no dry-run mode and cannot run `yt-dlp`.

### Operational Stop & Rollback
- **Stop execution:** Do not click MH Admin Auto Review button; do not invoke AG CLI/Control Center. No scheduler or background worker exists to disable.
- **Rollback:** Revert MH frontend / AG code if needed. Retain `private.skipped_new_auto_review_policies`, `private.skipped_new_auto_review_runs`, and `auto_review_*` metadata; never auto-revert `review_status = 'delete'` or edit `schema_migrations` history.
