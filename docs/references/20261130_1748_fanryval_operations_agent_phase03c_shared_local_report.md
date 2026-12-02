# Phase 03C simplified Stage C — shared-local SQL verification

2026-11-30, America/New_York. Branch `codex/ai-agent`; HEAD `be5fc689d97f7539c641e3f936fc318f319ca13a` plus preserved B.1 working-tree edits.

**V1 verdict: BLOCKED for complete runtime acceptance; shared-local SQL checks PASS.** The blocker is now the unverified real gateway/committed operational flow, not isolated-environment setup or deferred recovery features. No production readiness or Phase 04 completion is claimed.

## Authorization and target change

The user explicitly replaced isolated verification with the shared local database. After a read-only preflight established that only the guard migration was missing, the user separately authorized applying it, recording its ledger entry and running synthetic checks with “go”. This supersedes the earlier isolated-only restriction for this primary-local target. The old isolated failure report remains historical; no isolated environment was rebuilt.

Target: Docker container `supabase_db_music-history`, host PostgreSQL `127.0.0.1:54322`, database `postgres`, PostgreSQL reported `17.6`. The opt-in test independently compares the connection's cluster system identifier to the selected container before any fixture mutation. No hosted, production, Antigravity worktree, shared Playwright database (`57422`) or sync-repository operation occurred. The primary-local container's pre-existing wildcard host binding was observed, not changed or newly configured by this task.

## Migration source and application

- Manifest: `20261130_1705_fanryval_phase03c_stage_b1_migration_manifest.json`.
- Manifest SHA-256: `a31f7b96d21e9aa98bee16b0b3867e91f717c94e634269d7d0ebf5d35c0d5628`.
- All 237 current migration files/order/raw hashes match the manifest.
- Before application: exactly the 236 preceding source versions in the primary-local ledger, no extra versions. Neither guard `20261130193238` nor superseded `20261130153649` was present.
- Applied only `supabase/migrations/20261130193238_guarded_song_import_artist_v1.sql`, SHA-256 `c6f590b3b2605280737b7fdf67b288735d3ff8f8584d917cd1f1042cc43e5476`.
- Executed unchanged source and inserted version/name/source statements in `supabase_migrations.schema_migrations` in the same explicit transaction, with 250 ms lock timeout and 20 s statement timeout. SQL compilation succeeded and COMMIT completed.
- After application: 237 ledger versions, latest `20261130193238`. No migration source/history file was rewritten, no application table created, and no manual RPC/grant/locking implementation changed. The removed table-creating source was never applied.
- No new migration file was created. This task did not apply anything to the Playwright/test database or production. The user's narrowed primary-local authorization governs this exception to the generic multi-local migration rule.

Both persistent SQL enrollment helpers still return NULL. The public preview/execution functions are owned by postgres, SECURITY DEFINER, with empty fixed search_path, UTC configuration, explicit authenticated EXECUTE only; execution has 5 s statement and 250 ms lock configuration. Catalog metadata does not prove gateway timeout hoisting. Application adapter and runner activation gates remain unchanged and disabled.

## Reusable owning test

Existing owner: `scripts/__tests__/guarded-import-runtime.test.js`.
New support helper: `scripts/__tests__/helpers/guarded-import-sql-runtime.js`.

The test is skipped by default and connects only when explicitly opted into the named primary-local target. This is a test switch, not an application activation switch. The helper uses existing Node pg and container credentials in memory; no secret was written into tracked source or evidence. It creates random synthetic users, sessions, artists, songs and review items. Identity/policy helper replacements exist only within the test's uncommitted transaction; they are rolled back and cannot configure other sessions. No new database function or application table is introduced by the test.

Two eligible CSV files (Master and Skipped New) pass through the real shared preparer with strict counts, the existing request/preview/binding code and the existing adapter with an injected SQL-session transport. The database executes the real guard and unchanged legacy importer. Injected transport remains explicitly `offline-fixture`: its receipts are not promoted to runtime verification. Synthetic policy literals assume gateway flags solely to reach the SQL write path; they are not evidence that a gateway has been verified.

Seventeen assertion groups pass:

1. Unconfigured target denies a valid synthetic admin.
2. Guarded multi-file execution matches approved counts/state: one catalog update, one pending update, two newly queued candidates, with new candidates unpublished.
3. A deliberately incorrect approved post-count causes a database-side postcondition exception after import; rollback restores all artist state.
4. Ordinary user denied.
5. Unauthorized moderator denied.
6. Anonymous authenticated session denied.
7. Unauthenticated/anon denied.
8. Service role denied.
9. Expired token claim denied.
10. Missing/revoked session ID denied.
11. Wrong pinned target denied.
12. Stale relevant artist state denied before import.
13. Existing manual importer run in original file order matches aggregate preview counts and affected semantic state. The harness drops its postgres-owned per-file temporary import table between calls to emulate its normal per-file transaction lifetime.
14. Existing individual Keep review publishes only the synthetic reviewed song through the unchanged manual RPC.
15. Expired stored session denied.
16. Effective grants and fixed function configuration checked.
17. A second session performs a real, nonempty synthetic manual CSV import and holds its transaction. Guarded work in the first session fails promptly with `FR_IMPORT_BUSY_ADVISORY`, without changing affected records. Both sessions roll back.

The entire fixture transaction and every case's savepoint are rolled back. Post-test queries confirm NULL enrollment helpers and zero retained synthetic artist/user/session rows from the primary fixture; the concurrent fixture's own transaction also rolls back. No real CSV, real artist record or real user was imported/modified. Tests take about one second; bounded try-lock checks avoid waiting behind manual work.

