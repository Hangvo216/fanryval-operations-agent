# Fan Card Asset Agent implementation and verification

December 10, 2026 · 17:17 ET

**GO for isolated local-test use. NO-GO for the active workspace and production rollout.** The synthetic run completed against real YCI, MH Edge, PostgreSQL, and Storage. The configured live workstation targets were outside this verification. Active use still needs its own target configuration, scoped credentials, and acceptance. Production also needs a deployed and verified MH Review Cutout backend and an approved rollout.

## Delivered

- Added **Upload for Review**, **Review Progress**, and **Finalize & Sync** to the existing AG CLI and Control Center. Upload needs an explicit folder, and the test target is the CLI default. The Control Center links into MH for assignments and reviewer-specific progress.
- AG archives both manifest digests, verifies exact WebPs before signed non-upsert PUT, and verifies each object with MH before activation. The worker sees aggregate review status through the scoped broker.
- Finalization requires an explicit action and a complete journal. It checks the archived evidence against YCI registry state and filesystem bytes before acknowledgment and scoped deletion. Retries reuse the batch UUID, normalized receipt bodies, and the YCI reconciliation contract.

See [the operator runbook](../fan-card-asset-agent.md) for commands, target configuration, and recovery.

## Compatibility and verification

| Check | Result |
| --- | --- |
| AG TypeScript | `npm run typecheck` passed. |
| AG targeted suites | 26 passed across the Fan Card contract/orchestration, movement, real movement subprocess, and dashboard suites. Fan Card exercised wrong target, concurrent lock, redacted manifests, old labels and changed bytes, unsafe Storage grant, ambiguous PUT, staged interruption, destination readback failure, cleanup retry, and zero Keep. |
| YCI contract and application | 12 owner bridge tests passed. AG used the actual schema-6 JSON CLI and v1 fixture from the local YCI checkout at `c04a6fd` plus its working-tree bridge sources. |
| MH integration | The disposable migration ledger contained `20261210162346`. AG used the Review Cutout gateway from MH worktree `1fe9edfe`. The combined smoke exercised assignment to three moderators, manual reassignment, authenticated reviewer IDs, Skip and Undo, duplicate active-item protection, cleanup gating, and continuation after one verified deletion. |
| MH owner diagnostics | Two of three Deno contract tests passed. The malformed-JSON test threw a native `SyntaxError` where the test expected its contract error. The owner's HTTP boundary scenario passed its assertions and then exited nonzero in teardown because its fixture artist still had an `artist_fandoms` row. These owner tests need follow-up in MH. |

Verification applied migrations only to a new disposable MH project on ports 58421/58422 and new synthetic YCI registries. The smoke used a temporary MH destination and checked exact file hashes, including the existing file. It advanced the upload-grant deadline for the synthetic batches and simulated a stopped cleanup page on one batch. The AG source remains uncommitted per the implementation brief.

## Disposable smoke evidence

| Batch | Open queue | Final journal | Local publication | Cleanup |
| --- | --- | --- | --- | --- |
| `f5299fbb-4438-4722-a7e4-fd5fc29d9714` | 3 verified, 3 pending | 1 Keep, 2 Reject | Added exact `amee/cutout2.webp` and preserved `amee/cutout1.webp` | 3 temporary objects removed, including one recorded before the AG retry |
| `08b57286-0a01-43fd-b87c-2b367a999978` | 1 verified, 1 pending | 0 Keep, 1 Reject | Preserved `amee/cutout1.webp` | 1 temporary object removed |

The mixed fixture’s preflight output included:

```json
{
  "status": "dry-run",
  "gateway": "route-reachable",
  "counts": {
    "eligible": 3,
    "totalBytes": 508,
    "skippedReasons": { "already_reviewed": 1, "unregistered_needs_intake": 1 }
  },
  "remote": null
}
```

The status check after the same batch opened included:

```json
{
  "status": "checked",
  "target": "local-test",
  "batchId": "f5299fbb-4438-4722-a7e4-fd5fc29d9714",
  "checkedAt": "2026-12-10T22:16:39.732Z",
  "remote": { "state": "open", "total": 3, "verified": 3, "pending": 3, "keep": 0, "reject": 0, "removed": 0 }
}
```

## Changed files

- Orchestration and contracts – `backend/fan-card-asset-agent.ts`, `backend/fan-card-contract.ts`, `backend/fan-card-io.ts`.
- Entry points and configuration – `backend/cli.ts`, `backend/config.ts`, `agent.config.example.json`, `package.json`.
- Control Center and run reports – `backend/control-center-data.ts`, `backend/control-center-launch.ts`, `backend/control-center-page.ts`, `backend/dashboard-server.ts`, `backend/run-report.ts`.
- Verification – `tests/dashboard.test.ts`, `tests/fan-card-asset-agent.test.ts`, `tests/fan-card-asset-agent.integration.test.ts`, `tests/fixtures/fan-card-bridge.mjs`, `tests/fixtures/fan-card-real-yci.py`, `tests/fixtures/fan-card-review-v1.json`.
- Documentation – `README.md`, `docs/fan-card-asset-agent.md`, this report.
