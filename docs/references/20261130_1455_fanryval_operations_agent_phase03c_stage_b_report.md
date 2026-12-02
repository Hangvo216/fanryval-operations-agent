# FanRyval Operations Agent — Phase 03C Stage B report

Date: 2026-11-30, America/New_York. **IMPLEMENTED OFFLINE; RUNTIME UNVERIFIED.**
Overall Phase 03 remains PARTIAL/BLOCKED for deployment and activation.

## Authorization and boundaries

The user's “sure” approved the precise Stage B decisions in
`20261130_1412_fanryval_operations_agent_phase03c_stage_a_design_report.md`:
owner-provisioned logical deployment identity with TLS pinning, the specified
I/R/advisory/relation/row guards and deadlines, and scoped weekly history rules.
Earlier explicit permission to run offline checks remains applicable.
Neither response authorized Stage C, database/catalog access, migration
application, deployment, activation, dependency installation or Git changes.
The task's explicit no-staging/commit/push boundary overrides generic auto-commit.

Work stayed in `A:/CODING/music-history-codex`, branch `codex/ai-agent`, HEAD
`f6a3a3e8b0dde3b76dcd23cd6fc80ad2e35ead84`. No other repository was modified.
No database was contacted; no Supabase stack, migration, pgTAP, browser,
production journey, real import, scheduler or Phase 04/05 work was run.

## Implemented source

- New `supabase/migrations/20261130193238_guarded_song_import_artist_v1.sql`:
  no new tables; unchanged legacy importer called exactly once per artist;
  authenticated admin/session/tab/target checks; bounded ordered input;
  approved I then R try advisory locks, artists/songs/queue SHARE ROW EXCLUSIVE
  NOWAIT, artist SHARE and relevant songs/queue UPDATE NOWAIT; fresh pre-state;
  actual aggregate counts and readback postconditions. Source declares 5s
  statement/250ms implicit-lock bounds, with verified gateway hoisting required.
  Errors inside the wrapper raise rather than return a partial successful result.
- New `scripts/lib/guarded-import-runtime.js`: fixed HTTPS origin and protected
  target-pin contract; transient in-memory authenticated headers; bounded single
  POST with no retry, redirect rejection, 10s deadline including auth/streaming,
  8 MiB request/response bounds; response target/caller/artist/attempt/count/state
  checks and separate readback. Both adapter and existing-plan runner enforce
  independent hard-coded disabled runtime gates. No activation override/execute
  CLI is exposed. Injected fixtures are explicitly trusted, offline-only evidence.
- Existing local store/review modules now support new v2 bound plans and
  consolidated 24-hour receipts without upgrading old approvals. Durable unknown
  intent precedes sending; lost/unverified replies stop and block replay;
  correlated future runtime rollback is recorded separately from success.
  Future isolated row-busy rollbacks may permit other artists to continue;
  shared failures stop. These runtime classifications are unverified source.
- New `scripts/lib/import-history-policy.js`: same-week duplicate/overlap policy,
  all-week unresolved reservations, new-week refresh only following correlated
  resolved runtime evidence. Fixture results, matching rows and changed epochs
  cannot release uncertain work. New ledgers are v2; v1 remains readable without
  automatic rewriting, and unknown schemas fail closed.
- `scripts/weekly-import-review.js` adds only explicit unattempted cancellation:
  interactive CANCEL, revoked review, zero attempts, recorded operator/reason/time.
  It cannot cancel unknown work. Replacement plans require fresh review.
- New adapter/policy/source tests and three cases in the existing weekly native
  filesystem owner cover runner orchestration, lost replies and cancellation.
  Manual UI, manual fixtures/tests, existing planner and legacy SQL are unchanged.
- Documentation: `scripts/lib/guarded-import-runtime.md`, weekly review guide,
  server proposal, QA handbook and curated metadata describe current boundaries.

## Migration disposition and fail-closed defaults

The old table-creating migration
`supabase/migrations/20261130153649_song_import_safety_readback_contract.sql`
is byte-unchanged: SHA-256
`A85F8C5F3972727175CDE130884C39436712E5D3FB88D24E4FE10CDF7F7CD616`.
Untracked status does not establish global private/unapplied provenance. Its
distribution/application status remains unknown, independently blocking release.
Do not replay the migration chain, rewrite history or drop its tables. Establish
provenance and approve the appropriate source/forward resolution separately.

The new migration is **created, unapplied, and not PostgreSQL-compiled**. Its
private deployment identity and runtime policy helpers deliberately return SQL
NULL, so all new interfaces deny by default. No browser/service-role grants to
private helpers or Auth tables were added; public entries revoke PUBLIC, anon
and service-role EXECUTE and grant authenticated EXECUTE only. Existing manual
interfaces remain unchanged. Actual grants/function ownership/schema behavior
still require isolated runtime proof.

