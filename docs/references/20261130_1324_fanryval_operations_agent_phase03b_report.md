# Phase 03B revised import safety report

Verdict: **PARTIAL**. The nonblocked local-file components are implemented:
verified byte/provenance preparation, provisional weekly JSON/Markdown plans,
artist grouping, one interactive local review, protected durable local history,
duplicate/retry restrictions and conservative readback reconciliation. No live
execution, database authentication/target attestation or guarded server mutation
is enabled. The retained conflicting migration and reviewed server guard are
explicit release gates, not silently waived requirements.

## State and scope

- Date: 2026-11-30, America/New_York; task began shortly after 13:00 ET.
- Checkout: `A:/CODING/music-history-codex` only; `codex/ai-agent`.
- Starting/final HEAD: `f6a3a3e8b0dde3b76dcd23cd6fc80ad2e35ead84`.
- Prior Phase 01/02/02B/03 reports and effective importer source reviewed.
- The user's earlier explicit confirmation for Phase 3 offline tests/build/lint/
  static checks covers this continued Phase 3 scope; no database/Playwright
  runtime test was run. The additional confirmation question did not expand
  authorization to any database operation.
- No commit, push, staging, GitHub change, branch switch/reset/stash/clean,
  dependency installation, production operation, real import, sync or artist
  creation. No database connection/query, Supabase startup/reset/repair,
  migration application or new mutation-function implementation.
- The sync repository was read only for reports, manifest/checkpoint/provenance
  schema and canonical paths. No Antigravity/sync checkout edits. Tests used
  synthetic temporary trees, not real CSVs or project data.

## Changed files and interfaces

| Path | Purpose |
|---|---|
| `scripts/lib/weekly-import-plan.js` | Verify actual Phase 01 journal/checkpoint/manifest/CSV bytes, reuse Phase 02 preparation, group artist work, generate checksummed plan/review and conservative reconciliation |
| `scripts/lib/import-local-store.js` | Explicit initialization, restrictive local storage, sealed/checksummed files, exclusive global writer lock, run registry, per-artist attempts/reviews, cross-run duplicates and fail-closed persistence |
| `scripts/lib/import-local-permissions.ps1` | Native Windows owner/DACL protect/verify using .NET; no Security cmdlet dependency |
| `scripts/lib/weekly-import-approval.js` | Consolidated interactive local review, OS-account attribution, 24-hour expiry, binding checks and revocation |
| `scripts/weekly-import-review.js` | Local-only `init`, `plan`, `inspect`, `approve`, `revoke`, `reconcile`, `resolve`; no execute/yes/force command or network adapter |
| `scripts/__tests__/weekly-import-safety.test.js` | New owning weekly provenance/filesystem/review suite, retaining existing 85 baseline cases unchanged |
| `scripts/weekly-import-review.md` | Commands, exact trust boundaries, limits, durability, retention/recovery and remaining gates |
| `scripts/lib/phase03b-server-proposal.md` | Migration disposition, no-table target proposal, single-call artist feasibility and guarded execution review |
| `.gitignore` | Ignore canonical `import_history/` runtime artifacts |
| `scripts/lib/song-import-safety.md` | Add supersession/release-blocker notice; retain historical fixture contract |
| `docs/qa/TESTING_HANDBOOK.md`, `docs/qa/data/qa-metadata.json` | Current ownership, risk and provisional status; no accepted baseline rewrite |
| This report | Evidence and exact remaining authorization/runtime gates |

Main provisional interfaces:

```js
verifyWeeklyInputs({sourceRoot, manifestPath}); // actual bytes + revalidation
await buildWeeklyPlan({sourceRoot, manifestPath, context, target, snapshot, runId});
// {plan, markdown, staging}; plan.liveExecutionEnabled === false
initializeHistory(root);                       // explicit; never auto-recreate
await withHistory(root, store => { /* local-only operations */ });
await approveWeeklyPlan(store, week, runId, {confirm, now});
assertWeeklyApproval(store, week, runId, {now});
revokeWeeklyApproval(store, week, runId, {reason, now});
reconcileArtist(artistPlan, actualSnapshot, targetId);
executeWeeklyArtist();                         // always LIVE_EXECUTION_DISABLED
```

