# Fan Card Asset Agent

Select a YCI folder, upload its pending registered WebPs for MH review, and finalize the batch once moderators have issued Keep or Reject for every item. MH owns assignments, decisions, and sealing. YCI owns local review history, filename allocation, and incremental publication.

## Configure the target

Add a `fanCard` entry to the ignored `agent.config.json`. This example shows the separate test destination. Set the paths to the directories you have provisioned.

```json
{
  "fanCard": {
    "local-test": {
      "workspace": "A:/fixtures/yci-schema6",
      "mhCheckout": "A:/fixtures/mh-destination",
      "supabaseOrigin": "http://127.0.0.1:57421",
      "reviewOrigin": "http://127.0.0.1:5176"
    }
  }
}
```

- `sync.checkout`, `sync.executable`, and `sync.args` select the installed YCI checkout and Python. The checkout must contain `scripts/fan_card_review_bridge.py`. The selected workspace must have registry schema 6 and support hard links. AG opens it through YCI and leaves initialization and migrations to the workspace owner.
- `mhCheckout/public` must exist without a junction to another tree. AG always passes `mhCheckout/public/fan-card-assets` to YCI. Give `local-test` a disposable workspace and destination that are separate from the configured live trees.
- The existing database resolver supplies the DB target for binding. For the standard local stacks, API and database ports are 57421/57422 for `local-test` and 54321/54322 for `local`. A dedicated test stack may use its own pair with `TEST_DATABASE_URL`. The adjacent API/DB ports must match the selected local stack, and the two local scopes must resolve to different database ports. Production requires the configured PostgreSQL project ref to match the HTTPS Supabase project origin.
- Set a scoped credential in the process environment that starts CLI or the Control Center. The variable is `CUTOUT_REVIEW_WORKER_TOKEN_LOCAL_TEST`, `CUTOUT_REVIEW_WORKER_TOKEN_LOCAL`, or `CUTOUT_REVIEW_WORKER_TOKEN_PRODUCTION`. Set the matching optional `CUTOUT_REVIEW_PUBLISHABLE_KEY_<TARGET>` when the gateway requires a project key. The worker accepts a Supabase publishable key or legacy anon JWT for that header. MH provisions the opaque worker token digest and a stable worker ID in the Edge environment. Keep the ID when rotating the credential. See the MH Review Cutout handoff in `music-history-codex/docs/fan-card-review/README.md`. [Supabase signed upload API](https://supabase.com/docs/reference/javascript/storage-from-uploadtosignedurl)

## Run a batch

The Control Center exposes **Upload for Review**, **Review Progress**, and **Finalize & Sync** in the Fan Card Asset Agent launch dialog. Enter an explicit folder path for upload and the batch UUID for progress or finalization. The row links to the configured MH **Review Cutout** admin view.

```powershell
npm run fan_card_asset_agent:preflight -- --target local-test --folder staging/review-v2
npm run fan_card_asset_agent:upload -- --target local-test --folder staging/review-v2 --batch-id <batch-uuid>
npm run fan_card_asset_agent:status -- --target local-test --batch-id <batch-uuid>
npm run fan_card_asset_agent:finalize -- --target local-test --batch-id <batch-uuid>
npm run fan_card_asset_agent:history -- --target local-test
```

Preflight saves a batch UUID and an immutable local export. Use the returned UUID and the same folder for upload. For a local-only export with no gateway probe, use `upload --dry-run`. A preflight for a new batch checks route reachability and credential format. An existing batch can also verify authenticated status. MH accepts up to 500 eligible items per batch and up to 8 MiB per WebP. For a larger selection, choose a smaller YCI subfolder.

Use MH **Admin → Review Cutout** to distribute pending items among three selected moderators or manually assign or reassign them. The AG worker can read aggregate pending, Keep, Reject, verified, and removed counts. Use MH for assigned and unassigned items and reviewer-specific progress. Skip remains pending, and Undo can restore a pending state.

Production upload, repair, and finalization require explicit `--target production --confirm-production`. Finalization organizes files in YCI and copies Keep files to the configured local MH checkout. Deployment is a separate workflow.

## Recover

| What you see | What to do |
| --- | --- |
| Upload stopped or the response was interrupted | Run upload again with the original folder, target, and UUID. AG verifies objects against the original manifest and activates only a complete batch. |
| `FAN_CARD_OBJECT_MISMATCH` for an unverified object | Run `npm run fan_card_asset_agent:repair-upload -- --target local-test --batch-id <batch-uuid> --asset-id <asset-uuid>`. Reuse that command after any returned retry time, then resume upload with the original folder. |
| Review incomplete | Use status and finish the pending items in MH. Run finalize again when all items have a final Keep or Reject. |
| YCI reports a conflict | Open the private stdout and stderr for the failed stage. Resolve the workspace or destination conflict before retrying. A changed local review or source identity may require a fresh export and review. Preserve the existing sealed journal. |
| Cleanup is waiting or was interrupted | Use the returned retry time if present, then run finalize with the same UUID and target. AG verifies the archived journal, registry mapping, and destination again, then resumes the broker's remaining cleanup. MH can wait until the signed upload grant and drain interval expire. |

Private artifacts are under `runtime/state/fan_card_asset_agent/batches/<batch-uuid>` with the default storage configuration. They contain the workspace-bound manifest, original journal response, subprocess stdout and stderr, upload receipts, verified import/move/publish evidence, and normalized acknowledgment bodies. The checkpoints and locks use the existing AG runtime convention. The Control Center keeps its usual scoped activity reports under the configured log directory.

## Disposable verification

The fixture-only suite runs with `node --test tests/fan-card-asset-agent.test.ts`. The real smoke is opt-in using `node --test tests/fan-card-asset-agent.integration.test.ts`. Provision a new local Supabase test project with the MH Review Cutout migration and Edge function before running it. The real smoke creates two new YCI schema-6 registries with generated WebPs and two temporary MH asset destinations.

Set `FAN_CARD_DISPOSABLE_ROOT` to the disposable project directory, `FAN_CARD_MH_SOURCE` and `FAN_CARD_YCI_SOURCE` to the owner checkouts, `FAN_CARD_PYTHON` to the Python executable, and `FAN_CARD_E2E_WORKER_ID` to that project's provisioned worker ID. Provide the dedicated `TEST_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and fixture-only `SUPABASE_SERVICE_ROLE_KEY` to the test process and the scoped local-test worker variables to AG. The test's administrative credentials provision synthetic accounts and simulate the grant deadline and a partially completed cleanup. AG itself uses the scoped worker token and signed URLs. The test requires a disposable project marker and checks its loopback ports before connecting.