No cluster-monitor privilege or identity table is introduced. Fixed TLS endpoint
plus deployment UUID/epoch requires a separately authorized owner to provision
reviewed literals, effective Auth session policy and gateway capabilities.
Owner-enforced freeze, rotation and reconciliation on clone/restore remains
mandatory; a byte-identical restore at the same endpoint is not automatically
detectable. Re-enrolment/history alias mapping has no automatic reset command.

## Offline verification

Final source verification results are recorded below. No tests
below connect to a database. The Node preload blocks fetch and core networking;
synthetic adapter responses are injected in process.

```powershell
node --test --import ./scripts/__tests__/helpers/csv-offline-guard.js scripts/__tests__/prepare-song-csv.test.js scripts/__tests__/song-import-safety.test.js scripts/__tests__/weekly-import-safety.test.js scripts/__tests__/guarded-import-runtime.test.js
node node_modules/vitest/vitest.mjs run src/admin/CsvImporter.test.jsx src/admin/csvImportUtils.test.js
npm run build
npm run lint
npm run generate:qa-docs
npm run validate:qa-docs
npm run security:baseline
git diff --check
```

Final combined Node run: **73/73 passed**, zero failed/skipped/cancelled,
356.99s: seven offline CLI, 27 Phase 03 contracts, 25 weekly native-filesystem
(22 preserved plus three new), and 14 new adapter/policy/source cases.
Final component/unit run: **51/51 passed**, two files,
no skips, 30.18s. Final build passed, 2,209 modules, 10.57s, plugin timing advisory.
Final lint passed with zero errors and one existing unused-disable warning in
generated `coverage/sorter.js`. Thus the final suite set passed **124 distinct
cases: all 107 preserved cases plus 17 new cases**, with no skips. The final
combined Node invocation includes the additional independent runner-gate case.
Earlier passing 72-case, 14-case and three-case runs are not added to this total.
Final implementation source fingerprints remained unchanged through closeout.
`git diff --check` and explicit new-file trailing-whitespace checks passed.

QA generation and validation both exited 1 for existing missing historical
Markdown references/local-only audit resources, broken historical links and
stale accepted source-manifest hashes. No accepted baseline was rewritten to
hide these failures. Security baseline exited 1 for accumulated source drift,
including the new unapplied migration, and reported 31 controls UNVERIFIED.
Existing drift and the new migration's expected drift are not security passes.
Dependencies needed for the offline tests/build were present; none installed.
Missing historical QA resources still prevent complete QA documentation checks.

These checks establish source contracts and local orchestration behavior only.
The injected fixture applies supplied expected projections: it is not an
independent importer, SQL engine or evidence of actual authorization/commit.
Native Windows tests exercise actual local files, ACLs, writer locking,
durability-failure handling and restart refusal; no power-loss or Windows
directory-flush guarantee is claimed. Local metadata remains trusted-operator
policy, not an adversarial signature or independent proof of a human act.

## Remaining gates

1. Resolve old migration provenance with explicit permission for named targets
   before any database ledger/catalog inspection; obtain separate disposition.
2. Explicitly authorize an independently isolated synthetic database, migration
   application and runtime testing. Do not use, repair or bypass the Phase 02B
   shared stack or its historical 233/229 ledger conflict.
3. Provision/review server-owned target and effective session-policy literals,
   protected operator pin and gateway commit/deadline capabilities. Prove current
   Auth schema compatibility, revoked/expired/anonymous/service-role denial and
   effective definer/search-path/ACL boundaries in the existing SQL test owner.
4. Verify actual legacy equivalence, counts/history/UTC semantics and whole-artist
   rollback, plus concurrent import/review/assignment/catalog/artist operations,
   absent-row inserts, stale pre-state, every lock boundary, deadlocks/timeouts
   and measured manual-write impact. A function SET timeout alone is not proof
   of the currently executing statement deadline or gateway transaction commit.
5. Prove real lost-reply/restart/persistence outcomes, conservative retry, fresh
   next-week work, unresolved blocking and restore/re-enrolment behavior. Matching
   rows alone cannot attribute a commit; unchanged pre-state cannot prove rollback.
6. Complete applicable isolated runtime/browser QA (existing owners;
   browser port 5174 only when authorized), then obtain separate activation
   approval. No exactly-once, hosted safety or production-readiness claim.

Git: no staging, commits, pushes or branch changes. Of 45 initially dirty/local
files hashed at entry, 33 remained byte-identical and eight were intentionally
updated for this stage (weekly store, approval, CLI, weekly tests, weekly guide,
server proposal, QA handbook and metadata). Four unrelated initial badge PNGs
were subsequently absent during read-only comparison; this task did not edit,
move, remove or restore them. The legacy manual UI/preparer/tests, original
literal fixtures, old SQL migration and prior reports remain byte-identical.
