# Phase 02 — Reusable CSV Importer report

Verdict: **PARTIAL**. Shared preparation and the local interface are implemented. Focused component/unit and CLI parity checks pass. Required browser verification is blocked by the isolated database migration-ledger mismatch. This is not production readiness.

## Scope and workspace

- Executed 2026-11-29, America/New_York, starting revision `f6a3a3e`, branch `codex/ai-agent`.
- Worked only in `A:/CODING/music-history-codex`. The task document's `music-history` target conflicts with the user's explicit Codex isolation instruction; the Codex checkout took precedence. Antigravity and the sync repository were not modified.
- Preserved the three initially untracked Markdown files: `20261128_1844_fanryval_sync_agent_investigation.md`, `20261128_1855_fanryval_sync_agent_investigation_report.md`, and the Phase 02 task document.
- No commit, push, deployment, GitHub change, production import, sync, database/schema/RPC/RLS/grant/review-queue change, or migration execution. The task-specific explicit exclusion of commits took precedence over the general auto-commit instruction. No migrations created.
- Existing Node dependencies, `.env.playwright.local`, and the dedicated Playwright workdir were present. No application/CLI dependency was missing. Historical QA evidence files required by documentation tooling are missing (see below). The existing database is incompatible with this checkout's migration inventory; it was not repaired or migrated. Six unrelated untracked image assets appeared during work and were preserved.

## Changed files and interfaces

- `src/admin/csvImportPreparation.js`: browser-compatible preparation core, shared by UI and CLI.
- `src/admin/CsvImporter.jsx`: replaces the inline preparation block with `prepareSongCsv`; retains source classification before FileReader, single-file preflight, artist retrieval/creation callback, file selection, UI state/progress, sequential RPCs, summary counts, and file-level failure behavior.
- `scripts/prepare-song-csv.js`: explicit local JSON context and CSV paths only; ordered versioned JSON, SHA-256 byte identities, candidate payloads, counts, unresolved mappings and errors; exit 1 on partial/failed preparation. No credentials, network, database operations, scanning, creation or execute flag.
- `scripts/prepare-song-csv.md`: invocation, complete contract, semantics and limitations.
- `scripts/fixtures/csv-import/{context.json,Channel_music_videos_master.csv,Channel_skipped_new.csv,expected.js}`: synthetic inputs and literal expected legacy payloads.
- `src/admin/CsvImporter.test.jsx`, `src/admin/csvImportUtils.test.js`: existing owning suites extended for legacy characterization, extraction parity, encoding, ordering and mapping/filtering regressions.
- `scripts/__tests__/prepare-song-csv.test.js`, `scripts/__tests__/helpers/csv-offline-guard.js`: local CLI regressions and network-attempt guard.
- `tests/admin/admin.spec.js`: new canonical `Admin-62` covers complete ordered song CSV payloads, continuation after RPC error, and the file summary; execution blocked as described below.
- `docs/qa/data/qa-metadata.json`, `docs/qa/TESTING_HANDBOOK.md`: curated Phase 02 coverage and limitations. Derived QA generation outcome recorded below.

Shared signature:

```js
await prepareSongCsv({
  text, filename, artists = [], channelMap = {}, selectedArtistId = '',
  fileCount = 1, shouldAutoCreate = false, createArtist, resolveArtist,
});
// { sourceType, fileArtist, rows, counts, unresolvedArtists, errors, emptyReason }
```

The UI supplies its existing resolver, including explicitly enabled creation and artist-list updates. The default shared resolver reuses `resolveArtistForImport`; the CLI supplies only local context and never enables creation. Retrieval remains the caller's responsibility. `readFileText` remains outside the core and is called only by the UI.

Invocation:

```powershell
node scripts/prepare-song-csv.js --context scripts/fixtures/csv-import/context.json scripts/fixtures/csv-import/Channel_music_videos_master.csv scripts/fixtures/csv-import/Channel_skipped_new.csv
```

Synthetic JSON output excerpt (full output includes byte identities and all row fields):

