# Phase 03C simplified Stage C — authorization checkpoint

Date: 2026-11-30, America/New_York.

**V1 verdict: BLOCKED — isolated runtime provisioning, migration application and test authorization pending.** This is a static preflight report, not completed runtime verification. No migration-chain replay failure has been established.

## Source and preserved boundaries

- Checkout: `A:/CODING/music-history-codex`.
- Branch: `codex/ai-agent`.
- Inspected HEAD: `be5fc689d97f7539c641e3f936fc318f319ca13a`.
- The entry working tree already contained Stage B.1 source/test/QA edits, the B.1 plan/report/manifest, and the simplified Stage C task. Those edits were preserved. This task adds only this report at this checkpoint.
- Reviewed the latest B.1 report, current guard/adapter/runner, local history policy, migration source/manifest, QA handbook, Playwright guide, and security baseline registry/findings/runbook/snapshot.
- The simplified Stage C task supersedes the old recovery acceptance criteria. Replacement-plan supersession and rollback-proof receipts are deferred; they are not independent blockers for V1 or the eventual Phase 04 recommendation.
- Both JavaScript runtime gates remain disabled. SQL deployment identity and policy helpers still return NULL. No general activation bypass, source change, new database function, migration, application table, recovery service or duplicate importer was introduced.
- No database connection, existing-stack change, hosted/production operation, sync run, real CSV import, dependency installation, staging, commit, push or Phase 04/05 work occurred.

Static source inspection is consistent with one consolidated approval, per-artist legacy importer calls inside the guard transaction, finite weekly/per-artist limits, local durable intents, reviewed no-op handling, duplicate restrictions and conservative unknown outcomes. The adapter does not infer rollback from HTTP/SQLSTATE: it marks these responses unconfirmed. Completed artists are skipped; unknown outcomes stop. These observations are not proof of PostgreSQL, gateway, auth, durability or contention behavior.

## Current manifest — exact comparison performed

Existing manifest: `20261130_1705_fanryval_phase03c_stage_b1_migration_manifest.json`.

- Manifest SHA-256: `a31f7b96d21e9aa98bee16b0b3867e91f717c94e634269d7d0ebf5d35c0d5628`.
- All **237** current SQL migration filenames, order and raw SHA-256 hashes match the manifest; zero mismatches or extra files.
- Consolidated guard: `supabase/migrations/20261130193238_guarded_song_import_artist_v1.sql`.
- Guard SHA-256: `c6f590b3b2605280737b7fdf67b288735d3ff8f8584d917cd1f1042cc43e5476`.
- Superseded `20261130153649_song_import_safety_readback_contract.sql` is absent and must never be applied under this proposal.
- Proposed source set is the entire current ordered 237-file chain, unchanged, starting at `20260817230016_remote_schema.sql`. No required migration will be silently skipped. This set has not been proven replayable on a fresh platform baseline.

Unknown historical deployment/distribution provenance remains a separate release gate. No new investigation of existing or hosted databases is requested by this proposal.

## Proposed isolated target — not provisioned

Read-only Docker inventory found existing `music-history`, `music-history-playwright` and `music-history-step4a-20261119` resources. No container matching `fanryval-03c` was found. No listener was observed on proposed ports 58420–58429; recheck immediately before startup.

| Item | Exact proposed scope |
|---|---|
| Project | `fanryval-03c-v1-20261130-1714` |
| Ignored work root | `A:/CODING/music-history-codex/tmp/phase03c-v1-20261130-1714` |
| Stack workdir | Work root plus `/stack` |
| Network | `fanryval_03c_v1_20261130_1714_net`, new bridge with loopback host binding |
| API / synthetic pin origin | `https://127.0.0.1:58421` |
| Database | `127.0.0.1:58422`, fresh project database `postgres` |
| Shadow / optional ports | 58420 / 58423–58429, only if required by isolated baseline |
| Data | Synthetic users, sessions, artists, songs and review rows only; no root seed.sql or database clone |
| Credentials | Newly generated test-only secrets, protected local files/memory; no root .env or hosted project credentials |
| TLS | Ephemeral test CA/certificate, process-local trust, no machine trust-store change |

Use installed CLI 2.121.0 and cached images only. PostgreSQL 17.11.0.004, GoTrue v2.197.0, PostgREST v16.4 and Kong 2.8.1 tags were present; record actual image digests after selecting them. No image pull, upgrade or dependency install is authorized. Existing Node pg/Vitest/Playwright and Supabase command shim are present; host psql was not found. Container psql can be used after provisioning. TLS generation capability and complete cached service dependencies remain unverified.

Reject collisions, pre-existing volumes, non-loopback bindings or an unexpected workdir/project identity. Never reuse or modify any existing stack, especially the shared Phase 02B stack. Ports 5173 and 5174 are not needed; no browser/dev server is proposed.

## Concrete authorization scope requested

Authorize only the following sequence for this new target:

