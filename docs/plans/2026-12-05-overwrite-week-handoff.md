# Paused: timestamped reruns for the current week

**Resumed December 5:** Implementation is now in place in both repositories.
See `README.md` for the commands and `docs/reports/2026-12-05-overwrite-week.md`
for the final verification record. The text below preserves the original pause
context; its statements about implementation and approval describe that pause.

Saved December 5, 2026, at the user's request before shutting down the PC.

## Current state

- Operations repository: `A:\CODING\fanryval-operations-agent`.
- Source repository: `A:\CODING\music-history-youtube-channel-import`.
- Operations HEAD: `7115bbb fix(weekly-sync): normalize production review readback`.
- No implementation changes for the new flag have been made. Investigation only; this handoff is the only new file from this task.
- No sync, production import, migration, or checkpoint reset was launched for this task. No background job was started.
- Source `weekly_sync.py`, `supervisor_claim.py`, and `sync_provenance.py` were clean at pause. Source has unrelated dirty batch files and CSV data; preserve them.

## User-approved behavior

User wants a flag to start another 20-batch run in the same ISO week, preserving the existing run's checkpoints, status, reports, and logs.

Explicit answers:

1. Keep the existing `2026-W49` operations run where it is. The new run should use a separate namespace such as `2026-W49__rerun_<timestamp>`.
2. The flag should handle **both repositories**, including fresh source supervisor state. Do not leave source reset to the other chat.

Proposed CLI flag communicated to the user: `--overwrite-week`. Default status and resume should select the latest active run, while historical runs remain readable. This is an implementation proposal, not existing functionality.

## Investigation findings

- `backend/batch-pipeline.ts`: fixed 20 batches; state paths use ISO week. Completed pipelines return immediately. Full and individual-batch runs share a week/target lock. Existing whole-run checkpoints route to the older workflow.
- `backend/checkpoint.ts::scopeDirectory`: currently `<stateDirectory>/weekly_sync_agent/<week>/<scopeKey>/`. Saved plan metadata and batch input paths are absolute. Keeping original folders in place avoids breaking those references.
- `backend/autonomous.ts`: computes semantic ISO week from `now`, uses it for state paths, and resumes completed checkpoints. `ExecuteOptions`, checkpoint documents, and summaries currently have no separate rerun namespace.
- `backend/autonomous-owner.ts::snapshotBatch`: independently constructs batch paths and reads source `weekly_sync_state/<week>.json`; it must receive the new operations run namespace too.
- `backend/cli.ts`: parses `--restart`, `--resume`, `--from`, `--skip-sync`, `--batch`; creates owner port before invoking pipeline. `--restart` resets only operations checkpoints; source still skips completed batches.
- `backend/dashboard-data.ts`: scans week directories for checkpoint documents. Preserve the semantic week and show a distinct rerun label so status from separate runs is distinguishable.
- Source `weekly_sync.py`: supervisor uses canonical ISO-week checkpoint and provenance filenames. `_load_state` resumes the same week; `run` skips batches marked complete. It currently has no overwrite/reset API.
- Source `supervisor_claim.py`: reuse the permanent kernel guard and existing claim ownership protocol for any source reset. Never delete/rename `weekly_sync.guard`, reclaim ownership based on PID/age, or bypass uncertain claim evidence.
- Source backup paths and execution logs already have unique execution IDs. Preserve all existing logs/backups and dirty CSV/batch files.
- Importer is configured as `A:\CODING\music-history`, not `music-history-codex`. Its `scripts/lib/weekly-import-plan.js::verifyWeeklyInputs` requires a plain ISO-week manifest `run_id` and looks for canonical `weekly_sync_state/<week>.json` and `<week>.provenance`. Do not simply suffix the semantic `run_id`, which would break verification.

## Suggested implementation direction (not yet implemented)

Separate the operations storage run label from the semantic ISO week. Thread the label through pipeline, checkpoint paths, owner batch snapshots, summaries, status, and resume. Retain a per-week/target active-run pointer; keep the week/target exclusion shared across rerun namespaces. Consider an explicit run selector for historical status.

Provide a guarded source preparation operation that archives the prior canonical checkpoint and provenance under the same rerun label, then prepares fresh current-week state. Keep the source's semantic ISO-week contract compatible with the existing importer. Validate idle ownership before preparing anything, preserve exact prior bytes, and fail closed on partial reset or ambiguous state. The source operation must happen only once per new operations run, not on every batch. Record source preparation evidence so resume cannot silently reuse another run's source state. Exact API/design is still to be implemented and reviewed.

Reject incompatible flag combinations (resume/from/restart, single batch/channel, skip-sync as appropriate). Do not activate the flag on the user's real current run during development.

## Required next steps

1. Recheck both repositories' current Git state and applicable instructions, because another chat may change source files.
2. Implement the flag and coordinated run identity/state preparation in both repositories, preserving unrelated work.
3. Add meaningful isolated tests for history preservation, fresh reruns, resume/status selection, source preparation once, busy/uncertain ownership, and failure handling. Test fixtures must not perform live YouTube sync or production imports.
4. **Ask before running tests for this task.** No test approval has been requested or granted for the overwrite feature. Prior approval was for the completed readback fix only.
5. Do not run any migration without explicit task authorization.
6. Commit scoped feature files after implementation, per the user's current instructions. Do not stage source batch/CSV changes or unrelated artifacts. Do not push unless asked.

## Completed prior task for context

Readback fix `7115bbb` retains actual review durations and normalizes equivalent timestamp representations. Approved checks passed: 25 focused tests and TypeScript checking. Batches 11, 14, 15, 16, and 18 passed production SELECT-only recovery; all 326 planned review rows matched. All 20 batches now completed, expected/actual 8 created and 1,439 updated. Source `officialVCT` failure in batch 07 (`no_uploads_playlist`) remains recorded. No sync/import/migration was performed during recovery, and hashes confirmed 777 source files unchanged.

Details: `docs/reports/2026-12-05-production-readback-recovery.md`. Current aggregate report and original evidence are under `runtime/state/weekly_sync_agent/2026-W49/normal__production__all/`.