```json
{
  "schemaVersion": 1,
  "kind": "song-csv-payload-preparation",
  "status": "prepared",
  "files": [
    { "sourceType": "master", "status": "prepared", "counts": { "input": 2, "accepted": 2, "filtered": 0, "rejected": 0 } },
    { "sourceType": "skipped_new", "status": "prepared", "counts": { "input": 3, "accepted": 2, "filtered": 1, "rejected": 0 } }
  ]
}
```

The first full candidate row is:

```json
{ "artist_id": "artist-channel", "title": "Bài hát, Việt", "release_date": "2024-01-02", "youtube_id": "VIDEO123456", "channel_name": "Channel", "view_count": 12345, "first_seen_date": "2024-01-03", "last_checked_date": "2024-01-04", "source_type": "master" }
```

## Baseline and final verification

User explicitly authorized targeted tests, local Playwright coverage and build/lint checks. No production test target was used.

| Check / exact command | Baseline | Final / result |
|---|---|---|
| `node node_modules/vitest/vitest.mjs run src/admin/CsvImporter.test.jsx src/admin/csvImportUtils.test.js` | 28 passed, 0 failed, 2 files (16:24 ET) | 51 passed, 0 failed, 2 files (16:29 ET) |
| `node node_modules/vitest/vitest.mjs run src/admin/CsvImporter.test.jsx -t 'preserves complete legacy payloads'` | 1 passed, 21 deselected before extraction (16:25 ET) | Included and passing in final suite |
| `node --test scripts/__tests__/prepare-song-csv.test.js` | New interface, no baseline | 7 passed, 0 failed (16:28 ET). Initial harness run failed four checks due to Windows preload URL and an overbroad static regex; corrected the harness and reran successfully. |
| `node scripts/playwright-db.js check` | Failed: `Playwright database migration ledger differs from source (233/229); do not run fixtures` | Browser fixture execution not attempted; same blocker remains. No ledger repairs/migrations performed. |
| `npm run build` | Not separately executed before extraction | Passed (33.12 seconds); emitted a build plugin timing advisory. |
| `npm run lint` | Not separately executed before extraction | Passed, 0 errors; 1 existing unused-eslint-disable warning in generated `coverage/sorter.js`. |
| `npm run security:baseline` | Accepted snapshot predates current HEAD; no new capture | Exit 1: source drift, including unrelated already-committed sources/migrations and the expected importer changes. 31 controls remain UNVERIFIED by this source-only tool. No accepted baseline changed. |
| `git diff --check` | Initially no tracked edits | Passed. Git warns that LF will become CRLF in the existing worktree; no whitespace errors. |
| `npm run generate:qa-docs` and `npm run validate:qa-docs` | Known handbook limitations predate this task | Both exit 1 on missing historical evidence sources and stale accepted source-manifest hashes. No derived files written; no historical evidence/manifest hashes rewritten to conceal failures. |
| `node node_modules/@playwright/test/cli.js test tests/admin/admin.spec.js --project=chromium --list --grep 'Admin-(02\|59\|62)'` with `PLAYWRIGHT_BASE_URL=http://localhost:5174` | Existing IDs retained | Static discovery passed: 3 selected definitions, 1 master spec. This executes no test bodies, server or fixtures. |

No database test/query, authorization attack simulation, broad regression, or hosted CI execution was performed. No Playwright runtime parity is claimed. Tests target the working tree based on `f6a3a3e`; these are uncommitted local results.

## Backward compatibility and parity evidence

