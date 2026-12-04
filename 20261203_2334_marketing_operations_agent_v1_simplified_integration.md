# Marketing Studio V1 — Simplified Operations Agent Integration

## Objective

Complete the first working local integration of Marketing Studio in `A:/CODING/fanryval-operations-agent`.

The `music-history` control plane and `music-history-youtube-channel-import` renderer have already been implemented and locally verified. The renderer passed 59 automated tests, eight trusted QA video renders, 56 layout checks and an external CLI acceptance run. Reuse those components; do not repeat their implementation or acceptance suites.

**V1 priority:** a small, reliable worker that claims a job, renders a video, uploads it and completes the job. Prefer straightforward code and existing helpers over additional infrastructure, locks, abstractions, or defensive checks that duplicate existing enforcement.

## 1. Review and align the existing worker

Inspect the existing marketing worker, configuration, process runner and tests before changing anything. Read the authoritative owner contract and renderer handoff:

- `A:/CODING/music-history/docs/marketing/canonical-contract-v1.md`
- `A:/CODING/music-history/docs/marketing/handoff-operations-agent.md`
- `A:/CODING/music-history/supabase/functions/marketing-worker/`
- `A:/CODING/music-history-youtube-channel-import/marketing/contract/RENDERER_HANDOFF.md`
- `A:/CODING/music-history-youtube-channel-import/20261203_2313_marketing_renderer_v1_operations_agent_handoff.md`

Update only what is necessary to support the existing canonical V1 contract:

- Protocol: `fanryval-marketing-worker-v1`.
- Schema: `1`; template: `fanryval-marketing-v1.0.0`.
- Upload: `signed_storage_put` (direct signed Storage PUT).
- Output: MP4, H.264, exact `yuv420p`, 1080 × 1920, 30 FPS, 660 frames, 22 seconds within canonical tolerance, maximum 20,971,520 bytes.
- Guess Song uses round-only AAC; Artist Quiz is silent.

The owner contract is authoritative. Do not change it or make its existing required checks optional.

## 2. Implement the simplest worker flow

Use the existing polling loop and one active job per worker process:

1. Authenticate with the scoped worker token and claim a job through the gateway.
2. Save the claimed frozen snapshot unchanged and verify the canonical hash using existing compatible helpers.
3. Start the existing lease heartbeat while rendering and uploading.
4. Invoke the renderer and obtain its result.
5. Perform the small set of independent file/media checks required by the handoff, then request signed upload authorization.
6. Upload the MP4 directly to the signed URL and finalize through the gateway.
7. On failure, use the existing canonical failure/retry behavior; on an ambiguous response, inspect job state before repeating a remote action.

Retain the existing server-side atomic claim, attempt identity, lease fencing and renderer's shared render slot. Do not add a second worker lock or distributed locking system. Use the gateway-issued job and attempt identifiers as required by the canonical contract; do not invent a competing attempt identity. If the lease is lost, stop active work safely and do not authorize upload or finalize with a stale lease. Reuse existing bounded timeout, cancellation, backoff and shutdown mechanisms where available. Do not build a new recovery engine.

## 3. Connect the existing renderer

Working directory: `A:/CODING/music-history-youtube-channel-import/marketing`

Invoke Node directly using an argument array and `shell: false`:

```powershell
node node_modules/tsx/dist/cli.mjs renderer/single-job-cli.ts `
  --input '<private frozen job.json>' `
  --asset-manifest '<trusted approved-assets.json>' `
  --workspace '<new attempt root>/<job_id>/<attempt_uuid>' `
  --attempt-id '<attempt_uuid>' `
  --timeout-ms 900000
```

Use a new workspace per attempt. Read the existing UTF-8 NDJSON result and progress events; require exit 0 and a single valid success result with matching job/attempt IDs and persisted `result.json`. Keep secrets out of subprocess arguments and logs. Use the renderer's documented exit codes and cleanup behavior; do not add redundant locking or independently manage its browser/process internals beyond the existing process-runner cancellation needs. Never force-unlock an unexplained renderer lock.

Before upload, use one independent FFprobe/filesystem verification pass: resolve `output.mp4` within the attempt workspace, measure size and SHA-256, check canonical media properties and compare with the returned result. Map `size_bytes` to the gateway's `media.file_size` and send only required metadata. Do not repeat the renderer's full content/asset clearance, typography, audio timing, schema or compression testing in the worker; the renderer and owner already enforce those responsibilities. Retain any explicitly required worker-side contract validation.

## 4. Local configuration

- Gateway: `http://127.0.0.1:54321/functions/v1/marketing-worker/v1` (confirm actual routes against owner implementation).
- Worker token: `MARKETING_WORKER_TOKEN` or existing secure configuration; never use a service-role key in the worker.
- Manifest: `A:/CODING/music-history-youtube-channel-import/marketing/contract/approved-assets.json`.
- Expected local QA manifest SHA-256: `a3a4a1c565cda88ea9f14a6fad03f0aff65da7818494505b42d3b53ba9e35044` (verify the provisioned test input, not a hardcoded production requirement).
- FFmpeg/FFprobe on PATH; reuse existing configuration and startup commands.
- Owner frozen QA inputs: `A:/CODING/music-history/tmp/marketing-studio-qa/jobs/guess_song.json` and `artist_quiz.json`.

