# Marketing Studio V1 Operations Agent integration report

Recorded: 2026-12-03, America/New_York.

**IMPLEMENTED — UNIT TESTS AND BOTH REAL RENDERER SUBPROCESSES VERIFIED — LIVE LOCAL GATEWAY LIFECYCLE BLOCKED.**

The worker implementation and offline renderer boundary are verified. Live claim → render → signed PUT → finalize, and three-repository E2E readiness, are not established. The scoped worker token is unavailable to this process and fresh designated live synthetic jobs were not supplied. No old exported QA job ID was claimed or finalized.

## Initial gaps and changes

The existing uncommitted worker used the proposed protocol, streamed MP4s through the gateway, allowed 512 MiB, and checked only the last stdout result. Its object-key helper hashed a JSON-quoted lease token, incompatible with the owner's raw UTF-8 token hash. Configuration used an older invocation and required an absolute FFprobe path.

Changes adopt `fanryval-marketing-worker-v1`, JSON upload authorization plus direct signed Storage PUT, the inclusive 20,971,520-byte limit, and the owner's object-key hash. PUT uses the issued content-type/non-upsert headers without forwarding the worker bearer token; redirects, another origin or an unexpected object path fail closed. `already_uploaded` skips PUT. Gateway errors distinguish lease loss from object/checksum failures; ambiguous upload/finalize continues through existing journal inspection.

The accepted Node argument-array CLI now receives `--timeout-ms 900000`; its own cleanup deadline precedes the outer process timeout. UTF-8 NDJSON decoding handles split characters. Exit zero, a single correlated terminal success and matching persisted result are required. Worker input and renderer input/provenance are compared using the compatible canonical hash. One independent filesystem/SHA-256/FFprobe pass verifies output and compares measured metadata. The existing exact yuv420p check remains, as required by this task and the latest renderer handoff. Guess Song requires AAC; Artist Quiz requires no audio. Round-only audio timing/content clearance/layout/compression testing remains renderer-owned.

The existing polling loop, lease heartbeat, server fencing, backoff, worker lock, renderer shared slot and bounded cancellation are reused. No queue, second lock, service, scheduler, watchdog or recovery engine was added. The server attempt number is used unchanged. The renderer requires a separate local UUID for correlation/workspace naming because the canonical claim does not return a database attempt UUID; this does not replace gateway attempt identity or expose its lease token.

## Files changed in this task

- `backend/marketing-contract.ts`: canonical protocol, output cap, renderer result metadata, raw-token object key.
- `backend/marketing-control.ts`: scoped JSON gateway requests and private direct signed PUT.
- `backend/marketing-process.ts`: accepted CLI, UTF-8 events, persisted result/input integrity, independent media checks and failure-code mapping.
- `backend/marketing-settings.ts`: FFprobe from PATH or an absolute binary path.
- `agent.config.example.json`: canonical local URL, accepted renderer arguments, 900-second timeout.
- `tests/marketing-agent.test.ts`, `tests/fixtures/marketing-fixture.ts`: update existing fixtures/tests and add three focused regressions for object keys, ambiguous signed PUT and inconsistent renderer results.
- `README.md`, `docs/marketing/README.md`, `docs/marketing/integration-handoff.md`, `docs/marketing/fixtures/worker-v1.json`: current configuration, protocol and operational boundaries.
- Ignored `agent.config.json`: merged only the new marketing settings into existing configuration; other settings preserved.
- This report; ignored local evidence under `runtime/marketing-v1-20261203_2348/`.

Existing uncommitted CLI/config/package/TypeScript wiring and `backend/marketing-agent.ts` were retained. The earlier implementation report and unrelated work were preserved. Sibling source repositories were used as read-only references; only the existing renderer ran its normal temporary staging/lock lifecycle. No dependency installation or sibling source edits occurred.

## Local configuration and startup

The ignored local config is prepared with `marketing.enabled:true`, protocol `fanryval-marketing-worker-v1`, base URL `http://127.0.0.1:54321/functions/v1/marketing-worker/v1`, worker ID `desktop-marketing-1`, and 15-second polling. No worker process was started.

Renderer configuration:

```json
{
  "checkout": "A:/CODING/music-history-youtube-channel-import/marketing",
  "executable": "C:/nvm4w/nodejs/node.exe",
  "args": ["node_modules/tsx/dist/cli.mjs", "renderer/single-job-cli.ts"],
  "assetManifest": "A:/CODING/music-history-youtube-channel-import/marketing/contract/approved-assets.json",
  "ffprobe": "ffprobe",
  "timeoutMs": 900000
}
```

Node v24.14.1 and FFmpeg/FFprobe are installed on PATH. The trusted local QA manifest file SHA-256 was verified as `a3a4a1c565cda88ea9f14a6fad03f0aff65da7818494505b42d3b53ba9e35044`; this is evidence for this provisioned synthetic input, not a hardcoded production requirement.

The gateway route was confirmed against the owner's handler and a POST to its loopback `/health` URL. With the V1 header and no credential, the running gateway returned HTTP 401 with canonical `WORKER_UNAUTHORIZED`. This proves route/version reachability only; it does not verify scoped authentication, queue contents, Storage or finalization. No production endpoint was contacted.

Owner/operator action, in a private terminal with the owner's local secret configuration:

```powershell
Set-Location A:\CODING\music-history
node scripts/export-marketing-manifest.js --issue-worker desktop-marketing-1 --description "Local Marketing Agent"
```

