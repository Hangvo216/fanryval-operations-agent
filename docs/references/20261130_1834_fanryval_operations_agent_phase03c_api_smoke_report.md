# Phase 03C final API smoke report

Date: 2026-11-30, America/New_York.

**PHASE 03 — V1 LOCAL API VERIFIED**

The essential authenticated committed flow, independent readback, durable local ledger, completed-work no-resend, separately approved later-week refresh, non-admin denial and cleanup passed. Recommend proceeding to **Phase 04 standalone agent development using the existing contract**. This does not authorize production activation or implement Phase 04.

## Source, authorization and destination

- Checkout: `A:/CODING/music-history-codex`; branch `codex/ai-agent`.
- HEAD: `be5fc689d97f7539c641e3f936fc318f319ca13a`, with the preserved existing B.1/shared-local worktree changes. This is worktree evidence, not a clean committed revision.
- Normal guarded runtime source SHA-256: `c3573264286d989f17941a177eb1b7bac83ff45d75d80e3ac7c65010b5c0144f`; identical before/after smoke.
- Primary local database: `supabase_db_music-history`, `127.0.0.1:54322`, database `postgres`. The connection's cluster identifier matched the selected container before fixture writes.
- API discovered from running gateway bindings and actual Auth issuer configuration: **`http://127.0.0.1:54321`**, issuer `http://127.0.0.1:54321/auth/v1`.
- Running components: Kong 2.8.1, GoTrue v2.196.0, PostgREST v14.5.
- User approved the exact scope in `20261130_1803_fanryval_operations_agent_phase03c_api_smoke_authorization.md`, including committed synthetic setup and the narrowly session-bound temporary HTTP exception. The two weekly approvals below were obtained separately after actual review artifacts existed.
- Migration ledger remained **237**, latest `20261130193238`; no migration was created/applied/repaired in this API smoke. Guard SQL SHA-256 remains `c6f590b3b2605280737b7fdf67b288735d3ff8f8584d917cd1f1042cc43e5476`. Current 237-file source manifest remains the B.1 manifest, SHA-256 `a31f7b96d21e9aa98bee16b0b3867e91f717c94e634269d7d0ebf5d35c0d5628`.

## Actual test path and its explicit differences

Support helper: `scripts/__tests__/helpers/guarded-import-api-smoke.js`, adjacent to the existing guarded-import owner's SQL helper. It is an explicitly invoked interactive smoke helper, not an application entry point or automatically enabled CI test. No separate API server, importer, database table or recovery service was introduced.

Dedicated synthetic admin and ordinary users were created through the existing local Auth admin facility. Password sign-in through `/auth/v1/token?grant_type=password` returned genuine Auth-issued tokens. Their subject/issuer and owned `auth.sessions` rows were checked. Setup credentials were not the importer identity: guarded requests used the synthetic admin's genuine bearer token and the local publishable API key. The ordinary-user check used its own genuine session.

Before enrollment, a real HTTP call to existing `admin_update_artist` changed only the synthetic artist; an independent PostgreSQL read observed that commit, proving the discovered gateway reaches the selected database. The newly installed guard's REST schema cache was refreshed with `NOTIFY pgrst, 'reload schema'`; no service restart or migration repair occurred.

Original definitions/owners/ACLs of the two enrollment helpers and `private.require_song_import_caller_v1(jsonb,boolean)` were preserved. A dedicated advisory lock serialized this smoke. Temporary helpers returned enrollment only for the exact synthetic admin UUID and genuine session UUID. The temporary caller helper retained the normal authorization/session/state/write-policy checks and allowed only the exact loopback HTTP origin instead of its normal HTTPS predicate. Other sessions had no usable enrollment; existing manual RPCs, public guard bodies, grants and locking policy were not changed.

PostgREST's installed v14 defaults and actual environment/database override inspection established commit behavior and statement-timeout hoisting configuration; real committed readbacks additionally established successful commit behavior for these calls. GoTrue's versioned configuration and absence of session overrides established zero timebox/inactivity limits and single-session disabled. Policy flags were not enabled solely from an assumed HTTP error/rollback classification. No long-running cancellation/deadline stress test was performed. Config-dump attempts were unavailable due to a bind conflict, so this is explicitly configuration/defaults plus successful-request evidence, not a successful config dump or crash-recovery proof.

An owner-protected task-local copy of the existing guarded JavaScript module changed only its existing constant gate, exact loopback-HTTP validation and import locations. It used the existing adapter's real fetch path in runtime mode, the existing planner/preparer/binder, approval module, store, runner and separate protected pin/history. Temporary module SHA-256: `ec0ed47c3c7efdee950447588f55a6baa6141df19af523a185f3d7964b7bcd99`. The normal repository module, gates and HTTPS requirement remained unchanged. Runtime receipts belong only to the separate synthetic history and explicitly identified local test target; this does not establish production TLS or complete production adapter equivalence.