The exported jobs are offline test inputs; their database transactions were rolled back. Do not claim or finalize those IDs as live jobs. Use newly queued local synthetic QA jobs for live gateway testing. If a token, local service or designated live jobs are missing, provide the exact owner/operator action needed. Do not modify sibling repositories to provision them.

## 5. Focused verification

Keep testing proportional to this integration. Reuse existing tests; add a small number of targeted tests for changed behavior rather than a new exhaustive suite.

- Successful worker lifecycle, including heartbeat and direct signed upload/finalize.
- Renderer failure or invalid result; invalid/oversized media rejection.
- Lease loss or stale attempt preventing completion.
- Upload failure or ambiguous finalize response handled through existing failure/reconciliation behavior.

Run relevant existing unit tests and normal lint/typecheck/build commands as applicable. Exercise the real renderer subprocess. If the authorized local gateway, worker token and fresh designated jobs are available, complete one Guess Song and one Artist Quiz job through claim → render → signed PUT → finalize, confirming the final state. Reuse those runs as subprocess evidence instead of rendering additional copies unnecessarily.

Do not repeat the renderer's eight-preset matrix, 56 visual checks or existing compression tests. Do not create a comprehensive fault-injection, restart, load or cross-platform test campaign for V1. Record any unexecuted checks honestly. The separate Admin UI-to-download E2E acceptance remains the next phase.

## 6. Keep out of scope for V1

- Extra locks, distributed coordination, multiple parallel render slots or another queue/database.
- New state machines, watchdog services, elaborate recovery systems or custom retry frameworks.
- Redundant validation layers, additional snapshot systems, new asset approval workflows or changes to the canonical contract.
- New monitoring dashboards, broad observability platforms or unrelated refactoring.
- Comprehensive orphan sweeping automation, crash/power-loss recovery and advanced operational hardening beyond mandatory existing canonical behavior. Reuse required cleanup/reconciliation endpoints and document manual handling of exceptional cases.

Do not defer existing mandatory security or correctness requirements (scoped authentication, current lease fencing, frozen input integrity, approved asset enforcement by the renderer, private signed uploads, required media checks, safe finalization). The goal is to avoid additional mechanisms, not weaken the already implemented contract.

## 7. Deliverable

Create one timestamp-prefixed Markdown report, `YYYYMMDD_HHMM_marketing_operations_agent_v1_integration_report.md`, with:

- Brief initial compatibility gaps and changes made.
- Files modified and exact local configuration/startup instructions.
- Tests executed and actual results.
- Live QA job IDs and completion evidence, if available, without secrets or signed URLs.
- Remaining blockers and concise next steps for three-repository E2E acceptance.

## Constraints

- Modify only `fanryval-operations-agent`; sibling repositories are read-only references.
- Local focused automated tests, renderer execution and processing explicitly designated local synthetic QA jobs are authorized. Confirm the target is local before remote worker actions.
- No production access, database migrations, direct database mutation shortcuts, fabricated approvals, credential exposure, commits, pushes or GitHub modifications.
- Preserve trusted QA assets and evidence. Avoid unrelated refactoring.
- If an external dependency blocks live verification, finish independent implementation and report what is missing. Do not claim live readiness without evidence.

## Definition of done

The existing agent can claim a local V1 job, render it with the accepted CLI, independently validate the output, upload through signed Storage PUT, and finalize under the current lease. The minimum viable flow works for both content types; mandatory contract checks remain intact.

Expected status if live local verification passes: **IMPLEMENTED — OPERATIONS AGENT LOCAL INTEGRATION VERIFIED — READY FOR THREE-REPOSITORY E2E ACCEPTANCE.** Otherwise explicitly distinguish implementation/test completion from blocked live verification.
