# Phase 04B — Read-only weekly orchestration

Date: 2026-11-30, America/New_York.

**PARTIAL — implemented read-only paths locally verified; live integration remains blocked.** All 25 tests, type check, build, two synthetic owner-adapter scenarios and local HTTP checks pass following the operator's verification “go”. Existing-execution adoption, persistent summaries, owner-module adapters, plan/review/ledger observation and conservative restart handling are implemented. Live sync launch, authoritative plan creation and mutation remain explicitly blocked. No completed real import or complete Phase 04B live workflow is claimed. Earlier pending sections below preserve the implementation checkpoint; the final addendum records current results.

## Authorization and scope

The user requested proceeding with Phase 04B while the two existing repositories remain read-only. The Phase 04 boundaries also prohibit real sync/import and activation without separate authorization. The earlier “go” authorized Phase 04A installation and verification; it is not assumed to authorize all future tests. A request for Phase 04B offline tests/type check/build is pending under the user's supplied AGENTS.md test-confirmation instruction.

Work remains in `A:/CODING/fanryval-operations-agent`. The Phase 04 requirements and current agent code were read again. Read-only inspection of `A:/CODING/music-history-codex` covered the current weekly planner, approval, canonical store and guarded runner contracts; inspection of `A:/CODING/music-history-youtube-channel-import` covered supervisor lock acquisition and existing flags. Earlier Phase 01–03 reports remain context as recorded in 04A. Neither owning checkout was edited, initialized, used as a command working directory or connected to a database by this task.

## Contract findings and deliberate blockers

1. **Sync launch is blocked under the current read-only authorization.** The real supervisor writes checkpoints, backups, CSVs, journals and logs in its checkout. `run` without a manifest records `SYNC_START_REQUIRES_SEPARATE_AUTHORIZATION` and launches nothing. No runtime launch override is introduced. The existing `py -3 weekly_sync.py` command and manual behavior remain intact.
2. **Supervisor lock acquisition has a concurrency limitation.** `weekly_sync.py` checks an existing lock, checks PID liveness and then publishes its lock in separate filesystem operations. Its file publication is atomic, but acquisition itself is not an exclusive-create claim. Agent-exclusive locking cannot exclude a simultaneous independently launched manual supervisor. A future live-start integration must resolve that race before promising universal no-overlap. No source fix was authorized or made.
3. **Authoritative plan creation is still unavailable through a supported CLI.** `weekly-import-review.js plan` consumes offline snapshots and seals provisional evidence. This agent does not silently substitute that for authoritative preview. After valid provenance without an existing plan, it records `AUTHORITATIVE_PLANNING_BRIDGE_UNAVAILABLE`.
4. **Existing sealed plans can be observed without mutating importer history.** The worker reuses owning functions `verifyWeeklyInputs`, `readSealed`, `securePath`, `verifyStaging` and `assertWeeklyApproval`. It does not call `withHistory` because that creates a writer lock in the owning checkout. It validates a selected registered run, staged bytes and current review, rechecks content and rejects a visible importer writer. These are explicitly non-executable observations; they do not replace the owning authoritative store's full global locking/deduplication checks.
5. **Mutation remains disabled.** There is no execution sender, switch, credential acquisition, approval fabrication or smoke-module enablement. A valid existing review cannot override activation. An existing completed runtime ledger can be reported only as `completed-observed`, not as a mutation performed by this agent.

Minimal separately proposed source-side work: an atomic supervisor-start contract respected by manual and agent starts; and a documented importer bridge for provenance-to-authoritative-plan plus canonical store inspection under its own lock, preserving the existing protected pin, in-memory authentication, no-op behavior, consolidated terminal approval, expiry/revocation and disabled execution gates. This report proposes interfaces only and does not request or assume permission to implement them.

## Implemented behavior

