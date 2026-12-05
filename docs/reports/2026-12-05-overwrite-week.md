# Timestamped current-week reruns

Implemented `weekly_sync_agent:normal --overwrite-week` in both the operations and
source repositories. Existing operations checkpoints, plans, snapshots, reports,
and logs stay in place. New operations state goes into a sibling directory such as
`2026-W49__rerun_20261205T120000000Z_abcdef12`; the semantic week remains `2026-W49`.

The latest run is selected automatically for status and resume. `--run original`
or `--run <label>` selects a specific current-week run. Reports, execution logs,
and dashboard checkpoints carry the rerun label. Full and individual-batch reruns
share the existing week/target exclusion.

Before launching any batch, the operations agent records preparation intent and
calls the source supervisor's new guarded preparation operation. Source checkpoint
and provenance bytes are archived with checksums under
`weekly_sync_state/reruns/<label>/`. Fresh pending checkpoint/provenance are then
published at the canonical ISO-week paths to preserve import-verifier compatibility.
Source logs, backups, batch files, CSV data, and the weekly API-limit marker remain.

Resume uses the same preparation label and never resets a ready source run again.
A lost preparation acknowledgement can return the existing receipt. Partial source
writes retain the existing owner recovery gate. Busy/uncertain owners, unresolved
committed imports, pending prior preparations, and conflicting flags are refused.
Source launches validate their expected label while holding the owner guard.

## Verification

The user explicitly approved checks for this task. All execution used temporary
fixtures; no live YouTube sync, production import, migration, or real-week reset
was launched. Read-only production pipeline status remained completed with 20
batches and no rerun label after implementation.

- Operations full regression suite: 111 passed; TypeScript check passed.
- Final rerun suite after adding original-workflow and production-configuration
  checks: 5 passed.
- Checkpoint regressions after legacy-path adjustment: 11 passed.
- Source rerun tests: 6 passed, including a mocked 20-batch run producing an
  import-eligible manifest, exact-byte archives, idempotent resume, claim rejection,
  and interrupted-write recovery evidence.
- Source supervisor regressions: 34 passed.
- Source ownership regressions: 21 passed.
- Source provenance regressions: 10 passed.
- `git diff --check` passed for feature files.

Existing source supervisor tests had two malformed bracket expressions and one
fixture that still supplied only 10 outcomes. Those test-only issues were corrected
to enable the existing 20-batch regression suite; runtime retry behavior was unchanged.

## Usage

```powershell
npm run weekly_sync_agent:normal -- --target production --overwrite-week
```

Invoke that command once when ready for a new live run. To continue the same run:

```powershell
npm run weekly_sync_agent:normal -- --target production --resume
npm run weekly_sync_agent:status -- --target production
```

Both repositories must use the matching feature versions. Historical source
evidence remains in the archive; the import verifier's canonical paths describe
the latest source run.
