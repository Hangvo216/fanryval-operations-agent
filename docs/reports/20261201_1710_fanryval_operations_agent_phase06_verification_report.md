# Phase 06 — local guarded-runtime configuration

**Local runtime configuration: PASS. Complete real-CSV end-to-end import: NOT EXECUTED / BLOCKED.** Both local Supabase targets are enrolled and authenticated-preview verified. No selected CSV import or import approval occurred. The new agent observation reports `localRuntimeConfigured:true`; missing deployment/policy, disabled local runtime and unsupported HTTP are no longer blockers.

## Authorization and concrete targets

The user replied “do it” to the explanation that enabling local imports requires local runtime configuration and explicit authorization for database migration execution. This authorized local provisioning and verification, not an import of the eleven CSV files. The repository also requires the local test schema to receive applied schema changes; only primary local and local test were configured. No production/hosted target was accessed.

| Target | Database | API | Project binding |
|---|---|---|---|
| Primary local | 127.0.0.1:54322/postgres | http://127.0.0.1:54321 | music-history-local |
| Local test | 127.0.0.1:57422/postgres | http://127.0.0.1:57421 | music-history-playwright-local |

Before writes, Docker project labels/ports and each connection's actual PostgreSQL cluster system identifier were checked. Enrollment accepts only the two recorded cluster identities; every other database is rejected. Distinct deployment UUIDs and epochs are returned by the database and matched to native owner-protected local pin files. These are actual enrolled identities, not placeholder target labels.

## Database configuration applied

- New local-only source: `A:/CODING/music-history-codex/supabase/local-migrations/20261201165113_local_song_import_runtime.sql`.
- SHA-256: `4b522e63f276f0828a224922d075094bf73732a8634e31b11d704807056e89f1`.
- Applied version `20261201165113` to primary local and local test, with the full SQL source/name recorded in `supabase_migrations.schema_migrations` in the same explicit transaction as each application. Lock/statement timeouts bound migration application. This per-machine enrollment is outside the normal production migration queue; it cannot silently provision a hosted database.
- The local test stack lacked the existing guard migration. Applied unchanged `20261130193238_guarded_song_import_artist_v1.sql` to that local test stack first, with its ledger entry in the same transaction. Its SHA-256 is `c6f590b3b2605280737b7fdf67b288735d3ff8f8584d917cd1f1042cc43e5476`. Primary already had it and was not reapplied.
- Both databases now have 239 ledger versions. Canonical migration source still has 237 versions; the enrollment is separately identified as a known local-only version. The unrelated local-only `20261201002400` / `fix_muse_qa_bugs` entry still has unresolved source provenance and was not repaired, removed or invented.

The private identity and runtime-policy helpers now return reviewed local settings instead of NULL for the two enrolled clusters. Their results are NULL elsewhere, and the migration itself rejects an unlisted cluster. The private caller retains actual current admin/tab checks, authenticated/nonanonymous JWT validation, issuer/audience/expiry, live session checks, transaction requirements and positive bounded statement timeout. Its origin check additionally accepts only exact enrolled loopback HTTP. No caller-controlled environment variable or GUC supplies deployment authority.

Public guard functions and the legacy importer were independently compared before and after enrollment: definitions, owners and ACLs were identical. No existing importer business rules, public grants, tables, RLS policies, count verification or transaction locking were changed.

## Implementation and local configuration files

`scripts/lib/guarded-import-runtime.js` now accepts only the two exact local HTTP origin/project pairs, with all other HTTP targets rejected. The global `LIVE_RUNTIME_ENABLED` constant remains false for remote targets. Runtime mode still requires a freshly read matching protected pin before authentication/network access. The runner uses a private registry of adapters created by the owner factory, so an injected object claiming a local destination cannot pass the activation check. Existing staging, exact-plan review, actor/target/state binding, atomic artist import, postconditions/readback and unknown-outcome/no-replay checks remain in place.

`scripts/configure-local-song-import.js` has explicit `prepare <empty local-only migration>` and `apply` actions. It does not run from a dashboard, scheduler or import. It verifies concrete local identities, Auth/gateway configuration, fresh real API sessions and gateway commit behavior before enrollment. Existing setup metadata is not silently replaced, and already-applied SQL must match its recorded source. It never calls the guarded import mutation endpoint or reads/sends real CSV rows.

Protected setup metadata, target pins, original private definitions and verification records are in:

`C:\Users\nguye\.fanryval\local-import-runtime`

The initial attempt to protect files inside the A: checkout failed its native ACL operation. The same existing owner-only ACL protector works under the current user's profile, so configuration moved there; permission checks were not relaxed. Passwords, API keys and bearer tokens were used only in memory and were not persisted. Pin files contain destination identity metadata, not credentials or import approval.

