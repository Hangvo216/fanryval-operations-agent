# Phase 04A — Standalone foundation and configuration

Date: 2026-11-30, America/New_York.

**Phase 04A implemented and locally verified.** After the initial checkpoint below, the operator authorized installation and offline verification with “go”. All eight tests, type checking, production build and local HTTP checks pass. Browser rendering, completed orchestration, an end-to-end fixture workflow and actual imports are not claimed. See the final verification addendum for current results; the pending sections preserve the initial checkpoint.

## Scope and reading

Worked in `A:/CODING/fanryval-operations-agent`. Read all eleven Markdown documents under `docs/requirements/` and `docs/references/`: the Phase 04 specification and ten supplied historical reports. Also read the current sync README, Phase 01 completion-manifest report, source argument/manifest entry points, importer preparation/review/runtime documentation and the actual CLI/guard source interfaces. The Phase 04 specification and latest API smoke supersede historical development hold statements for this authorized foundation work.

The agent directory existed and initially contained only `docs/`. It has no `.git` directory; no Git repository, branch or remote was created. Existing documentation was preserved.

Read-only owning checkout findings:

| Checkout | Branch / HEAD | Existing state |
| --- | --- | --- |
| `A:/CODING/music-history-youtube-channel-import` | `master`, `3d6f4fbaa5013984c41c9c1b94698bab0219e1c2` | Modified supervisor/downloader plus untracked provenance module and existing CSVs/support files |
| `A:/CODING/music-history-codex` | `codex/ai-agent`, `be5fc689d97f7539c641e3f936fc318f319ca13a` | Existing B.1/shared-local source, test and QA edits preserved |

Neither checkout was edited or used as an execution working directory. Their uncommitted interfaces, rather than HEAD alone, informed this work. `A:/CODING/music-history` was not substituted for the documented current development checkout.

## Deliverables

- `package.json`, `tsconfig.json`, `vite.config.ts`, `.gitignore`: minimal Node 24.14+ / TypeScript / React / Vite foundation. Node executes backend TypeScript directly; no transpiler process, backend framework or subprocess framework required.
- `agent.config.example.json`: explicit checkout/runtime/entry-point paths, separate local state/log paths, loopback port and disabled optional scheduling. `agent.config.json` was initialized locally and is ignored by the proposed Git rules.
- `backend/config.ts`: strict schema/entry-point/prefix-argument validation; absolute runtime paths; physical path resolution and storage containment; narrow error codes.
- `backend/preflight.ts`: source/executable existence checks and fingerprints; static disabled-gate observation; literal argument-array descriptors; honest foundation status. No source module import or command execution.
- `backend/cli.ts`: `config:init`, `config:check`, `preflight`, `status`, `serve`; optional explicit `--config`. Initialization is exclusive and does not overwrite a file.
- `backend/server.ts`: one loopback listener, development Vite middleware or built frontend serving, read-only `GET /api/status`, exact Host/Origin and cross-site rejection, no CORS allowance or privileged endpoint. Configuration/environment/raw errors are not serialized to the dashboard.
- `frontend/`: responsive React status screen, static preflight results, refresh, disabled execution/scheduling and explicitly unobserved run/history state. No fabricated counts or run data.
- `tests/foundation.test.ts`: eight focused native Node cases written, **not executed**. Synthetic inert source files, schema/secret-field/argument rejection, traversal/overlap/junction restrictions, source absence/gate change, request-origin policy and safe errors.
- `README.md`: Windows installation/startup/configuration commands, owning interfaces, limitations and verification instructions.

State/log paths reserve `A:/CODING/fanryval-operations-agent/runtime/state` and `runtime/logs`. They have not been created. No agent run JSON, command logs, importer ledger, approvals or history were fabricated. No credentials or environment-file values were read/copied; configuration has no credential fields or arbitrary environment/command maps. Frontend environment-file loading is disabled.

## Existing integration contracts

The supervisor supports `weekly_sync.py`, `--status`, `--batch 1..10` and `--workers` (V1 requires 1). It owns backup/retry/resume/checkpoint/provenance behavior. It emits `sync_logs/<execution_id>/completion_manifest.json`; exit 0 alone is insufficient. The existing importer `verifyWeeklyInputs` remains the future owner for complete provenance/byte verification. No verification algorithm was copied here.

`prepare-song-csv.js` is offline preparation, not database preview. `weekly-import-review.js` supports local `init`, `plan`, `inspect`, `approve`, `revoke`, `reconcile`, `resolve`, `cancel`; its planning command accepts offline target/snapshot files and reports provisional evidence. It requires canonical checkout `import_history/`. Approval remains one trusted interactive terminal review, with the existing expiry/revocation/no-op contract.

Authoritative preview/binding and artist execution are existing module interfaces in `scripts/lib/guarded-import-runtime.js`; there is no normal execution CLI. `LIVE_RUNTIME_ENABLED = false` is present in the inspected source, and source SHA-256 matches the API smoke's normal module hash. This is a static observation, not a fresh database or enrollment probe. The agent independently exposes execution as disabled and has no sender, override, approval bypass or test enablement copy.

**04B integration gap:** a supported source-side bridge for authoritative planning/runtime would need to reuse the existing modules, protected pin and in-memory authenticated credential mechanism while preserving canonical history and terminal approval. Changes to that owning checkout need separate authorization. Do not substitute offline JSON as executable evidence or adapt the smoke helper into a production entry point. Other 04B work can proceed independently with this path explicitly blocked.

## Commands actually run