1. Prepare ignored isolated config and secret/TLS files; verify source hashes again; copy only the manifest's unchanged migration sources. Disable seeds/external providers and optional services. Capture pre-creation and newly created resource IDs.
2. Create the named bridge with `docker network create --driver bridge --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 fanryval_03c_v1_20261130_1714_net`.
3. Run the installed `node_modules/.bin/supabase.cmd start --workdir <stack-workdir> --network-id fanryval_03c_v1_20261130_1714_net` against that isolated config. This may apply the exact 237 migration sources. Record every applied version in `supabase_migrations.schema_migrations`; do not fabricate entries for failed migrations. Stop at the first replay error and report it without rewriting source/history or switching targets.
4. Within this disposable target only, provision the two existing private identity/policy helpers with synthetic literals after verifying the corresponding auth/gateway behavior. Keep all application/manual RPCs, grants, schema and lock policy unchanged. Exercise the existing adapter and runner through an ephemeral test-only harness/module copy restricted to the exact synthetic target, without altering normal source gates or adding a reusable activation switch. Do not label fixture results as real runtime evidence.
5. Extend/reuse `supabase/tests/admin_mutations_test.sql` and existing Node owners only as needed for the five essential gates: successful multi-file artist import with sequential semantics; controlled database-side artist rollback; role/session/target/stale-state denials plus grants/configuration; manual CSV and individual review compatibility with bounded contention; consolidated review/local ledger/duplicate/later-week/no-op/lost-response flow. Unknown responses must stop without replay or reservation release. No recovery proof protocol is proposed.
6. Run final offline Node/Vitest regressions, build, lint, QA validation/tooling and source security baseline checks below. No browser tests. Preserve/report existing drift without accepting new security snapshots or rewriting historical evidence.
7. Stop only newly created project resources after preserving sanitized evidence. Remove only exact recorded new resources after checking their IDs, names, mounts and membership; no global prune, wildcard deletion, existing volume removal or workspace evidence deletion. Keep uncertain-outcome logs and local ledger. If exact-resource cleanup cannot be demonstrated safe, leave the resources stopped and report them.

The task and repository instructions require this confirmation: the task says to follow approval procedures before starting the environment or applying migration sources; `AGENTS.md` says "Never apply migrations without explicit authorization for that task" and "Do not rerun tests without explicit user authorization." No skill-created approval requirement is being added. Previous B.1 authorization is historical and is not treated as permission for this new runtime target.

## Regression scope and current evidence

Static inspection counted **81 Node test declarations** in the four existing owners: preparation 8, contract 28, weekly 29, guarded runtime 16. The B.1 report records another 51 component/unit cases, giving the reported **132-case** regression scope. Current executable discovery and a clean final run remain pending; declaration counts and historical passes are not fresh results.

Proposed offline commands, all **NOT RUN**:

```powershell
node --test --import ./scripts/__tests__/helpers/csv-offline-guard.js scripts/__tests__/prepare-song-csv.test.js scripts/__tests__/song-import-safety.test.js scripts/__tests__/weekly-import-safety.test.js scripts/__tests__/guarded-import-runtime.test.js
node node_modules/vitest/vitest.mjs run src/admin/CsvImporter.test.jsx src/admin/csvImportUtils.test.js
npm run build
npm run lint
npm run validate:qa-docs
npm run test:qa-tooling
npm run security:baseline
```

Generate QA documents only if new test inventory/curated coverage requires it. Record actual final counts, skip reasons, timings and revision/tree identity after authorized execution. Browser owner remains `tests/admin/admin.spec.js`; browser verification and Phase 02B remain deferred. No guest/signed-in journey or Muse registry change is needed at this checkpoint.

Runtime status for all five essential gates: **NOT RUN**. Manual workflow compatibility is **not runtime verified**. SQL compilation, migrations, session/auth checks, actual grants, real adapter transport, transaction integrity, contention and operational ledger demonstrations are all pending. Build/lint/QA/security checks were not rerun. Read-only filesystem hashing, source inspection, Docker inventory, port inventory and CLI help were the only preflight checks.

Affected controls: SEC-DB-001/002/003/008, SEC-RPC-001/002/003, SEC-AUTH-001/002, SEC-APP-001/003/006. Historical RLS-002/005/007, AUTH-002, ADMIN-001/002/003 and NEW-3B-001 remain unclosed by this preflight. B.1's accumulated source drift and 31 unverified security controls are historical evidence, not current check results.

## Handoff and limitations

Minimum next action: explicitly authorize the scoped isolated provisioning, exact 237-file migration application, synthetic tests/test-only provisioning and offline regression commands above. Then complete Stage C or report the actual first runtime blocker. Phase 04 development is not begun or recommended as verified at this checkpoint.

If essential V1 gates pass, recommend Phase 04 standalone-agent development using the existing contract, with production mutation disabled until separate release/activation approval. Manual investigation of uncertain outcomes, absence of replacement-plan recovery/rollback-proof protocol, unknown historical migration provenance, security drift and activation decisions remain explicit limitations. Isolated verification alone will not establish production readiness.

No migrations were created or applied. No commits were created. No known dependency needed for static preflight was missing; complete runtime/TLS prerequisites still require isolated verification. Existing local changes and accepted baselines were preserved.

Documentation consulted: [Supabase changelog](https://supabase.com/changelog.md), [database function security/privileges](https://supabase.com/docs/guides/database/functions), and [PostgreSQL 17 locking](https://www.postgresql.org/docs/17/explicit-locking.html). Documentation guidance does not establish installed-runtime behavior.