The local-only migration directory is visible for source review but is separate from `supabase/migrations`, the normal deployment queue. Original migrations were not edited. The agent recognizes an applied local enrollment version only when its stored SQL hash matches the local-only source file; arbitrary extra ledger entries still report drift.

`backend/local-inspection.ts` now verifies the enrolled target against the protected pin and all required runtime-policy flags, and reports local runtime readiness separately from real-data plan authentication. Existing dashboard controls remain observation-only; no automatic execution endpoint or scheduler was introduced.

## Actual verification and cleanup

For each local target, setup created two uniquely named temporary users through the real local Auth API, logged them in for genuine JWTs/sessions, gave only the synthetic admin its temporary database admin role, and created one synthetic artist. The existing manual artist-update RPC proved that the actual gateway committed to the independently identified database. No real catalog row was selected for this mutation.

Using the normal owner module and protected pins, verification established:

1. A genuine local admin session successfully called the guarded preview RPC and received the expected target/caller/artist.
2. An ordinary genuine user was denied by the server with `FR_IMPORT_NOT_AUTHORIZED`.
3. A changed epoch/pin was rejected before network access.
4. Registered local factory adapters passed the runner's local activation check but still required the review store before authentication or mutation. Synthetic store sentinels observed exactly one read and zero authentication/import calls; no approval receipt was manufactured.
5. Public guard/legacy importer definitions, owners and ACLs were unchanged by enrollment.
6. Cleanup found zero temporary artists, users and sessions. The generated fandom/badge fixtures were removed by exact artist ID before artist deletion. Security/audit trails were not rewritten or claimed absent.

Before/after comparisons cover planning/configuration verification and temporary-fixture cleanup, not an import. Counts and whole-table row fingerprints match:

| Target | Table | Before | After cleanup | Fingerprints |
|---|---|---:|---:|---|
| music-history | queue | 11995 | 11995 | Identical |
| music-history | songs | 10536 | 10536 | Identical |
| music-history | artists | 216 | 216 | Identical |
| music-history-playwright | queue | 0 | 0 | Identical |
| music-history-playwright | songs | 87 | 87 | Identical |
| music-history-playwright | artists | 16 | 16 | Identical |

The primary target therefore remains at 216 artists, 10,536 songs and 11,995 queue rows. The local test target remains at 16 artists, 87 songs and 0 queue rows. Configuration functions and migration ledgers intentionally changed. No guarded import mutation RPC was called, and none of the eleven CSVs was imported.

The installed service configurations were checked individually: primary GoTrue v2.196.0 / PostgREST v14.5; test GoTrue v2.197.0 / PostgREST v16.4. Both use zero/unset session timebox/inactivity limits and single-session disabled. Both had no contrary environment or database-role gateway overrides. Commit behavior was demonstrated with a real API mutation to the disposable artist; statement-timeout hoisting is supported by the installed-version defaults and observed configuration. The test stack's sanitized config dump also confirmed commit and statement-timeout hoisting; the primary dump was unavailable, so its evidence is environment/database inspection plus versioned defaults and the observed commit. No cancellation, crash or ambiguous-commit stress test was performed. These limits are not promoted into rollback proof or an exactly-once guarantee. The configuration interpretation follows [PostgREST 14 hoisted settings](https://docs.postgrest.org/en/v14/references/configuration.html#db-hoisted-tx-settings), [PostgREST 16 hoisted settings](https://docs.postgrest.org/en/v16/references/configuration.html#db-hoisted-tx-settings), and the installed [GoTrue v2.196.0](https://github.com/supabase/auth/blob/v2.196.0/internal/conf/configuration.go) / [v2.197.0](https://github.com/supabase/auth/blob/v2.197.0/internal/conf/configuration.go) configuration definitions.

An initial SQL-generation replacement mishandled JavaScript's replacement-string syntax. The migration transaction failed with SQLSTATE 42601 and rolled back; its ledger entry was absent, helpers stayed unconfigured and exact fixture cleanup/fingerprints were verified. The unapplied source was corrected using a replacement callback, its new hash recorded, and final application/verification passed. Failed-attempt evidence is preserved as `initial-rolledback-verification.json`; applied source was never rewritten.

## Fresh selected-file observation

The agent generated a fresh draft at 2026-12-01T22:05:12.851Z. It reports `localRuntimeConfigured:true`, `manifestRequired:false`, `databaseUnchanged:true` and `executable:false`. The eleven files still have their original hashes. Source mode remains explicit historical selection; no sync or fake manifest was needed.