- `backend/runs.ts`: simple per-run JSON under configured agent state, persistent UUID/ISO week/timestamps/status/stages and manifest/plan/review/ledger references. Exclusive `.run.lock`, atomic temporary-file publication and file fsync; incomplete/corrupt state and persistence failures fail closed. No stale-lock takeover or auto-repair.
- `backend/workflow.ts`: completed-execution adoption, owning provenance verification, explicit blocked planning path, optional existing-plan observation and refresh. Week/provenance/execution/plan/target bindings must agree. Missing/invalid inputs stop; uncertain work stays unknown. Pending/unknown work blocks new starts, and previously adopted nonfailed weeks cannot become fresh replacement runs.
- `backend/importer-worker.ts`: adapter around existing owning validation functions. Checks canonical selected history, registry membership, sealed plan/ledger/review identities, staged bytes, artist membership/status and review validity. Projects a narrow summary rather than storing candidate rows, credentials, actors or raw upstream errors.
- `backend/offline-guard.cjs`: worker-side fetch/core-network denial before importing owner modules. The existing Windows permission helper may run read-only via PowerShell; no helper/source changes.
- `backend/process.ts`: literal argument arrays, `shell: false`, hidden Windows subprocesses, bounded JSON output, deadline and raw-stderr discard. Production workflow launches only the agent's read-only worker, never the sync supervisor or source-writing importer CLI.
- `backend/cli.ts`: `run [--manifest <canonical path>] [--import-run <existing importer ID>]` and `refresh-run --run-id <agent UUID>`. Failed/blocked/unknown runs exit 1; waiting, no-op-reviewed and prior-completion observations are distinct statuses.
- `backend/preflight.ts`: status now exposes sanitized agent summaries without artifact paths. Unobserved external runs remain unenumerated. Persisted running records are conservatively shown as unknown until inspected.
- `backend/server.ts`: corrupted/unavailable state returns sanitized HTTP 503 rather than allowing a status read exception to terminate the server.
- `frontend/main.tsx`: minimal phase/current-status wording adjustment. Full stage/history/controls UI is still 04C scope; no privileged HTTP endpoint added.
- `tests/workflow.test.ts`: 17 focused synthetic cases written; not executed at this checkpoint. Existing eight 04A cases retained.
- `README.md`: exact CLI commands, artifact locations, observation semantics, locking/restart policy and blockers.

Agent summary files are `runtime/state/<UUID>.json`; logs are `runtime/logs/<UUID>.log`. Log records contain only timestamp/status/code. No agent workflow was invoked against real artifacts during implementation, so no real run records or source history were created. The agent does not maintain a competing approval or import ledger.

One review applies to the exact existing plan. Missing/invalid/expired/revoked review reports `awaiting-review`. A valid offline plan reports `OFFLINE_PLAN_NOT_EXECUTABLE`; a valid guarded plan reports `GUARDED_EXECUTION_DISABLED`. A reviewed no-work plan reports `no-op-reviewed`. Runtime-confirmed prior completions require correlated attempt/work/target/plan evidence before contributing to completed counts. Queued counts mean recorded candidate creations from those imports, not current queue inventory or publication. Published-song contribution remains zero because this importer stages new candidates for separate review.

Refresh can inspect available artifacts after interruption but retains the unknown hold. It never restarts sync, rebuilds a plan, resends an artist or converts matching state into rollback/commit proof. Leftover agent locks require manual investigation; no age/PID shortcut exists. Filesystem checks/fsync do not promise power-loss durability on every Windows storage device.

## Verification status

**Not run pending confirmation:** `npm test`, `npm run typecheck`, `npm run build`, real owning-adapter fixture execution, local HTTP checks or browser rendering. No prior Phase 04A passes are promoted to current-tree results.

Written coverage comprises 17 new workflow cases plus the eight existing foundation cases. New cases cover ISO-week boundaries, blocked live launch, provenance adoption/planning gap, bound review wait/invalidity, disabled/offline execution, no-op acknowledgement, recorded completion/count semantics, unknown hold, invalid manifest/active sync lock, changed identity, duplicate/stale agent locks, restart, literal-argument fixture subprocess/stderr handling, interruption, duplicate-week adoption, corrupt temporary state and unrelated provenance. These injected observations are not proof of real importer parsing/approval/ledger behavior or any database effect.

Suggested authorized offline commands from this repository:

```powershell
npm test
npm run typecheck
npm run build
```

No new dependencies or installation are required. The supplied source interface was inspected statically only. The real owner adapter, subprocess deadlines, persistence faults and frontend status changes need runtime checking before this source is considered verified. Tests of actual sync failure and new authoritative plan creation remain blocked with their integration paths; fixture observations must not be presented as completion of those capabilities.

## Remaining work