That owner script rejects non-local targets. Securely expose the returned scoped token as `MARKETING_WORKER_TOKEN` in the worker's launch environment. Do not send it in chat or store it in tracked config. The worker does not load sibling secrets, issue credentials or use service-role keys.

Next, create one fresh synthetic Guess Song and Artist Quiz job using the owner's authenticated Admin Marketing Studio / `admin_create_marketing_render_job` workflow with the existing cleared local QA content. Commit those jobs through that workflow and supply their new IDs as the designated QA set. The old exports came from rolled-back transactions and must not be reused as live jobs. Do not start a broad poller until the local queue is confirmed to contain only the designated work for this acceptance run.

Once those prerequisites exist, run one-shot processing twice and confirm the same IDs reach `succeeded` through the owner:

```powershell
Set-Location A:\CODING\fanryval-operations-agent
npm run marketing_agent:status
npm run marketing_agent:run
npm run marketing_agent:run
# After local acceptance, foreground continuous polling is available:
npm run marketing_agent:start
# In another terminal:
npm run marketing_agent:stop
```

## Executed verification

| Check | Actual result |
| --- | --- |
| `npm run typecheck` | Passed |
| `node --test tests/marketing-agent.test.ts` | 27 passed; 0 failed/skipped |
| `npm test` | 95 passed; 0 failed/skipped |
| `git diff --check` | Passed; only existing Windows line-ending notices |
| `node backend/cli.ts marketing_agent:status` | Valid local config; not-started, no lock, no fabricated queue counts |
| Real accepted renderer CLI, Guess Song | Exit 0; matching single terminal/persisted result; independent verification passed |
| Real accepted renderer CLI, Artist Quiz | Exit 0; matching single terminal/persisted result; independent verification passed |
| Local gateway unauthenticated health | HTTP 401, canonical version and WORKER_UNAUTHORIZED |
| Lint/build | No lint or build script is defined in this repository |
| Live scoped claim/upload/finalize | Not executed: token and fresh designated jobs unavailable |

The focused suite covers successful lifecycle with heartbeat/direct signed PUT/finalize; rendering failure and invalid results; size/checksum/media rejection; lease loss/stale attempts; ambiguous upload/finalize reconciliation; unauthorized credentials; and bounded process timeout. HTTP lifecycle tests use a loopback fixture server, not real Supabase Storage. The real renderer runs below use trusted synthetic assets, not commercial media. No renderer acceptance matrix, compression suite or Admin UI E2E was repeated.

Both real subprocesses were invoked by the actual `LocalMarketingRenderer` adapter using the unchanged owner exports under `A:/CODING/music-history/tmp/marketing-studio-qa/jobs/`. Their canonical whole-job hashes were also compared directly with the owner's `snapshotSha256` helper. Reproducible local invocation/evidence: `node runtime/marketing-v1-20261203_2348/check.ts`; it creates fresh workspaces and never contacts a gateway. Do not rerun unless additional rendering is needed.

| Offline source | Job ID (not a live queue claim) | Renderer attempt UUID | MP4 bytes | Container duration | Audio | Time including independent verification |
| --- | --- | --- | ---: | ---: | --- | ---: |
| guess_song.json | 211eec2f-3cf6-4fcd-956d-caaa264f9e08 | 68cfa9ca-c572-4732-ac44-3ccb169c5f4c | 1,636,089 | 22.058667 s | AAC | 55.778 s |
| artist_quiz.json | dacc1afb-3c0e-4390-9920-29c51df6bf51 | b696818d-0d68-4bf6-873d-1395b3730dc7 | 1,512,269 | 22 s | none | 55.099 s |

Both measured MP4s are H.264/exact yuv420p, 1080x1920, 30 fps, 660 frames; video duration is within one frame, and the container duration is within the canonical 0.1-second tolerance. Every output SHA-256 and byte count agrees with its renderer result.

- Guess Song output SHA-256: `8fc43ea441ba09969f575ef6469b92146182d6cf38923a8360ab6c74e31e808f`.
- Artist Quiz output SHA-256: `ac61ff5df1db6891b77827c64fd84768eba58440b13ef0a7717db739e71c3f5b`.
- Guess Song frozen source/canonical SHA-256: `a88f3ada2f6bcac813335b65ad43b19e88206c23270a6e4c3c04398836c02f7c`.
- Artist Quiz frozen source/canonical SHA-256: `6a974fbb4dbdb3e1b5257c464c702e29132865906d1a9036e8c93a50b93ccf33`.

Machine evidence: `runtime/marketing-v1-20261203_2348/evidence.json`. Each `<job_id>/<attempt_uuid>/` contains the preserved MP4, result, probe, frozen input, manifest, provenance and private diagnostics. Existing trusted QA assets/evidence were preserved.

## Remaining acceptance

Provision the scoped local token and newly queued designated jobs, then verify both complete through the real local gateway and private Storage under a current lease. Record those new job IDs, object metadata and owner-observed terminal states without tokens or signed URLs. Until then, live local integration is blocked and this report does not claim readiness for three-repository E2E acceptance.

After that verification, proceed to the separately scoped Admin UI submission-to-download E2E acceptance. Exceptional crash/renderer-lock cleanup stays manual: establish process-tree quiescence, inspect the remote attempt and preserve evidence before removing any explained abandoned lock. No migrations, direct database mutation shortcuts, fabricated approvals, production operations, commits, pushes or GitHub changes were performed.