| File | Artist | Input | Candidates | Filtered | Expected song updates | Expected pending additions |
|---|---|---:|---:|---:|---:|---:|
| anhtuatus8279_music_videos_master.csv | Anh Tú Atus | 20 | 20 | 0 | 20 | 0 |
| yeolann_music_videos_master.csv | Yeolan | 8 | 8 | 0 | 7 | 1 |
| RhymasticOfficial_music_videos_master.csv | Rhymastic | 48 | 48 | 0 | 42 | 2 |
| AnhSangAZA.Official_music_videos_master.csv | Ánh Sáng AZA | 23 | 23 | 0 | 23 | 0 |
| PhuongLyOfficial_music_videos_master.csv | Phương Ly | 14 | 14 | 0 | 14 | 0 |
| officialVCT_music_videos_master.csv | Vũ Cát Tường | 76 | 76 | 0 | 76 | 0 |
| LiuGrace_skipped_new.csv | Liu Grace | 26 | 9 | 17 | 0 | 9 |
| negavofficial_skipped_new.csv | Negav | 59 | 12 | 47 | 0 | 12 |
| hongochaofficial_skipped_new.csv | Hồ Ngọc Hà | 405 | 62 | 343 | 0 | 11 |
| vuthaomyofficial_skipped_new.csv | Vũ Thảo My | 21 | 5 | 16 | 0 | 1 |
| HaAnHuyOfficial_skipped_new.csv | Hà An Huy | 27 | 15 | 12 | 0 | 13 |
| **Total** | | **727** | **292** | **435** | **182** | **49** |

Expected queue additions are pending reviews, not published songs. The 182 song updates and 49 queue additions are future expectations, not actual changes. The draft's missing authenticated binding refers to this real-data plan, not to the now-configured runtime. Temporary verification users were deleted and were not used to approve or persist a real-data execution plan.

Remaining blockers are exactly:

- `AUTHENTICATED_RUNTIME_PREVIEW_REQUIRED`: the actual selected-data plan must be freshly bound using the intended operator's real authenticated session.
- `HUMAN_IMPORT_APPROVAL_NOT_REQUESTED`: no executable plan has been presented or approved for import.
- `LOCAL_MIGRATION_LEDGER_DRIFT`: the unrelated `20261201002400` provenance gap remains.
- `ARTIST_MEMBERSHIP_CONFLICT`: four Rhymastic-file delete-history rows are associated with Binz or SUBOI. IDs are `uQHHzgROvjw`, `N4a9Db9_ijc`, `HeOcvY4PRTU`, `VWk3apUGfnA`. They were not reassigned, deleted or silently excluded.

The missing manifest, local deployment identity, runtime policy, disabled local runtime and unsupported local HTTP issues are resolved for this supported path. Approval to configure the runtime does not approve any of these forecast data changes.

## Checks and evidence

- Owner guarded-runtime/import-contract/selected-planner suites: **51 passed, 0 failed, 1 intentionally skipped** opt-in SQL case. The skipped historical SQL fixture is separate from the real Auth/API setup checks above. Command: `node --require ./scripts/__tests__/helpers/csv-offline-guard.js --test scripts/__tests__/guarded-import-runtime.test.js scripts/__tests__/song-import-safety.test.js scripts/__tests__/selected-import-plan.test.js`.
- Agent foundation/workflow/dashboard checks: **34/34 passed**. Agent typecheck and build: PASS.
- Registered local runner/store gate checks: passed for both pins; zero authentication and mutation calls in those sentinels.
- `git diff --check`: PASS with checkout line-ending notices only.
- Source security baseline: FAIL for broad accumulated source drift; 31 controls still require separate verification. No accepted inventory, RLS policy or canonical baseline was replaced. See [baseline log](20261201_phase06_local_runtime_security_baseline.log).
- No full agent/browser suite, cancellation stress, production test, YouTube synchronization, actual guarded CSV execution or postcommit CSV verification occurred. No commits, staging or pushes occurred.

Playwright impact: no guest/signed-in journey, Muse ID or Playwright inventory changed. Admin browser behavior remains unverified under tests/admin/admin.spec.js. Relevant controls are SEC-DB-003/008, SEC-RPC-001..003, SEC-AUTH-001/002 and SEC-APP-001/003/006. Actual local authentication/ordinary-user denial and metadata evidence do not close hosted/general security findings or the existing catalog audit-trail gap.

Artifacts:

- [Sanitized configuration/verification summary](20261201_phase06_local_runtime_summary.json).
- [Current selected-file JSON and full expected effects](20261201_1704_phase06_local_runtime_plan.json).
- [Current human-readable draft](20261201_1704_phase06_local_runtime_plan.json.md).
- Owner-protected complete setup/attempt evidence under the profile configuration directory above.

**Final assessment:** local runtime configuration and read-only authenticated preview are verified on both selected local targets. The complete Phase 06 real-data import remains blocked and unexecuted, with exact-plan approval still required.
