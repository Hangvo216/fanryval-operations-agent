# Phase 03C Stage C — isolation preflight and authorization checkpoint

Date: 2026-11-30, America/New_York. **PREFLIGHT COMPLETE; RUNTIME BLOCKED PENDING
EXPLICIT TARGET AUTHORIZATION.** This is a checkpoint report, not runtime evidence.

## 1. Authorized work and current state

The user requested `20261130_1511_fanryval_operations_agent_phase_03c_stage_c.md`.
Section 1 explicitly authorizes planning/local source inspection and requires:
“Before any database connection, isolated stack provisioning, migration
application or runtime tests, present the exact isolated target, commands/scope,
migration set and cleanup plan and obtain explicit confirmation”. Therefore no
database connection, stack provisioning, migration application or test was made.
Previous offline test permission does not waive this target-specific checkpoint.

Workspace: `A:/CODING/music-history-codex`; branch `codex/ai-agent`; HEAD
`f6a3a3e8b0dde3b76dcd23cd6fc80ad2e35ead84`. All 48 initially dirty/untracked files
were fingerprinted before adding this report and the proposed migration manifest.
No source, migration, test, accepted QA/security baseline, dependency or unrelated
asset was changed. No staging, commit, push, deployment or activation.

Reviewed the Stage A/B reports, Phase 03C requirements, Phase 02B closure,
guard/weekly/server documentation and current SQL contracts/test owner. QA entry
point remains `docs/qa/TESTING_HANDBOOK.md`; SQL owner is
`supabase/tests/admin_mutations_test.sql`; browser owner is
`tests/admin/admin.spec.js`, deferred. Affected controls remain SEC-DB-001/002/003/008,
SEC-RPC-001/002/003, SEC-AUTH-001/002 and SEC-APP-001/003/006; relevant historical
RLS-002/005/007, AUTH-002, ADMIN-001..003 and NEW-3B-001 are not closed by preflight.

Read-only Docker container/network/volume/image inventory and CLI `--help`/
`--version` were used; neither executes database queries. Existing CLI is
2.121.0. No upgrade/install was performed. Docker and the existing Node `pg`
dependency are available; host `psql`/`openssl` were not found on PATH. A future
harness can use existing Node pg and container-provided psql/pgTAP without a
package install. Existing cached core images include PostgreSQL 17.11.0.004,
GoTrue v2.197.0, PostgREST v16.4 and Kong 2.8.1; actual fresh-stack versions and
image digests must be recorded before attributing results to them.

## 2. Provenance and proposed migration set

Conflicting source is unchanged:
`supabase/migrations/20261130153649_song_import_safety_readback_contract.sql`,
SHA-256 `A85F8C5F3972727175CDE130884C39436712E5D3FB88D24E4FE10CDF7F7CD616`.
It remains untracked; local `git log --all -- <path>` returned no history. The
exact file is absent from the Codex ignored Playwright migration copies and the
Antigravity source migration path checked read-only. These facts establish only
those local copies, not application/distribution status globally. Do not alter
the old migration or execute its three-table definitions.

Named provenance targets requiring separately authorized checks/owner evidence:

- Hosted project `lbpbeyrckxnwdehcyutf`, named by local linked-project metadata.
  No hosted access, catalog/ledger query or deployment history lookup was made.
- Existing `music-history` development stack (54321/54322), shared
  `music-history-playwright` (57421/57422), and historical
  `music-history-step4a-20261119` (56421/56422), observed only in Docker inventory.
- Historical `codex_qm_20261119085309_*` resources and any additional released
  artifacts, CI copies, other developer checkouts or backups identified by the
  owner. None can be ruled out from local source status.

No existing database should be queried under the proposed authorization below.
If private/unapplied status is later established, present the minimal source
revision separately. If applied/distributed, preserve history and propose a
forward-only resolution for review; no automatic DROP or ledger repair.

There are 231 current source migrations. Proposed synthetic set: **all 230
others, unchanged bytes in filename order**, excluding only version
`20261130153649`. Exact filenames/versions/SHA-256 values are in
`20261130_1600_fanryval_phase03c_stage_c_migration_manifest.json` (status
PROPOSED_NOT_APPLIED), manifest SHA-256
`414DAC69B0DCBCE30AA7B0F6E1B2183C10F032ED5A022BA87DF48C6EDA6AEAB8`.
Nothing from this manifest has been applied.

Dependency rationale: the initial `20260817230016_remote_schema.sql` establishes
application schemas/tables on the Supabase platform baseline. All subsequent
existing catalog/auth/trigger/permission migrations are retained, including
legacy importer `20260908175400`, management-tab authorization `20261009141954`,
review assignment `20261012013000` and review authorization `20261012131500`.
The new `20261130193238_guarded_song_import_artist_v1.sql` references the existing
artists/songs/review queue, Auth sessions, admin/tab helpers and legacy importer;
it does not reference the excluded tables or its old readback RPC. The excluded
table dependencies are confined to the excluded SQL file. Including every other
source file avoids inventing a shortened application-schema substitute.