- Before extraction, the added UI characterization test asserted complete literal payload arrays for representative Master and Skipped files, including quoted Vietnamese commas, dates, row artist IDs, duplicate video IDs and file/RPC order. The same test passes after extraction. CLI and shared tests compare against those same literals, not just counts.
- Existing UI tests still pass for summary counts, RPC errors, selected artist, filename/channel matching, channel mapping, Skipped status/backfill, array-shaped optional creation responses and Quick Add behavior.
- Additional tests cover recognized aliases, positional fallback, raw IDs and URL extraction, compact dates and invalid dates, negative/unsafe view counts, empty/header-only files, malformed rows, filename variants, ambiguous filenames, explicit IDs, row names, channel-vs-name conflicts, selected artist vs batch precedence, unresolved mappings, creation callback order and existing multiline/doubled-quote limitations.
- Actual FileReader UTF-8/UTF-16LE BOM component payloads match literal expected rows; local decoding also covers UTF-16BE and invalid-byte replacement.
- Guarded child-process CLI tests reject any fetch/HTTP/TCP/TLS/datagram attempt and assert clean stderr. The dependency check restricts the entry-point graph to preparation utilities and built-in file/path/identity modules. Input bytes remain unchanged. The CLI passes no creator or database client and ignores credential environments entirely.
- A valid candidate is preparation acceptance only, not database acceptance. The local tool marks unresolved row names partial even when legacy fallback produces a candidate; the UI ignores diagnostics and retains the existing fallback/omission behavior. Explicit IDs remain unvalidated against database state.
- The UI's single-file filename preflight is retained separately. The local interface supports explicit row mappings without reproducing that interactive alert flow. Empty-file diagnostics and RPC submission boundaries remain unchanged.

## Security and known limitations

Affected controls reviewed: `SEC-RPC-003` (server validation of privileged callers), `SEC-AUTH-002` (admin/mod authorization), and `SEC-APP-006` (catalog audit attribution); historical findings `RLS-002`, `RLS-005`, `AUTH-002`, `ADMIN-001..003`, and `NEW-3B-001` remain at their existing classifications. `AdminPortal` role guards are unchanged. The import RPC remains the existing mutation boundary with one call/transaction per file; no authorization moved into preparation. Source review found the existing admin authorization check in the RPC and later search-path hardening; neither was changed. Source-only security drift is not proof of a behavioral regression or hosted safety.

The parser deliberately retains physical-line splitting, incomplete CSV quote escaping, permissive raw IDs and JavaScript date handling. No strict parser or new validation was inserted into the manual path. Creation remains caller-owned, may happen before final row validation, and is not rolled back by preparation.

Existing creation response limitation: the CSV auto-create callback expects `data[0]`, whereas migration `20261125124717` defines `admin_create_artists` with an object containing `created` and `skipped_slugs`. This pre-existing mismatch was left unchanged; passing array-response mocks do not prove auto-creation against the current database. Quick Add already handles both shapes. Fixing that mismatch would change existing behavior and is outside this extraction.

## Playwright Impact Assessment and QA documentation

Owner: `tests/admin/admin.spec.js`; new `Admin-62`, existing relevant `Admin-59` and access guard `Admin-02`. Planned narrow runtime scope: these admin cases on isolated local Chromium, base URL `http://localhost:5174`. The prerequisite check blocked all runtime execution; no server was started and port 5173 was not used. The existing local env helper can override the base URL from its ignored file, so a future authorized run must explicitly ensure the effective target is 5174.

No guest/signed-in user behavior or master spec changed. Admin cases are excluded from production journeys and Muse registry by repository policy, so no journey config, Muse IDs, production journey generation or Drive upload is needed. QA inventory generation/validation were attempted and blocked by existing missing historical sources (including `Implementation_plan/AUDIT_TESTING/testing_audit_coverage.md`, earlier audit reports and three Quick Match reports) plus stale accepted hashes for `tests/README_playwright.md`, `tests/production-journeys.config.js`, `tests/muse-id-registry.js`, and `package.json`. The generator wrote no derived files, so generated registry/coverage documents do not yet include Admin-62. Curated metadata and this report record its ownership and unexecuted state. Historical audit snapshots, source-manifest hashes and accepted evidence are unchanged.

## Phase 03 integration contract and stop condition

Future callers can consume schema version 1 file identity, ordered candidates and preparation issues. They must reject or explicitly resolve partial/failed inputs and supply separate database-aware validation, authorization, preview and execution controls. This interface makes no claim about inserts, updates, skips or actual database effects. No manifest consumption, agent repository/orchestration, database preview, execution flag or Phase 03 implementation was added. Work stops at Phase 02 with browser verification unresolved.