| Command / action | Result |
| --- | --- |
| Filesystem inventory and supplied Markdown/source reads | Completed; existing agent directory confirmed |
| Read-only Git branch/HEAD/status inspection of owning checkouts | Confirmed branches/revisions and existing dirty state above |
| `node --version`, `npm --version` | `v24.14.1`, `11.11.0` |
| `tsc --version` | Command unavailable globally; no install attempted |
| `node backend/cli.ts config:init` | Exit 0; local configuration created with current Node executable |
| `node backend/cli.ts preflight` | Exit 0; **13/13 static checks passed** |
| `node backend/cli.ts status` | Exit 0; foundation-only, null/unobserved run/history, execution disabled, scheduling disabled |

Preflight SHA-256 observations:

```text
sync-supervisor 865e8a6d427b26f4b6a6fb32180849139e2ae2dbd5c1ea3cb6401452b9998b1c
sync-provenance 3877d788aab580a0561fcb21ce9f0e837ae14c4b0c9e6acd4ced6b8efd8528a2
csv-preparation 677dd50a7039d568f521718ea8dacd587c7b5327d38b085ea024cb948264ee39
weekly-review 8ed29e8f63204a810cf60b8041bf73bb77ba4f04c0047abfee06804897eb1093
guarded-runtime c3573264286d989f17941a177eb1b7bac83ff45d75d80e3ac7c65010b5c0144f
```

These checks neither certify executable contents/versions for the configured child runtimes nor validate Python packages, credentials, service connectivity, database identity or runtime contract behavior. No configured external command was invoked, including supervisor `--status`.

## Verification pending and next action

The user's supplied AGENTS.md instructions require asking for test confirmation. A bundled request for repository-local dependency installation and focused offline checks is pending. No answer has been inferred from elapsed time. Required local packages are React/React DOM, Vite, TypeScript and their Node/React types. No install or dependency reuse by modifying either existing checkout was attempted; no lockfile has yet been generated.

Pending commands, after operator confirmation:

```powershell
Set-Location A:\CODING\fanryval-operations-agent
npm install --ignore-scripts
npm test
npm run typecheck
npm run build
```

Frontend rendering, actual HTTP server operation, automated test outcomes and build/type correctness remain **unverified**. The implementation was manually reviewed, including no-subprocess boundaries and static configuration behavior, but this is not a substitute for those checks. No browser or owning repository tests were run. No claim of an end-to-end synthetic workflow is made; that acceptance belongs to 04B–04E and remains deferred.

04A implementation is the stopping point for this incremental pass. Next: authorize the local installation/offline checks, resolve any failures, then proceed to 04B with the unsupported authoritative planning/execution path explicitly blocked unless a bridge is separately approved.

No real sync/import, hosted/production access, database connection/configuration/migration, schedule registration, Git initialization/staging/commit/push/branch change or GitHub modification occurred. Historical production TLS/Auth/gateway, migration provenance, source security drift and deferred browser parity remain release considerations; they were not reverified or declared passed.

## Authorized verification closeout — 22:08 ET

The operator's “go” authorized the proposed agent-local dependency installation, offline tests, type check and build. Work remained inside `A:/CODING/fanryval-operations-agent`; no existing checkout command was launched or source edited.

`npm install --ignore-scripts` succeeded and created `package-lock.json`. Initial tests passed 8/8. The initial build exposed two TypeScript errors at the executable-name validation: narrowing performed through a loop was not retained for the nested properties. Added explicit string validation for each executable before using `path.basename`; runtime acceptance rules remain the same.

The initial npm audit reported one high-severity vulnerable direct package, Vite 8.0.12, including Windows editor-launch and middleware/path advisories. Updated only this project's Vite pin to 8.4.0 with `npm install --save-dev --save-exact vite@8.4.0 --ignore-scripts`. No force fix or owning-checkout upgrade was used. Final audit reports zero known vulnerabilities; this is npm advisory evidence, not a complete security audit.

| Final command / scope | Result |
| --- | --- |
| `npm test` | **8/8 passed**, zero failures/skips/cancellations; 317 ms reported test duration |
| `npm run typecheck` | Passed, exit 0 |
| `npm run build` | Passed, includes `tsc --noEmit`; Vite 8.4.0 built 15 modules and generated `dist/` |
| `npm audit --json` | Exit 0; zero known vulnerabilities |
| `npm ls --depth=0` | All seven direct runtime/development packages installed without missing/invalid entries |
| Temporary production and development HTTP smoke on `127.0.0.1:4781` | Both passed: home HTML, actual status API, configuration-ready result, null/unobserved run and execution-disabled state |
| Actual HTTP request boundaries in both modes | Foreign Origin rejected with 403; POST rejected with 405; nonexistent execute API returned 404; configuration content not exposed |
| Development `/main.tsx` request through Vite | TSX transformation passed, HTTP 200 |

The temporary HTTP checks directly imported this agent's server and used Node assertions/fetch against loopback. They did not load either owning repository's modules or invoke sync/import/database functionality. Each listener was closed in `finally`; no server was left running. Browser layout and client-side interaction were not visually inspected, so HTTP/transform checks are not promoted to browser verification.

Installed versions: Node 24.14.1, npm 11.11.0, TypeScript 5.9.3, Vite 8.4.0, React/React DOM 19.2.6, `@types/node` 24.19.4, `@types/react` 19.2.14 and `@types/react-dom` 19.2.3. Dependencies are locked in `package-lock.json`; future reproduction can use `npm ci --ignore-scripts`.

Changes following the initial checkpoint: `backend/config.ts` narrowing fix, `package.json` Vite pin, new lockfile and this report update. Installed `node_modules/` and generated `dist/` remain ignored. Phase 04A is complete for this pass. Phase 04B–04E, the authoritative source-side bridge, scheduling, approval orchestration, full synthetic workflow and all real-service activation remain deferred as previously described. No commit, push, GitHub modification, migration or source-checkout edit occurred.
