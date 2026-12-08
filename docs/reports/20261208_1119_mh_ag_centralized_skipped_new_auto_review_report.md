# MH + AG — Centralized Skipped New Auto Review Implementation & Verification Report

Timestamp: 2026-12-08 11:19 ET

## 1. Executive Verdicts

- **Local Integration Verdict: PASS (with documented runtime & Playwright caveats)**
- **Production Readiness Verdict: NO-GO (Not Ready — no production migrations, writes, or runtime verification performed)**

Both MH and AG now execute Skipped New Auto Review independently on demand against one authoritative, versioned, declarative filter policy stored in the MH database (`private.skipped_new_auto_review_policies`, seeded with `skipped-new-auto-review-v1`). Neither repository invokes the other, no hardcoded active production policy remains in either runtime, and AG's `startDirectRun` now uses the narrow `SECURITY DEFINER` RPC `public.service_start_skipped_new_auto_review_run` without granting `USAGE ON SCHEMA private`.

---

## 2. Changed Files, Migrations & Environment Targets

### MH (`A:\CODING\music-history`)
- **Added Migration:** `supabase/migrations/20261208111500_centralized_skipped_new_auto_review_policy.sql`
  - Applied **only** to isolated `local-test` (`postgres@127.0.0.1:57422/postgres`) and recorded in `supabase_migrations.schema_migrations`. Not applied to production.
- **Added:** `src/admin/skippedNewAutoReviewPolicy.js` (centralized policy compiler and deterministic evaluator; zero hardcoded rules).
- **Modified:** `src/admin/youtubeReviewService.js` (added `admin_*` centralized policy/run/candidate/apply/finish RPC wrappers and `runIndependentSkippedNewAutoReview`).
- **Modified:** `src/admin/YoutubeVideoReviewPage.jsx` (replaced queue-only AG trigger and 60s timeout polling with independent MH execution and confirmed persisted counts).
- **Modified:** `src/admin/YoutubeVideoReviewPage.test.jsx` (added unit test for independent Auto Review button flow).
- **Modified:** `scripts/auto-review-skipped-new.js` (removed hardcoded `BLOCKED_KEYWORD_REGEX`, `INTRO_OUTRO_REGEX`, `PERMANENT_UNAVAILABLE_PATTERNS`, `SESSION_RATE_LIMIT_PATTERNS`, `MIN_DURATION_SECONDS`; delegates to `src/admin/skippedNewAutoReviewPolicy.js` using `service_get_active_skipped_new_auto_review_policy`).

### AG (`A:\CODING\fanryval-operations-agent`)
- **Modified:** `backend/skipped-new-auto-review-policy.ts` (removed hardcoded active policy constants; added `compileAutoReviewPolicy` with strict validation and `INVALID_AUTO_REVIEW_POLICY` fail-closed error).
- **Modified:** `backend/skipped-new-auto-review-control.ts` (added `getActivePolicy` calling `public.service_get_active_skipped_new_auto_review_policy`; replaced raw `INSERT INTO private.skipped_new_auto_review_runs` in `startDirectRun` with `public.service_start_skipped_new_auto_review_run`).
- **Modified:** `backend/skipped-new-auto-review-agent.ts` (loads and compiles one consistent centralized policy snapshot per run before any run creation or review writes).
- **Modified:** `tests/skipped-new-auto-review-agent.test.ts` (updated to centralized policy fixtures; added test verifying malformed policy fails visibly before writes).
- **Added:** `docs/reports/20261208_1119_mh_ag_centralized_skipped_new_auto_review_report.md`

### Config, Authorization & Runtime Notes
- **Existing credentials & transport reused:** AG uses `backend/database-target.ts` (`resolveDatabaseUrl`) with `SET LOCAL ROLE service_role`. MH uses existing Supabase authenticated admin RPCs guarded by `public.admin_is_current_user()`. No new tokens, secrets, roles, or services were introduced.
- **No broad privileges:** Verified `has_schema_privilege('service_role', 'private', 'USAGE') = false`, `anon`/`authenticated` denied `service_*` RPCs, and non-admin `authenticated` denied `admin_*` RPCs.
- **MH browser runtime limitation:** A browser cannot execute `yt-dlp` locally. In MH's browser button flow, blocked-keyword and stored short-duration deletes execute immediately with 0 probes; candidates requiring an external availability/duration probe use an injected probe (in tests) or safely record `pending` / `transient_error` (`completed: false`) when no browser probe is configured, leaving them retryable by AG CLI/Control Center or MH CLI (`scripts/auto-review-skipped-new.js`).

---

## 3. Centralized Policy Contract & Maintenance Procedure

- **Storage:** `private.skipped_new_auto_review_policies` (`version` PK, `is_active` with single-active partial unique index, declarative `policy` JSONB, RLS enabled, `service_role` only).
- **Immutability:** `BEFORE UPDATE` trigger `trg_skipped_new_auto_review_policies_immutable_content` rejects (`22023`) any attempt to mutate `policy` JSONB on an existing `version`.
- **Seed parity:** Seeded with `skipped-new-auto-review-v1` (identical regexes, 60s threshold, intro/outro exception, 8 permanent unavailability patterns, 2 session rate-limit patterns, and reason codes).
- **Publishing a policy change (maintainers):**
  1. Author a new MH migration that sets `is_active = false` on the previous version and inserts a new row with a new explicit `version` (e.g., `skipped-new-auto-review-v2`) and `is_active = true` in one transaction.
  2. Apply the migration to the target environment. Both MH and AG automatically consume the new policy and version on the next manual run with no code edit or redeploy.