This is a proposed dependency-complete source set, **not a proven replayable
baseline or full release-chain equivalent**. Existing platform versions or
historical migrations may still fail on a pristine database. Stop at the first
failure, preserve its SQL/log/version and propose the smallest fix for approval;
do not rewrite migration source, fake ledger entries, skip further failures or
fall back to an existing database. Existing migrations may establish their
baseline application tables and static definitions; the new guard adds no
application tables. A retained migration inserts a synthetic system Auth user
(`auto-review@system.local`), not a production account. Do not run seed.sql,
copy a database/volume, fetch catalog data or import real artist/YouTube rows.

## 3. Exact proposed isolated target

| Item | Proposed value |
|---|---|
| Purpose | Fresh synthetic verification/test database only; no existing development/test database is migrated |
| Project ID | `fanryval-03c-20261130-1511` |
| Ignored workdir | `A:/CODING/music-history-codex/tmp/phase03c-20261130-1511/stack` |
| Evidence/secrets/history root | `A:/CODING/music-history-codex/tmp/phase03c-20261130-1511/` (separate subdirectories) |
| Network | `fanryval_03c_20261130_1511_net`, newly created bridge, no existing members |
| Database container | `supabase_db_fanryval-03c-20261130-1511` |
| Core services | Only this project's db/auth/rest/kong, plus service dependencies actually required by CLI baseline |
| Persistent volume allowlist | Newly created volumes suffixed `_fanryval-03c-20261130-1511`, captured by exact name/ID before use; no existing volume mount |
| API / pin origin | `https://127.0.0.1:58421` |
| PostgreSQL | `127.0.0.1:58422`, database `postgres`, fresh test credentials only |
| Reserved shadow | `127.0.0.1:58420` (no diff/reset requested) |
| Reserved optional ports | 58423–58429; unused services disabled/excluded |
| TLS trust | Ephemeral test CA and localhost/127.0.0.1 SAN server certificate; explicit process-only trust, never machine-root installation |

No listener was observed in 58420–58429 at preflight. Names/ports must be checked
again immediately before provisioning; collision means stop, not reuse or port
fallback. Never touch 5173, 54321/54322, 55421/55422, 56421/56422 or 57421/57422.
No browser/dev server is proposed. Config/secrets are built from sanitized local
configuration and new test-only random values, not root .env or linked-project
secrets. No remote reference, OAuth provider, SMTP delivery or existing history.

Set network option `com.docker.network.bridge.host_binding_ipv4=127.0.0.1` and
require every actual published HostIp to be loopback, no wildcard/IPv6 binding.
Inspect this project's bindings/mounts/networks/labels before any harness
connection. If this CLI/runtime does not honor the loopback requirement, stop
and remove only newly created target resources; do not accept wildcard exposure
or modify the Docker daemon/shared networks. This platform capability is not
claimed verified by reading documentation.

Configure `[api.tls]` enabled with new test certificate/key paths, db major 17,
seed disabled, external auth providers disabled, and optional Studio/analytics/
realtime/storage/edge/pooler services disabled where baseline permits. Target
issuer must be `https://127.0.0.1:58421/auth/v1`; actual signed JWT issuer and
TLS-host verification must match before client pin enrolment. If local TLS is
unsupported, stop the HTTPS path and report SQL-only evidence separately; do
not disable certificate verification or substitute HTTP for a passed TLS gate.

Connection assertions: validate resolved absolute workdir/project ID, manifest
hashes and forbidden-migration absence; verify new resource names, unique volume
IDs and loopback mapping; construct fixed loopback pg/API clients with fresh
credentials, never fallback environment URLs. Only then connect and verify
current_database, server address/port/version, migration ledger and new
deployment UUID/epoch. No database assertion retroactively authorizes connecting
to a different endpoint. Credentials remain in protected files/memory; sanitize
CLI status/start output and never print keys or database connection passwords.

## 4. Proposed commands and execution scope — NOT RUN

After confirmation, prepare the isolated config, TLS material and exact manifest
copies statically, with strict path containment and no dependency installation.
Use the existing CLI binary; do not invoke package downloads. Container image
pulls/upgrades are outside this proposal: if required images are not cached,
stop and ask separately. Do not copy another stack's .temp/configured credentials.

```powershell
$scopeRoot = 'A:/CODING/music-history-codex/tmp/phase03c-20261130-1511'
$stackRoot = "$scopeRoot/stack"
$projectId = 'fanryval-03c-20261130-1511'
$networkName = 'fanryval_03c_20261130_1511_net'
$cliPath = 'A:/CODING/music-history-codex/node_modules/.bin/supabase.cmd'
docker network create --driver bridge --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 --label fanryval.phase03c=20261130-1511 $networkName
& $cliPath start --workdir $stackRoot --network-id $networkName --exclude realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
& $cliPath migration up --local --workdir $stackRoot
& $cliPath test db A:/CODING/music-history-codex/supabase/tests/admin_mutations_test.sql --workdir $stackRoot
```