## Human approvals, commits and ledger

Synthetic artist: `3b80e90e-cc88-40a0-9fa5-32aaeb498a94`; label `smoke_2e25301105f4`. Synthetic target deployment ID: `7ba22789-fb05-45f5-8f8d-1b36b326912a`. Neither identifies a real artist or production deployment.

Two nonoverlapping eligible CSV files for this artist were prepared with the existing strict preparer: Master (one existing catalog song plus one new candidate) and Skipped New (one new pending candidate). Synthetic provenance represented ten completed batches without invoking any sync process. Each week's authoritative preview came from real authenticated guarded HTTP RPCs before the consolidated review.

| Evidence | Simulated W49 | Simulated W50 |
|---|---|---|
| Human-approved plan | `6b926dcee8f12fdfe693b21d62dfb4a00a21d709310c3767ef8dca53f86f28ff` | `e660eb7aaa70e2b2d67bdb02241d1465da732363dd5dc4007abfd2ed21d69295` |
| Attempt | `f6ab2e5e-009f-48f6-a3d3-9afedfd78519` | `316c326a-a0c2-4a0c-a403-2712e140e91f` |
| Existing song views | 10 → 20 | 20 → 21 |
| Aggregate response/preview counts | updated_songs=1, queued_new=2; other counters=0 | updated_songs=1, updated_pending=2; other counters=0 |
| Guarded mutation HTTP calls | 1, status 200 | 1, status 200 |
| Fresh readback | 1 catalog song, 2 pending review rows | same 1 catalog song and 2 pending rows |
| Reopened ledger | completed-verified, one attempt, committed acknowledgement and verified records | completed-verified, one attempt, committed acknowledgement and verified records |
| Re-run completed plan | skipped; 0 extra mutation calls | skipped; 0 extra mutation calls |

The operator supplied each exact `REVIEW <plan hash>` phrase after its plan was shown. Those replies were forwarded verbatim to the existing interactive `approveWeeklyPlan` mechanism; no synthetic callback approval, force flag or automatic yes was used. The second approval was for a distinct later-week plan and new provenance, not a second approval for the same weekly import.

Before each mutation was sent, the helper independently opened the checksummed on-disk ledger and verified durable unknown intent with the matching outgoing attempt UUID. The normal runner then issued one consolidated artist RPC; the unchanged public guard has its one legacy importer invocation. The helper did not implement a second mutation engine or fabricate an acknowledgement.

After each real HTTP response, the runner performed its separate API readback and the smoke made another fresh guarded API preview. Each history was closed/reopened with the existing store before inspecting persisted status/attempt evidence. W50 creation passed the existing history policy only after W49's verified runtime completion. Fresh readback confirmed view count 21 and no duplicate catalog/review records. New candidates remained pending and unpublished throughout.

The ordinary user's real mutation request returned **HTTP 403 / SQLSTATE 42501**. No additional ambiguous committed write was deliberately created on the shared database.

## Cleanup and final state

The helper restored all three original private definitions in a transaction, then independently compared each definition, owner and ACL to the saved originals. All comparisons matched. Both enrollment helpers return NULL. The copied enabled module was removed; normal runtime source hash, disabled constant and HTTPS validation were rechecked.

Only the recorded synthetic entities were deleted in foreign-key-safe order, including artist-generated mastery badge definitions and fandom. Exact-ID independent checks after cleanup found **zero artists, songs, review queue rows, fandoms, badge definitions, users or sessions** associated with the final smoke fixtures. Separate earlier diagnostic fixtures were also cleaned. The ledger remains 237 versions. Immutable/service audit trails are not represented as application fixtures or rewritten by this cleanup.

Sanitized evidence, synthetic CSV/provenance, reviews, approvals and durable ledgers remain under:

`A:/CODING/music-history-codex/tmp/phase03c-api-smoke-20261130-1817-r3/`

Key evidence files: `evidence.json`, `independent-cleanup.json`, `original-private-definitions.json`, and each week's `history/<week>/smoke/{import_plan.json,import_plan.md,approval.json,import_ledger.json,import.log}`. Credentials and bearer tokens were kept in process memory and are absent from these written artifacts and tracked source.

Diagnostic setup issues were corrected locally: the task root needed an explicit owner FullControl grant before the existing ACL protector could run; a void RPC's empty response needed parsing without unconditional JSON; cleanup needed the artist-trigger-created badge definitions removed before the artist; and a test-only SQL string replacement needed a callback to avoid JavaScript interpreting the regex's `$'` suffix. No normal application/SQL source fix was required. Initial diagnostic artifacts are retained, and the first cleanup failure was resolved with exact-ID cleanup before the final run.