## Migration conflict disposition

`20261130153649_song_import_safety_readback_contract.sql` remains byte-identical.
SHA-256:
`A85F8C5F3972727175CDE130884C39436712E5D3FB88D24E4FE10CDF7F7CD616`.

Authorized Git evidence: untracked, absent from available Git history, unchanged
HEAD. That proves local source status, **not** unapplied/private status in every
database or external copy. No database/hosted evidence was authorized or read.
It therefore was not rewritten, removed, moved or applied.

**RELEASE BLOCKER: do not deploy/apply that source.** It creates three disallowed
target/approval/receipt tables. Direct storage dependencies are its DDL/FKs/RLS/
revokes, target INSERT and the read RPC's target SELECT. The old fixture test
checks its source strings; no real application transport uses the tables.
New weekly modules use no database-backed storage and add no new SQL.

The proposal identifies the minimal removal if unapplied/private status is
established: remove the three definitions and dependent statements, retain the
authenticated read-only projection/grants/search path, and replace table-based
target validation with separately reviewed server attestation. If already
applied anywhere, preserve history and review a forward resolution; no DROP or
ledger repair was invented. Actual migration provenance resolution requires
separate authorized evidence.

No authoritative replacement target mechanism is implemented. Supplied UUID/
endpoint/project JSON is labelled `unverified-offline-evidence`. A candidate
would combine a server-owned deployment identity, server-observed cluster/
database identity and a trusted adapter's expected endpoint/TLS pinning;
availability, privileges and clone/restore behavior need review. A caller label,
snapshot JSON or common `postgres` database name is never accepted as proof.

## Weekly plan, provenance and approval

The plan binds ISO week/run, latest sync execution, exact complete manifest,
provenance checksum, ordered original-byte identities and candidate rows,
preparation context/artist mapping, target evidence, preview and artist effects.
The verifier reconstructs the Phase 01 weekly change chain from declared
executions/attempts and complete-child journals, compares the complete changed
file lists, checks every batch/result/checkpoint/backup, denies a present sync
lock and verifies current CSV SHA-256/size. Paths, source markers, traversal,
links, partial/legacy/corrupt evidence and preparation failures fail closed.
Evidence/journal listings/bytes are revalidated after capture. Captured buffers,
not re-read mutable paths or caller hash assertions, feed the existing preparer.
Captured original bytes are limited to 128 MiB total, plus existing per-file and
candidate/payload bounds.

Staged copies under protected `approved_inputs` are rehashed against the sealed
plan before review/inspection/reconciliation. The Markdown report is reproduced
and compared too. This is equivalent verified preparation under a trusted local
operator, not WORM storage or adversarial immutability. The original source may
change later without changing staged work. Context and exact candidate payload
remain bound. Empty/filtered files remain explicit no-ops; unresolved data or
overlapping files block the whole plan. Skipped sync artists are explicitly
unknown because Phase 01 does not enumerate them, rather than fabricated as none.

The local terminal prompts once for `REVIEW <full plan checksum>`. Receipts bind
plan/preview/target, current logged-in OS account/SID or UID/host, approval UUID,
time and expiry. They are `local-review-only`, with `databaseActor: null`, and
cannot enable execution. CLI pipes/booleans/yes flags do not complete the prompt.
The host-authenticated operator boundary is explicit: no adversarially secure
server proof of a human act is claimed; database authorization is unchanged.

The weekly review TTL is **24 hours**, superseding the old fixture's 15-minute
policy for the new weekly contract. Revocation records operator/time/reason.
Renewals/revocations are retained in local review history; attempt records bind
the then-current review identity. Material content/target/preview/staged-byte
changes invalidate approval; actual changed runtime state would require fresh
authoritative preview and approval. That runtime check remains blocked, so
current receipts confer no execution authority. Expiry/review renewal never
authorizes replay of completed, satisfied or unknown artists.

