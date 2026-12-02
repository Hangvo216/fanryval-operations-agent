# Phase 06 — historical selected-file planning follow-up

**Selected-file planning assessment: PASS.** Implementation and focused verification are complete. Full local end-to-end import remains FAIL / BLOCKED before authenticated runtime binding, human import approval and execution. This follow-up addresses the user's request to plan the selected historical CSVs without rerunning synchronization or fabricating a completion manifest.

## Result and scope

The Operations Agent now exposes `local:plan`, backed by the existing importer owner. It generated a real eleven-file draft on 2026-12-01T21:30:10.269Z (America/New_York date 2026-12-01) from a fresh primary-local read-only database snapshot. The source mode is `explicit-selected-files`; the old execution `2026-11-20_225958_328670` is recorded as `operator-reference-only`. There is no claim of completed weekly provenance and no new sync.

The missing-manifest and unavailable-selected-file-planning blockers are resolved for this path. The existing weekly verifier still requires an authentic manifest for weekly automation. It has not been relaxed or supplied synthetic operational evidence.

- Draft identity: `b868f8b3fbf7cdc0dab1db447f3b3c304b7f0bc5efc372c27ebc3d64089d3749`.
- Selection identity: `b07997481b2a578f602011329ee87c4959376fef90986cc2c7b4f5654e44257d`.
- Inputs: 11 files, 727 rows, 292 candidates, 435 filtered, 0 rejected.
- Expected effects: 182 song updates, 49 new pending-review entries, 0 updates of pending entries, 58 preserved delete decisions and 3 skipped existing songs. Published songs: 0.
- Existing conflicts: 4; no file, artist or row was silently excluded.
- Actual import calls: 0. No approval receipt, import history initialization or staging reservation was created for the real-data draft.

A draft is deliberately distinct from a target-bound import plan. It has `draftIdentity`, `targetBinding:null`, `executable:false` and `approval:null`, and is rejected by `validatePlan`. No deployment UUID was invented. Authenticated target/runtime binding remains unresolved, so there is no executable plan to approve yet.

## Files processed

Master files are in `A:/CODING/music-history-youtube-channel-import/music/master_done/done`. Skipped files are in `A:/CODING/music-history-youtube-channel-import/music/update_logs/skipped_new`. Exact absolute paths, ordered byte hashes, original sizes and prepared rows are in the JSON evidence and selection receipt. All eleven CSV hashes match the earlier Phase 06 inspection.

| File | Artist | Input rows | Candidates | Filtered | Expected song updates | Expected pending additions |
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

These counts are owner-calculated expectations for the complete selection. Artist conflicts and runtime blockers prevent execution. The 58 existing delete decisions are preserved; they are not 58 proposed deletes. New Master candidates enter pending review instead of being published as songs. Previously fixed sync timestamp parsing continues to preserve observation dates.

## Implementation changes