Confirm the Phase 04B offline checks and resolve failures, then exercise the read-only owner adapter with temporary synthetic provenance/history through existing owner modules. Obtain separate scope decisions for the live sync-start race and authoritative importer bridge before enabling either path. Continue 04C–04E only with those blocked states accurately represented.

No real sync/import, database access, migrations, activation, scheduling, dependency upgrade, Git initialization/staging/commit/push/branch change or GitHub modification occurred. Both existing repositories remain unchanged by this task. Production TLS/Auth/gateway, migration provenance, existing source security drift and deferred browser parity remain separate release considerations.

## Authorized verification closeout — approximately 23:01 ET

The user authorized the proposed Phase 04B checks with “go”. No failures were found in the 25-case suite, compilation, build or adapter checks; no production implementation correction was needed during this verification pass. Added one explicit support harness and its README instructions to verify the adapter's actual owning-module contracts without writes in the owner checkout.

| Command / check | Result |
| --- | --- |
| `npm test` | **25/25 passed**, zero failures/skips/cancellations; 1,003.5 ms reported test duration |
| `npm run typecheck` | Passed, exit 0 |
| `npm run build` | Passed, includes `tsc --noEmit`; Vite 8.4.0 built 15 modules |
| `node --require ./backend/offline-guard.cjs scripts/verify-owner-adapter.mjs --checkout A:/CODING/music-history-codex` | Passed both work and no-op scenarios using actual owner functions in a temporary source mirror; no network/database or mutation |
| Temporary HTTP checks on `127.0.0.1:4781`, production and development | Both passed home/status requests, Phase 04B status and disabled execution; POST returned 405 and foreign Origin returned 403 |

The separate support harness copies exactly nine selected owner source files byte-for-byte into a temporary checkout: weekly planner, weekly approval, local store, permission helper, history policy, import contract, preparation CLI, shared preparation and CSV utilities. It creates synthetic provenance for ten complete batches and synthetic Master data or a zero-change week. It uses the actual copied owner's planner and protected local store to prepare sealed fixture history, then the agent's production worker/process adapter and workflow to observe it. Source copies are test inputs only; the normal agent continues to load the configured owning modules without vendoring them.

Observed scenarios:

- **Work:** actual owner provenance verification and staged plan observation succeeded; missing review reported waiting; an explicitly fixture-only receipt produced `OFFLINE_PLAN_NOT_EXECUTABLE`; an expired fixture receipt returned to waiting.
- **No-op:** actual zero-file owner plan/staging/provenance succeeded; an explicitly fixture-only acknowledgement produced `NO_OP_ACKNOWLEDGED_NO_IMPORT`; its expiry returned to waiting.
- For both scenarios, changing manifest eligibility caused the actual owning verifier to reject it. A guarded subprocess denied a network fetch. Execution stayed disabled and published-song contribution remained zero.

The fixture receipt uses the owning module's existing test callback against temporary synthetic history. It is not a real human/operator approval, does not touch canonical owner history and is never eligible for real execution. The scenarios establish compatibility of the read-only adapter with current owning source and native Windows permission checks; they do not establish authoritative live preview, real operator approval, committed imports or database behavior.

The harness checked SHA-256 of all nine original owner source files afterward: **nine unchanged**. It removed only its captured temporary directory after checking its resolved parent/name. The temporary HTTP listeners were closed in `finally`; no server or synthetic history was left running/in the source checkout. No real agent run was started, and no real runtime summary/approval/ledger was created. Browser rendering and client-side interactions were not visually checked; HTTP results are not browser verification. The synthetic suite does not prove all persistence failure or subprocess deadline outcomes.

The 25 portable test cases and two owner-adapter scenarios are separate results, not a 27-case unit-suite claim. No owning repository test suite, live supervisor, database, migration, scheduler or activated importer was run. No dependencies changed during this pass; the earlier audit result was not rerun or promoted into a new broad security claim.

**Current stopping point:** the implemented read-only Phase 04B paths are locally verified. Phase 04B overall remains partial because live sync and authoritative new-plan creation are blocked by the authorization/interface findings above. The next integration decision is authorization and design for the minimal source-side bridges, especially atomic supervisor launch and canonical authoritative importer planning/inspection. Existing source repositories, GitHub and Git history remain unchanged by this task; no commit or push was made.