Fresh start itself can apply the copied migration set; this is explicitly part
of the requested authorization, not a harmless preflight command. Follow-up
`migration up` must use only this workdir and maintain its real migration ledger;
inspect it rather than synthesizing successful entries. Test source paths will
be resolved to this checkout's owning test file/copied equivalent explicitly,
not silently taken from an empty isolated workdir. No `--linked`, `db push`,
`db reset`, `migration repair`, shared Playwright preparation or `stop --all`.

After baseline compile/default-deny checks, use isolated-only SQL configuration
to replace private NULL helpers with synthetic owner literals and verified
policy values. Do not change checked-in NULL defaults. First establish gateway
commit/deadline behavior independently; do not set a verified capability true
merely to bypass a failed check. Record test-only configuration changes as test
setup, not production migration history. No added persistent application table.

Extend the current SQL owner and add its documented concurrency/recovery support
using separate actual pg sessions and deterministic barriers. Cover the full
Stage C authorization/destination/parity/atomicity/staleness and manual-writer
matrix, measuring lock waits/errors/recovery. Compare legacy per-file calls in
separate transactions against the wrapper's single call; never repeat the
temp-table importer in one transaction. Stop/report design or source defects
before modifying existing functions, approved guards or migration source.

For HTTPS/ledger tests, a narrowly scoped ignored test harness may load an
in-memory copy of the current adapter/runner with only its constant test gate
enabled, bound to this exact target/manifest and synthetic history. No checked-in
activation gate, CLI override or reusable force flag is added. Record loader
transformation/source hashes. Exercise real transport faults and independent
SQL observations; scripted review receipts are explicitly test evidence, never
fabricated human approval. Preserve unknown/replay prohibitions in all cases.

Approval also covers one final run of the existing 124-case Node/Vitest focused
set, new real SQL/runtime cases, build/lint, QA generation/validation and static
security baseline checks. Exact commands/counts/timings will be appended after
execution. Existing QA historical-resource/hash failures and 31 unverified
security controls remain separate; no accepted snapshot rewrite is proposed.
No browser, dependency install, real sync/import, production or shared DB access.

## 5. Cleanup scope requested with runtime authorization

Capture an explicit resource inventory for this new project at creation; retain
sanitized evidence and local recovery files before cleanup. After verification
or a failed preflight, stop only this project:

```powershell
& $cliPath stop --project-id $projectId --workdir $stackRoot --no-backup
docker network rm $networkName
```

Only allow removal of exact newly recorded project containers and volumes,
after checking their IDs, labels, memberships and mount paths against the
creation inventory. Do not use wildcard deletion, global prune, --all, or
remove any resource that predates this scope. Do not recursively delete the
workspace evidence/history. Keep recovery/failed-test artifacts for review;
remove/revoke only ephemeral secret material inside the verified scope root
after evidence capture. The existing stacks and badge assets are untouched.

## 6. Current results, remaining gates and handoff

All runtime sections are **NOT RUN**: SQL compilation, default-deny/role/session
tests, TLS/identity/commit/deadline proof, import equivalence, whole-artist
rollback, concurrency/manual latency, and real recovery/weekly ledger behavior.
No new test pass, migration application or production readiness is claimed.
Stage B's 124 passing cases/build/lint are historical until rerun after runtime
work. No runtime test definitions were modified at this checkpoint.

Missing historical QA files and stale accepted hashes remain known resources
blocking QA generation/validation; none was copied from another checkout.
The four unrelated missing badge PNGs reported in Stage B remain unrelated and
were not restored/removed/modified. No new runtime dependency was installed.
Playwright impact: no user-facing changes, master-spec/journey/Muse-ID changes
or browser execution; browser parity remains explicitly deferred.

Phase 04 handoff remains on hold until: target-specific authorization and actual
isolated results; migration provenance/disposition; TLS/session/gateway and
manual contention decisions; recovery/unknown-outcome proof; applicable QA and
security closure; and separate activation approval. Do not start Phase 04/05.

References consulted: [Supabase CLI configuration](https://supabase.com/docs/guides/local-development/cli/config),
[Supabase changelog](https://supabase.com/changelog) (CLI v3 config change does not
authorize upgrading installed v2), and [Docker bridge binding configuration](https://docs.docker.com/engine/network/drivers/bridge/#default-host-binding-address).
Current documentation is guidance; installed CLI help/config and observed fresh
runtime must establish actual support before promoting any capability.

**Requested confirmation:** provision/migrate/test only the synthetic target in
sections 2–5, including its exact 230-migration set, narrowly scoped test-only
configuration/harness, final offline checks and cleanup of newly created
resources. Existing environments/provenance queries, migration disposition,
production, browser tests, installs and activation remain outside approval.

Closeout: all 48 entry file fingerprints matched; only this report and the
proposed manifest were added. `git diff --check` passed, staged diff remained
empty, and branch/HEAD were unchanged. No tests or migrations ran in preflight.