1. `music-history-codex/scripts/lib/weekly-import-plan.js`: added `verifySelectedInputs`, `buildSelectedFilesPlan` and `buildSelectedFilesDraft`. Extracted the existing canonical CSV-path checks, strict preparation and artist grouping so both weekly and selected planning use the same code. Selection captures only explicitly named files, their order, source type and actual byte hashes; it rejects links/hardlinks, wrong directories, duplicate paths, excessive inputs and active sync locks. Revalidation detects source changes. Shared preparation, request validation, effect calculation, limits and overlap rules remain in force.
2. Target-bound selected plans use `kind:selected-song-import-plan`, `manifest:null`, `syncExecutionId:null` and `syncSummary:null`. Their `week` is the existing import history/review bucket, not a fabricated synchronization week. They return the same staging buffers and use the existing canonical history store, duplicate policy, review receipts and runner interfaces. Selected plan creation rejects mismatched artist membership before any artist can execute.
3. Selected source bytes are revalidated by staging inspection, existing review checks and guarded binding. `guarded-import-runtime.js` rechecks selected provenance before and after fresh preview. Its disabled runtime constant and HTTPS/authentication/transaction safeguards remain unchanged. No new execution switch was added.
4. `scripts/weekly-import-review.js`: added `plan-selected` for an explicitly initialized canonical history, target/snapshot evidence and chosen review bucket. `--historical-sync` is optional. Existing inspect/review/revoke interfaces are reused. There is still no execute command or approval-bypass flag.
5. Agent `backend/local-inspection.ts` and `backend/cli.ts`: added `local:plan` with `--selection`, `--historical-sync` and `--output`. The agent now delegates capture/preparation and artist-conflict detection to the owner. It uses a consistent fresh local snapshot and checks CSV/module fingerprints and table fingerprints before publishing JSON plus owner-rendered Markdown. Reports are confined to docs/reports and never overwrite existing artifacts. A blocked draft exits 1; successful draft generation does not certify execution readiness.
6. Added six focused owner regressions for the new source contract; reused the existing weekly/import-safety and agent suites. No dependencies, database schemas, migration files, infrastructure, scheduler or dashboard state model were added. Documentation was updated in both projects.

The real draft is stored in reports rather than registered as an executable plan in a second ledger. Full selected plans use the existing owner history; missing history is not automatically initialized or replaced. A later authenticated plan must be rebuilt from current files and state, never produced by relabeling a draft.

## Database before/after and actual results

The concrete target was rechecked before each read: Docker `supabase_db_music-history`, ID `ebd0ddf6bfc3fc24c72d010e6bd02b5171d1f3afe81ee476f97971e6fe8651b1`, project music-history, database 127.0.0.1:54322/postgres and local API http://127.0.0.1:54321. The other local stacks and hosted projects were not accessed. Reads use REPEATABLE READ READ ONLY with a statement timeout. No credentials/environment file or authenticated mutation session was loaded.

Snapshots: 2026-12-01T21:30:09.098402+00:00 to 2026-12-01T21:30:09.825888+00:00. These are before/after planning observations, not before/after import. Counts and whole-table row fingerprints are identical. Fingerprints detect changes during inspection; they do not reserve the database against future writers.

| Table | Before | After planning | Actual row-count delta | Identical fingerprint |
|---|---:|---:|---:|---|
| public.songs | 10536 | 10536 | 0 | 196c40a2780b0e82d290e14b046d3f3f |
| public.artists | 216 | 216 | 0 | 380d79add46e8bbc0e5dd787eb571afb |
| public.youtube_song_review_queue | 11995 | 11995 | 0 | 216134949d74e7808ded59bdda6eca7a |

| Table | Conditional future expectation | Importer result | Actual database result |
|---|---|---|---|
| artists | Reuse existing 11 UUIDs; 0 inserts/updates | Not executed | 216 unchanged |
| songs | 182 updates; 0 inserts/removals | Not executed | 10,536 unchanged |
| youtube_song_review_queue | 49 inserts; 0 pending updates; delete history preserved | Not executed | 11,995 unchanged |

Expected totals require a future fresh approved plan and resolution of current blockers. No postcommit association/metadata/view-count proof can be claimed because no import occurred. The draft retains full expected before/after records and never claims pending reviews are published songs.

## Remaining blockers

- `private.song_import_deployment_identity_v1()` and `private.song_import_runtime_policy_v1()` are still NULL. They require reviewed local enrollment and policy before guarded authenticated planning/execution. No provisioning DDL or migration was authorized or run.
- The owner runtime remains disabled and requires HTTPS; this local stack uses HTTP. No temporary module copy, fixture transport, synthetic claims, service-role mutation or legacy RPC call was used against real data.
- Source has 237 migrations and this local ledger has 238, with local-only `20261201002400` (`fix_muse_qa_bugs`, no stored SQL statements). No ledger repair or provenance assumption was made.
- Four delete-history queue rows in the Rhymastic file belong to other artists. The draft shows them; a full selected plan rejects them, preserving the existing guarded membership rule.