## Per-artist atomicity and concurrency findings

The planner groups one-artist files by snapshot artist UUID, preserving original
file indices and original row order. Mixed-artist files are blocked, not split.
Cross-file video overlap is blocked. For this restricted domain, one existing
RPC call containing the concatenated artist rows can preserve the current
Master/Skipped semantics: no cross-file duplicate is erased, each row retains
source_type, last-row-wins within files is unchanged, and counts sum to artist
totals. A single actual call would provide artist-unit transaction rollback.
Several client requests, per-file compensation or mock rollback would not.

No mutation sender is implemented. Runtime equivalence, constraints/triggers,
date timezone, counts and rollback still require isolated verification. Matched
counts are distinguished from changed semantic projections; changed-row counts
exclude server-generated metadata timestamps. Nothing is published directly
from staged review candidates, and the manual UI remains unchanged per-file.

The importer advisory lock covers other imports, but not all review/catalog/
artist writers. Row locks alone do not protect absent identifiers. A wrapper
must acquire reviewed concurrency controls, re-read relevant state inside the
same transaction and protect it through the existing single RPC and commit.
Possible relation locks would affect unrelated manual work and can conflict
with review lock ordering. No broad locks or new mutation functions were added.
The legacy temp table's ON COMMIT DROP lifetime also precludes naively calling
the importer several times inside one wrapper transaction.

The proposal specifies current admin/tab/session/target checks, exact payload
and artist membership, expected-state validation, bounded lock/statement
timeouts, contention/deadlock review and real concurrent-writer tests. Approval
of a precise guard and its effect on manual operations is required before
implementation. Authorization/target/shared-state failures must stop future
execution; only isolated proven rollbacks could permit other artists to
continue. These orchestration/runtime guarantees are not claimed from mocks.

## Local ledger, duplicate protection and reconciliation

The history root is single-host/single-ledger, ignored by Git and protected by
native operator-only permissions. One exclusive-create owner lock spans all
reads/writes/reviews/duplicate checks. Locks are never stolen by age/PID.
The run registry and all registered plans/ledgers must agree; missing/corrupt
files, orphan runs, unfinished temporaries and failed persistence stop progress.
Duplicate work identities and overlapping video IDs for the same pinned UUID
or endpoint block new local runs, including relabelled project metadata. A
second history/host or adversarial local edits are not distributed deduplication.

Writes use unique temporary files, file fsync and same-directory atomic
publication/replacement. Parent directories are flushed where Node supports
it; Windows/NTFS file operations were tested, but directory/power-loss durability
on every storage/filesystem is not promised. Exclusive publication never
overwrites an existing artifact. Persistence failures poison the active writer;
leftover temporaries remain for human investigation rather than auto-cleanup.

Per-artist local intent is persisted as unknown before any future sender could
act, with stable work/target/plan identity, attempt UUID, operator/review binding,
pre-state and timestamps. There is no sender. Fixture-only confirmed rollback/
completed statuses exercise transition rules without claiming database proof.
Retries retain original plan/input and attempt history. Completed/satisfied/
unknown artists cannot be automatically replayed. No credentials/session tokens
are intentionally stored; credential-shaped data is rejected and logs contain
narrow events rather than raw upstream errors. Arbitrary undisclosed secret
strings cannot be identified perfectly; operators must not place them in inputs.

Local history and the remote database cannot commit atomically. Crash after
commit but before local outcome leaves unknown. Matching intended readback is
`satisfied-unattributed`, never proof of that attempt or writer. Matching
pre-state still does not prove rollback; mismatches/absence remain blocked.
The CLI's supplied JSON readback is unverified and reports observations without
upgrading ledger status. Human resolution records actor/reason/evidence and a
`hold-no-replay` decision; it cannot fabricate committed/rolled-back evidence.
No exactly-once claim, database receipts or automatic destructive rollback.