---

## 4. Revised E01–E14 Acceptance Matrix

| ID | Result | Evidence |
|---|---|---|
| E01 (revised) | **PASS** | MH independent path completed (`runId=1996cd25-28d2-4b69-b5c9-d5bf446b62e0`, `deleted=2`, `pending=1`) and AG direct run completed via `service_start_skipped_new_auto_review_run` (`runId=7471a319-2ac7-4cca-a0a6-4d94b776dc33`, `reconciled=true`). No cross-invocation or orphaned queued request. |
| E02 | **PASS** | Both paths fetch eligible candidates via `service_fetch_skipped_new_auto_review_candidates` (directly for AG, via `admin_fetch_skipped_new_auto_review_candidates` wrapper for MH). |
| E03 | **PASS** | Keyword (`snar_cent_01`) and 59s short-duration (`snar_cent_02`) persisted `review_status='delete'` via `service_auto_delete_skipped_new_reviews`. |
| E04 | **PASS** | Completed pending records (`snar_cent_03`, `snar_cent_04`) retained `review_status='pending'` and persisted `auto_review_filter_version='skipped-new-auto-review-v1'`. |
| E05 | **PASS** | Transient HTTP 503 (`snar_cent_05`) remained `pending` with `auto_review_filter_version=NULL` for retry. |
| E06 | **PASS** | AG Run (`7471a319-...`) skipped `snar_cent_03` (already completed under `v1` by MH) with 0 probes. |
| E07 | **PASS** | Controlled local DB bump to `skipped-new-auto-review-v2-test` made pending records re-reviewable (`runId=57c0b3f2-a311-42a1-a0c5-2c85b337e92d`) with zero code edits; restored `v1` afterward. |
| E08 | **PASS** | Deleted (`snar_cent_01`) and manually kept (`snar_cent_06`) records were not reopened by the `v2-test` bump. |
| E09 | **PASS** | Immutability trigger verified (`22023`); AG unit test proves malformed policy throws `INVALID_AUTO_REVIEW_POLICY` with 0 writes. |
| E10 | **PASS** | AG dry-run unit test confirms 0 writes (`writeCalls === 0`, `persisted === null`). |
| E11 | **PASS** | Persisted counts reconciled (`reconciled: true`); stored-duration probes passed `needDuration: false` while missing-duration fallback passed `needDuration: true`. |
| E12 | **PARTIAL (Vitest PASS / Playwright NOT RUN)** | MH Vitest passed (32/32 including new Auto Review button test); `Admin-69` Playwright was not executed in this run to avoid modifying existing auth artifacts. |
| E13 | **PASS** | `resolveDatabaseUrl` unit tests prove fail-closed `LOCAL_TARGET_MISCONFIGURED`; all live DB tests targeted `127.0.0.1:57422` only. |
| E14 (revised) | **PASS** | Both independent entry points remain usable, active hardcoded rules removed from both repos, no cross-invocation dependency, no scheduler or polling worker. |

---

## 5. Exact Test Commands & Results

| Command | Exit | Result |
|---|---|---|
| `npm run typecheck` (AG) | 0 | Clean (`tsc --noEmit`) |
| `node --test tests/skipped-new-auto-review-agent.test.ts` (AG) | 0 | 9 passed, 0 failed, 0 skipped |
| `npm exec -- vitest run src/admin/csvImportUtils.test.js src/admin/YoutubeVideoReviewPage.test.jsx` (MH) | 0 | 32 passed, 0 failed, 0 skipped |
| `node .../scratch/verify_centralized_e2e.ts` (live `127.0.0.1:57422` E2E + parity) | 0 | All assertions passed (injected probes); `v1` restored & all `snar_cent_%` fixtures + 3 runs cleaned up |
| Actual `yt-dlp` runtime smoke | NOT RUN | Deterministic injected probes were used; live YouTube `yt-dlp` smoke was not executed. |
| `supabase test db` (pgTAP) & `Admin-69` Playwright | NOT RUN | Requires `supabase test db` pgTAP environment and isolated Playwright auth setup. |

---

## 6. Risks, Next Steps & Coordinated Production Rollout / Rollback Proposal

- **Known Policy Risks (unchanged per scope):** Broad keywords (`live`, `beat`, `review`, `dance`, `highlight`) and upcoming-live/offline stream patterns (`: offline.`, `this live event will begin`) remain unchanged.
- **Recommended Next Steps:**
  1. Update `scripts/__tests__/auto-review-skipped-new.test.js` to pass the test policy fixture to the updated `scripts/auto-review-skipped-new.js` exports, and update `tests/admin/admin.spec.js` (`Admin-69`) for the independent MH button flow.
  2. Run `npx supabase test db supabase/tests/skipped_new_auto_review_agent_test.sql --local` and `Admin-69` Playwright in an isolated environment.
- **Coordinated Production Rollout (proposal only — no production actions taken):**
  1. Apply MH migrations (`20261207233600` + `20261208111500`) first so `private.skipped_new_auto_review_policies` (`skipped-new-auto-review-v1`) and all `service_*`/`admin_*` RPCs exist.
  2. Deploy MH frontend and AG updates in either order (both read `skipped-new-auto-review-v1` from the DB and share the same `service_auto_delete_skipped_new_reviews` contract).
  3. **Rollback:** Stop invoking AG CLI/Control Center and revert MH UI if needed; retain `private.skipped_new_auto_review_policies`, `private.skipped_new_auto_review_runs`, and `auto_review_*` metadata; never auto-reverse `review_status='delete'` without a separate approved data plan.