| YouTube ID | File artist | Existing queue artist | Decision |
|---|---|---|---|
| uQHHzgROvjw | Rhymastic | Binz | delete |
| N4a9Db9_ijc | Rhymastic | Binz | delete |
| HeOcvY4PRTU | Rhymastic | SUBOI | delete |
| VWk3apUGfnA | Rhymastic | SUBOI | delete |

No associations were reassigned, history deleted, source rows removed or partial artist execution attempted. Human import approval remains unrequested until a fresh executable plan exists. The user's test approval covers verification, not import execution or migrations.

## Verification

- New selected-file tests: 6/6 passed, including manifest-free source receipt/staging, separation of unbound drafts, unchanged bytes, exact existing review, duplicate protection, changed-source rejection, invalid selection/overlap/row rejection, artist conflict detection and the disabled runtime gate. Native protected staging/review runs only in temporary synthetic filesystems, with no database transport.
- Owner preparation, contract, selected-file and weekly regression command: PASS **72/72** (6 selected-file, 29 weekly, 28 import-contract and 9 preparation cases; the six new cases are included, not additional). Command: `node --require ./scripts/__tests__/helpers/csv-offline-guard.js --test scripts/__tests__/selected-import-plan.test.js scripts/__tests__/weekly-import-safety.test.js scripts/__tests__/song-import-safety.test.js scripts/__tests__/prepare-song-csv.test.js`. Native Windows ACL checks made this run take 455.7 seconds. All checks completed; none failed or skipped.
- Agent `node --test tests/foundation.test.ts tests/workflow.test.ts tests/dashboard.test.ts`: 34/34 passed.
- Agent typecheck and build: PASS.
- Owner `git diff --check`: PASS.
- Owner `npm run security:baseline`: FAIL, broad pinned-source drift; 31 controls need separate verification. No baseline was accepted or changed. See `20261201_phase06_selected_security_baseline.log`.
- Real local `local:plan`: collected all eleven files, generated the owner draft and confirmed identical source/table fingerprints. Exit 1 correctly reflects remaining execution blockers.

No SQL mutation tests, migrations, real Auth/guarded HTTP execution, full agent suite or browser-rendered dashboard check ran in this follow-up. Existing dashboard regressions pass; no completed run was fabricated for a draft. The dashboard still observes no real import and is not an authoritative source for diagnostic counts.

Playwright impact: no guest/signed-in flow, journey, Muse ID or Playwright inventory changed. Shared importer preparation remains owned by tests/admin/admin.spec.js; admin browser execution is unverified. Relevant controls remain SEC-BASE-001, SEC-RPC-001..003, SEC-AUTH-002 and SEC-APP-006; no security status was promoted. The accepted baseline and historical findings remain unchanged.

## Artifacts and commands

- [Human-readable draft](20261201_1630_phase06_selected_file_plan.json.md).
- [Exact data and full per-record effects](20261201_1630_phase06_selected_file_plan.json).
- [Compact evidence summary](20261201_phase06_selected_plan_summary.json).
- Original inspection: [20261201_1616_fanryval_operations_agent_phase06_verification_report.md](20261201_1616_fanryval_operations_agent_phase06_verification_report.md), retained as historical evidence. Its missing-selected-planner finding is superseded by this follow-up.

From the agent checkout, collect another fresh draft using a new output name:

```powershell
node backend/cli.ts local:plan --selection docs/reports/20261201_1615_phase06_selection.json --historical-sync 2026-11-20_225958_328670 --output docs/reports/<new-timestamp>_selected_plan.json
```

The existing owner `plan-selected` command is documented in scripts/weekly-import-review.md. Target/snapshot JSON files are offline evidence and do not bypass runtime target authentication or human import approval.

No synchronization, database changes, history initialization for real data, production access, scheduling, commit or push occurred. The selected-file planning gap is resolved; complete Phase 06 end-to-end verification remains blocked on the separate prerequisites above.