A preflight diagnostic mistakenly printed an existing local gateway key in tool output while redacting legacy JWTs. Its value is not repeated here or written into the smoke artifacts/source. It was a local key, not a hosted credential; shared gateway keys were not rotated as part of this narrowly scoped smoke. Treat local-key rotation as a separate owner decision if that diagnostic transcript is shared. This disclosure is separate from the functional verification verdict and should not be concealed as fully sanitized preflight output.

## Focused verification and documentation

- Real interactive HTTP smoke: both approved weeks, exactly two successful artist mutation calls in total; fresh API readbacks, reopened ledgers, duplicate no-resend, non-admin denial and cleanup passed.
- Existing guarded-import offline owner: **16 passed, 1 intentionally skipped SQL opt-in case**, no failures; network guard enabled.
- Existing weekly owner, focused `03C lost artist response`: **1/1 passed**, 34.53 seconds; durable unknown intent, halt and no retry. No real ambiguous commit was induced.
- Targeted ESLint for the new support helper passed.
- Earlier 17 SQL assertion groups and 132 offline import cases/build results remain evidence for unchanged implementation source; they were not unnecessarily rerun or presented as newly executed here. The subsequent shared-local SQL case remains a separate earlier run.
- QA generation/validation/tooling and source security baseline closeout are recorded below. Accepted security snapshots and historical evidence are not replaced.

Task-owned additions/updates: new interactive API smoke support helper, this report, authorization checkpoint, current guarded-import documentation, QA handbook/curated coverage and its derived coverage wording. Existing B.1/shared-local source changes were preserved; no normal importer, approval, store, runner, manual workflow, SQL migration or sync source changed in this smoke.

Playwright Impact Assessment: no user-facing application change, master spec/test ID, journey or Muse registry change. Browser parity and Phase 02B remain deferred; no browser/dev server or production journey upload was needed. No dependency installation or new required runtime resource was needed after the local task-directory ACL repair.

## Handoff limits

Proceed to Phase 04 development using the existing contract, with mutation disabled until separate release/activation approval. No Phase 04 or Phase 05 implementation occurred here.

Production HTTPS/TLS identity, deployment-specific Auth/gateway policy and deadlines, migration distribution/application provenance elsewhere, existing security drift, hosted readiness and deferred browser parity remain separate release gates. Shared-local defaults and a successful loopback test are not proof of production configuration. The earlier isolated Storage bootstrap is no longer a selected-path blocker and no new isolated environment was built.

V1 retains manual investigation of uncertain outcomes, no automatic replay/release, no replacement-plan recovery, no rollback-proof protocol, no exactly-once guarantee and no cross-host deduplication. Those deferred features are not prerequisites for the Phase 04 development handoff.

Branch remains `codex/ai-agent`; no staging, commits, pushes, GitHub changes, hosted/production/Playwright operations, real imports or sync runs occurred. API smoke created/applied no migrations.

References for configuration interpretation: [PostgREST v14 hoisted transaction settings](https://docs.postgrest.org/en/v14/references/configuration.html#db-hoisted-tx-settings), [PostgREST transactions](https://docs.postgrest.org/en/v14/references/transactions.html), [GoTrue v2.196.0 session configuration](https://github.com/supabase/auth/blob/v2.196.0/internal/conf/configuration.go). Observed requests/cleanup and actual service configuration, not documentation alone, support the local flow verdict.

## Final closeout

- Final lint passed; QA generation and validation passed; QA tooling passed 9/9, no failures/skips.
- Source security baseline exited 1 for accumulated drift; 31 other controls remain UNVERIFIED by that source-only command. No accepted inventory was updated. Relevant controls remain SEC-DB-003/008, SEC-RPC-001/002/003, SEC-AUTH-001/002 and SEC-APP-001/003/006; local smoke evidence does not close their hosted/general scope.
- `git diff --check` passed with checkout line-ending notices only; index empty; branch/HEAD unchanged.
- Independent final cleanup checked all three database-creating diagnostic/success attempts by their recorded exact UUIDs: zero retained artists, songs, queue rows, artist-targeted badge definitions, users or sessions. The successful attempt additionally checked fandoms, exact restored function definitions/owners/ACLs and removed runtime module.
- All migration source hashes still match the 237-file manifest. A scan of 81 written successful-scope artifacts found zero bearer-JWT/local-secret-key patterns. This does not erase the separate preflight tool-output disclosure noted above.