Initial diagnostic harness attempts encountered two harness-only errors: dropping a postgres-owned temporary table while still authenticated, then a default display-name allocator advisory-lock collision between synthetic users. Corrections reset role for test-only temp cleanup and supply a distinct synthetic display name. No application/SQL source change was needed. Failed attempts rolled back and remain in ignored diagnostic logs.

## Commands and evidence

```powershell
$env:FANRYVAL_SQL_TEST_TARGET='shared-local-54322'
node --test --test-name-pattern '03C shared-local guarded importer' scripts/__tests__/guarded-import-runtime.test.js
Remove-Item Env:FANRYVAL_SQL_TEST_TARGET
```

Final runtime owner result: **1/1 Node case passed, 17/17 internal assertion groups, no failures/skips**; the final nonempty-manual-contention run completed in 1.263 seconds overall. Final offline owning run with the network guard: **16 passed, 1 intentionally skipped DB case**, zero failures. This skip prevents accidental database use in default offline runs.

The earlier clean combined regression in this same task passed **81 Node + 51 Vitest = 132 offline import cases** on the unchanged implementation source. The newly added SQL owner case is a 133rd distinct focused case, verified separately; do not present these as one clean combined final 133-case run. There are now 82 Node declarations, including the opt-in SQL case. Earlier build/lint, QA validation and 9 QA-tooling tests passed; the source security baseline reported accumulated drift and 31 controls UNVERIFIED. Final focused lint and documentation/security checks are recorded in the closeout below. No browser run occurred.

Ignored evidence root: `tmp/phase03c-shared-20261130-1741/`:

- `evidence/migration.log`: atomic migration/ledger application.
- `evidence/runtime.log`, `runtime-final.log`: preserved diagnostic failures; `runtime-final2.log`: passing diagnostic harness before support-helper extraction.
- `evidence/owner-runtime-final.log`: final owning Node test.
- `owner-run/evidence/runtime-results.json`: assertion groups, contention latency and cleanup observations.
- `evidence/guarded-offline-final.log`: offline owner pass/intentional skip.

## What remains unverified

This is real SQL-session verification, with simulated claims and rollback-only fixtures. It does not establish cryptographic JWT validation, real GoTrue token issuance/revocation, HTTPS endpoint identity, redirect behavior, gateway commit/cancellation/deadline behavior, a committed artist followed by durable runtime ledger acknowledgement, or a later-week refresh after such a real committed receipt. Normal runtime transport/runner are hard-disabled, and the helper does not bypass those gates.

The pre-existing offline owners verify consolidated review, no-op weeks, durable local intent, duplicate refusal, lost-response halt and the history policy permitting later-week work after appropriately verified completion. Their fixtures are not upgraded to proof of the missing committed gateway flow. No replay, unknown-outcome resolution or reservation release mechanism was added.

Minimum remaining action for full V1 acceptance: use a narrowly test-only transport/enrollment on the selected shared-local service to verify an actual authenticated committed artist through the real gateway and its durable local receipt, then the later-week refresh and ambiguous-response stop. No isolated rebuild or replacement-recovery implementation is required. Until this evidence exists, Phase 04 handoff can use these SQL results as partial evidence but must not claim all essential V1 checks passed. Production release/activation remains a separate decision.

Historical migration application/distribution provenance outside this target and security drift remain release gates. Replacement-plan supersession, rollback-proof receipts, exactly-once and cross-host deduplication are deferred V1 limitations, not additional verification blockers. Uncertain work still requires manual investigation.

## Files, controls and boundaries

Task changes: existing guarded-import Node owner; new SQL support helper; this report; current guarded-import documentation and QA handbook/curated coverage/generated coverage wording. Existing B.1 implementation edits were preserved. No accepted security snapshot or historical audit report was rewritten.

Affected controls: SEC-DB-001/002/003/008, SEC-RPC-001/002/003, SEC-AUTH-001/002, SEC-APP-001/003/006. Effective new-entry grants/configuration, SQL authorization and bounded contention were checked locally; complete schema policy coverage, real Auth/gateway behavior, general catalog audit coverage and hosted controls remain partial/unverified. Source drift is not automatically a vulnerability.

Playwright Impact Assessment: no user-facing application change, browser master/spec ID, guest/signed-in journey, Muse registry or production upload change. `tests/admin/admin.spec.js` remains the browser owner; Phase 02B/browser verification remains deferred. No development server was started, no dependency installed, and no production/sync/Phase 04/Phase 05 work ran. No commits, staging or pushes were requested or performed.

## Final closeout — 17:50 ET

- Final targeted ESLint passed for the owning Node spec and new support helper.
- QA generation and final validation passed; 9/9 QA-tooling tests passed. Generated Playwright registry/inventory have no semantic change, and accepted historical evidence was not promoted.
- Final security source baseline exited 1 with accumulated drift and 31 UNVERIFIED controls; accepted hashes were preserved. This does not erase the positive, narrowly scoped SQL evidence above.
- `git diff --check` passed, with checkout line-ending notices only. Git index remained empty; branch/HEAD unchanged.
- Final read-only primary-local check: 237 migration versions, latest `20261130193238`; both enrollment helpers return NULL. No required dependency/resource was missing for these shared-local SQL checks. Real gateway enrollment/transport remains an unverified contract gate, not a reason to recreate the isolated environment.