Retain/backup the complete protected root and registry while no writer is
active. Restore/lost/stale/corrupt history requires writer freeze, forensic
preservation, explicit human recovery and separately authorized readback. An
older backup must not authorize replay of possibly committed work. There is no
auto-prune, backup service, force-unlock or repair command. The full policy is
in `scripts/weekly-import-review.md`.

## Verification evidence

Scope: synthetic local data and offline network guard; unchanged starting HEAD
plus the uncommitted edits. Existing manual literal fixtures and owning suites
were preserved. Commands below are local, with no runtime database/Playwright
fixtures or actual interactive human approval exercised by the agent.

| Exact command | Result |
|---|---|
| `node --test --import ./scripts/__tests__/helpers/csv-offline-guard.js scripts/__tests__/song-import-safety.test.js scripts/__tests__/prepare-song-csv.test.js` | Baseline 34/34 passed, no failures/skips |
| `node node_modules/vitest/vitest.mjs run src/admin/CsvImporter.test.jsx src/admin/csvImportUtils.test.js` | Baseline 51/51 passed, no failures/skips; preserved total 85 |
| `node --test --import ./scripts/__tests__/helpers/csv-offline-guard.js scripts/__tests__/weekly-import-safety.test.js` | Initial 7 passed / 12 failed; ACL Security-cmdlet autoload unavailable and one incorrect empty-context expectation. Fixed to .NET ACL APIs and authoritative missing-artist case. Subsequent 19/19 passed; expanded run 21/21 passed, no failures/skips, 285.61 seconds. The orphan case was then verified separately; final source has 22 distinct cases |
| `node --test --import ./scripts/__tests__/helpers/csv-offline-guard.js --test-name-pattern 'weekly interactive review\|persists unknown intent\|fsync failure\|prevents duplicate' scripts/__tests__/weekly-import-safety.test.js` | 4/4 passed after final approval-history/ledger consistency changes, no failures/skips; 148.82 seconds |
| `node --test --import ./scripts/__tests__/helpers/csv-offline-guard.js --test-name-pattern 'unregistered run\|approval-bypass' scripts/__tests__/weekly-import-safety.test.js` | 2/2 passed, native orphan detection and offline CLI bypass denial |
| `npm run build` | Passed; 2209 modules, plugin timing advisory |
| `npm run lint` | Passed, 0 errors; one existing generated `coverage/sorter.js` unused-disable warning |
| `node node_modules/eslint/bin/eslint.js scripts/lib/import-local-store.js scripts/lib/weekly-import-plan.js scripts/lib/weekly-import-approval.js scripts/weekly-import-review.js scripts/__tests__/weekly-import-safety.test.js` | Passed, no errors/warnings on new JavaScript |
| `npm run security:baseline` | Exit 1, existing accepted-source drift including original migration and expected `.gitignore` change; 31 behavioral/hosted controls UNVERIFIED |
| `npm run generate:qa-docs` | Exit 1, existing missing historical evidence and stale accepted manifest hashes; no generated files changed |
| `npm run validate:qa-docs` | Exit 1, same separate historical blockers |
| `git diff --check` | Passed, existing LF/CRLF notices only |
| `git check-ignore import_history/synthetic/approval.json` | Confirmed ignored |

Native filesystem tests cover hashes/provenance, stale/incomplete/journal/lock
conditions, payload/context/preview binding, ordered grouping, staging changes,
host permissions, exclusive locking, cross-run duplicate/overlap/relabel denial,
weekly review/expiry/revocation/history, durable intent, restart/retry policy,
unknown/unattributed readback, human holds, corruption, orphan/temp state,
exclusive-write/fsync failure and disabled execution. They are not proof of
SQL auth/atomicity/locks, real crashes/power failures or hosted safety.

