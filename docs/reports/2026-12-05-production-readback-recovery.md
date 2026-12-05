# Production readback recovery: 2026-W49

Recovered the Dec 4-5 production run without launching YouTube sync, replaying an import, or running a migration.

## Cause and fix

`backend/autonomous-owner.ts` omitted review queue `duration` from its SELECT and replaced it with null. It also compared `published_at::text` directly with plan timestamps such as `2026-12-04T00:00:00Z`. Equivalent timestamp representations therefore failed canonical comparison.

The loader now selects actual review durations and normalizes review timestamps to ISO. Readback applies the same normalization to saved expectations. Other fields, including durations, remain strictly compared. Song snapshot behavior is unchanged.

## Verification

With user approval, ran `node --test tests/autonomous-owner-readback.test.ts tests/autonomous.test.ts tests/checkpoint.test.ts`: 25 passed, zero failed. `npm run typecheck` and `git diff --check` also passed. New coverage exercises the actual owner readback with a database fixture, equivalent timestamp offsets, duration values including null and zero, and rejection of actual differences.

Production rechecks used the original checksum-verified plans and PostgreSQL connections configured with `default_transaction_read_only=on`. Sync, preparation, import, and supervisor finalization methods were replaced with rejecting guards. Each selected batch executed only CP-05 and CP-06; CP-01 through CP-04, plan metadata, and committed-import history remained identical.

| Batch | Review rows checked | Created | Updated | Result |
| --- | ---: | ---: | ---: | --- |
| 11 | 18 | 2 | 41 | Matched |
| 14 | 19 | 1 | 55 | Matched |
| 15 | 121 | 3 | 144 | Matched |
| 16 | 25 | 0 | 51 | Matched |
| 18 | 143 | 2 | 197 | Matched |

All 326 planned review rows matched, along with the song effects. The other 15 batches were not rechecked.

## Final state and evidence

At 09:43 EST on December 5, the aggregate report was refreshed to completed: all 20 batches completed, with expected and actual totals both **8 created / 1,439 updated**. These totals describe the original imports; recovery performed zero imports.

Instead of launching the source supervisor for weekly finalization, recovery verified the existing full-week manifest using the owner's `verifyWeeklyInputs`:

- Source execution: `2026-12-05_012334_049230`, import-eligible.
- Manifest SHA-256: `2eb4a0d846cf35205675ead2322faa4ebfb2ec546045ee47548b77b7600a0022`.
- Batch 07's `officialVCT` failure (`no_uploads_playlist`) remains recorded. Completed batch status does not mean that channel succeeded.
- SHA-256 comparison confirmed 777 existing source batch, music, state, and log files unchanged, preserving dirty batch files and CSV data.

Local ignored evidence:

- Aggregate: `runtime/state/weekly_sync_agent/2026-W49/normal__production__all/report.md` and `pipeline.json`.
- Original reports/checkpoints and detailed recovery results: `runtime/state/weekly_sync_agent/2026-W49/normal__production__all/readback-recovery-2026-12-05T14-42-54-109Z/`.
- One-off guarded recovery script: `runtime/recheck-production-readback.ts`. This script expects the original discrepancy state and is not a general resume command.

The earlier discrepancy evidence is preserved in the backup directory and execution history.