Evidence totals: **85 preserved baseline cases plus 22 distinct new cases
passed across the expanded and incremental runs**. This is not a claim that a
single 107-case command ran, or that a full release/runtime suite passed. The
final ledger/review changes received the four-case targeted rerun; the later
orphan/bypass case and final new-JavaScript lint also passed. Existing manual
source/test files remained byte-identical after their baseline run.

## Remaining authorization and runtime gates

1. Establish migration application/private-source provenance using separately
   authorized evidence; review the appropriate minimal source/forward change.
   Do not apply the retained conflicting migration.
2. Review/approve the no-table authoritative destination identity and precise
   guarded single-RPC-per-artist wrapper, lock order/modes, contention and
   timeout policy. Only then implement server mutation code separately.
3. Separately authorize a truly isolated runtime and any migration execution.
   Never use/repair the shared Phase 02B stack or bypass its historical 233/229
   source-ledger guard. No claim that current deployed contents match source.
4. Extend owning `supabase/tests/admin_mutations_test.sql`: real admin/nonadmin/
   moderator/guest/anonymous-session/service-role auth/grants/search paths,
   destination/config/clone mismatch, UTC and malformed input; actual artist
   rollback and sequential-file parity; concurrent manual imports/Keep/Delete/
   catalog/artist changes; lock/deadlock/timeouts; lost replies and local crashes.
5. Keep `tests/admin/admin.spec.js` as browser owner and use 5174 for future
   authorized browser parity. No new browser/master IDs or production journeys
   were added; no guest/signed-in behavior or Muse/Drive change.
6. Phase 04 may consume only provisional local contracts. It must not activate
   this importer until all essential guards/authorization/runtime checks pass.
   No Phase 04 repository, watcher, scheduler/dashboard or AI integration here.

Controls reviewed: `SEC-DB-001/002/003/008`, `SEC-RPC-001/002/003`,
`SEC-AUTH-002`, `SEC-APP-001/003/006`. Historical findings and canonical baseline
classifications remain unchanged. No source/evidence hashes were accepted to
conceal drift. Runtime security and current hosted parity remain unverified.

## Final preservation and resources

Initial 29 modified/untracked files were byte-hashed before edits. Only the two
QA documents and the old contract document intentionally receive current-phase
additions/clarifications. Existing manual importer, literal/unit/browser tests,
Phase 02 preparer/CLI/fixtures, Phase 03 modules/test, task files, historical
reports and conflicting migration remain unchanged. Final hash comparison and
Git status were checked after verification: **26/29 initially dirty/untracked
files byte-identical**, with only the three intended documentation updates
listed above. The conflicting migration hash exactly matches the initial hash.
The four pre-existing manual importer/unit/browser tracked edits were not
changed. New tracked modification: `.gitignore`; nine new untracked deliverable
files are the modules/helper/CLI/test/two documents/report listed above.

Final tracked status:

```text
 M .gitignore
 M docs/qa/TESTING_HANDBOOK.md
 M docs/qa/data/qa-metadata.json
 M src/admin/CsvImporter.jsx
 M src/admin/CsvImporter.test.jsx
 M src/admin/csvImportUtils.test.js
 M tests/admin/admin.spec.js
```

All initially untracked files remain. Phase 03B additions remain untracked;
`scripts/lib/song-import-safety.md` remains an intentionally updated initially
untracked document. No index/staged diff; branch/HEAD unchanged. Historical
reports/task files are preserved, and no generated QA file changed.

Existing Node dependencies were sufficient; no dependency installation. The
initial optional PowerShell Security cmdlet autoload failure was handled by
native .NET ACL APIs, not a new dependency. Missing historical local-only QA
evidence and incompatible/deferred isolated runtime remain reported blockers.
No canonical history root or real plans/approvals/imports were created by tests;
synthetic temporary trees were cleaned by their test owners. No files staged,
commits created or pushes made; branch/HEAD remain unchanged.
