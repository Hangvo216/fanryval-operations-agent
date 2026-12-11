# Blind Song V2 worker integration

December 8, 2026, Eastern time

| Scope | Status |
| --- | --- |
| Operations Agent implementation | Implemented. V2 defaults off. Focused tests, V1 fixture smoke and TypeScript passed. |
| Synthetic integration | Passed AG-to-YCI rendering and independent FFprobe verification with isolated synthetic clips. The Edge request and recovery checks use simulated responses. |
| Approved-asset E2E | Pending. Requires a designated local MH job and matching bytes installed in the live CLI's approved clip root. |
| Production | **NO-GO**. No production access, rollout gate change, migration, commit, push, merge or deployment was performed. |

## Sources and changes

- AG local `main` at `b13b9ba` already had uncommitted V1 database and Storage changes along with unrelated work. Those changes and the existing staged index were preserved. The scoped edits are in `backend/marketing-agent.ts`, `marketing-contract.ts`, `marketing-edge.ts`, `marketing-process.ts`, `marketing-settings.ts`, `agent.config.example.json`, `docs/marketing/README.md`, `tests/marketing-v2.test.ts` and the marketing fixtures under `tests/fixtures/`.
- MH local `main` at `b130cb66`, including its working-tree AG handoff, both original JSON fixtures, migration `20261208162057_blind_song_v2_queue.sql`, Edge handler and Deno worker tests. Handoff SHA-256 `f97ad05b6fa9da23909e569723136ed5ae14fc522643799eea9fedc83c596436`. Edge handler SHA-256 `2e012372f80cbb765089010ae801a6da1cc71695e16cc5a976f204e2388d66d0`. The earlier handler at `b130cb66` ignores the extra claim capability field and uses the V1 RPC.
- YCI local `master` at `52c7ecf`, including its working-tree V2 template, renderer adapter, staging implementation and `20261208_1542_yci_blind_song_v2_renderer_report.md`. CLI SHA-256 `5b8a81b3ac27f13678f3a8eb0a46a9475f1cd05d72bbe77e437561afd20b3722`. V2 template SHA-256 `281d27911f1d9658f84f5f796960d271fc50bc4d4f9d6caf1b5ce6f04a4e3339`. Both owner repositories were read as working trees. Rendering used an isolated AG test workspace and the existing YCI adapter.

## Contract mapping

| Boundary | Mapping |
| --- | --- |
| Claim | With `marketing.blindSongV2: true`, `marketing.edgeBaseUrl` selects the scoped Edge path and `MARKETING_WORKER_TOKEN` authenticates the configured worker ID. AG checks the installed YCI entrypoint, versioned contract, FFmpeg/FFprobe and shared clips directory before advertising. It sends `worker_id`, `claim_request_id`, `max_attempts: 3`, `lease_seconds: 60` and `capabilities: [{schema_version: 2, template_version: "fanryval-marketing-guess-song-v2.0.0"}]` using header `X-Marketing-Contract: fanryval-marketing-worker-v1`. MH authenticates first and routes to `marketing_worker_claim_with_capabilities(text, uuid, integer, integer, jsonb)`. The scoped token is a separate HTTP credential. |
| V1 and older handlers | V2 off preserves the current V1 database resolver, V1 claim RPC and V1 Storage behavior. An older Edge handler can return V1 to the V2-enabled worker. A 503 from a partially upgraded endpoint holds work for inspection. AG never reinterprets a V2 claim as V1 or retries that request through a privileged RPC. |
| Frozen job | V1 accepts schema 1 with `fanryval-marketing-v1.0.0` and its two supported video types. V2 accepts the declared schema/template pair and `guess_song`. AG verifies `claim.snapshot_sha256` over the entire input before staging. The three ordered challenges, ordered options, correct index, titles, hook color/position, timing, output, and asset refs go to YCI as received in `--input`. MH owns the titles and eligibility. |
| Attempt and staging | The local `--attempt-id` is a generated UUID distinct from the fenced server attempt number and token. YCI verifies each V2 clip binding and staged SHA-256 and checks any supplied manifest against full V2 challenge hashes. Use `renderer.v2AssetManifest` only for that trusted schema 1 manifest. The existing `renderer.assetManifest` is V1-specific. |
| Progress and media | AG correlates YCI progress and terminal success against schema, renderer version, job ID and local attempt ID. V2 progress must be nondecreasing and in range. AG verifies the saved result and input/provenance, hashes the MP4 and independently counts decoded frames with FFprobe. V2 requires 1080×1920, 30 fps with error below 0.001, 870 decoded frames, H.264/yuv420p, one AAC stream, video duration within one frame and container duration within 0.1 s of 29 s. V1 retains its 660-frame/22-second path. The limit is 20 MiB. V2 timing is 120 hook frames, three 210-frame rounds with reveal tails 30/30/60 and listening windows 180/180/150, then 120 CTA frames. |
| Upload and finalize | V2 sends `job_id`, `attempt`, `lease_token`, `worker_id`, `object_key` and `media` both times. V1 media remains `width,height,fps,duration_seconds,file_size,sha256`. V2 adds `schema_version,template_version,snapshot_sha256,frames`. `size_bytes` becomes `file_size`. AG verifies the authorized object key, hash and cap; uses a fresh same-origin PUT grant with exact content length; and leaves signed URL expiry enforcement to Storage. The handler has no grant expiry field. A rejected or ambiguous PUT requires a fresh grant after inspection. MH hashes stored bytes before recording completion. |
| Recovery | The existing private journal retains the lease fence and now records the worker, version and digest domain. Structured logs omit lease tokens, signed URLs and answer content. Inspect with the original request ID recovers an active claim, closes a succeeded attempt, or cleans a lost attempt using its original fence. Three ambiguous V2 publication responses lead to a fenced, bounded job retry after inspection. Server retries keep the original ID and digest. A manual retry is a new child job and digest. A hard-crash lock still requires operator confirmation that the old process tree has stopped. |

## Digest evidence

The AG tests use byte-for-byte copies of the MH fixtures. WebCrypto over independently serialized sorted compact JSON matched both renderer digests, including Vietnamese text and V2's `1e-7` coordinate. A separate serialization of the V1 fixture using PostgreSQL's JSONB key order and separators reproduced its MH digest.

| Job | MH digest | Renderer digest |
| --- | --- | --- |
| V1 | `e9a23f6bd2d45acff0e0447c48dd105ada7ec54e9c11b7abf0ce88225102cbcb` | `dcb9149884591f4dd9b38826aff6d6f99626c97c2c578e86d74b3f0a83b561b5` |
| V2 | `5e1ba0f093fae14bb743dc89f3e67cc2e907240a84b052216407c499641d3aca` | `5e1ba0f093fae14bb743dc89f3e67cc2e907240a84b052216407c499641d3aca` |

V1 claims expose no MH digest. AG continues to use the renderer-domain digest for V1 provenance.

## Verification

| Command or run | Result |
| --- | --- |
| `node --test tests/marketing-v2.test.ts tests/marketing-agent.test.ts` | 35 passed. Includes fixture mutation rejection, exact capability and media envelopes, older Edge and mixed queue behavior, stale lease, pre-render replay, rejected grants, bounded upload retry, and recovery after lost upload/finalize acknowledgements. An initial new test used overlapping fixture paths; changing the renderer path to a sibling of fixture runtime storage resolved it. |
| `npm run typecheck` | Passed. AG has no lint or build script. |
| `npm run marketing_agent:smoke` | Passed. Two V1 fixture jobs finished sequentially. The smoke uses marker bytes and simulated storage. |
| `git -c core.safecrlf=false diff --check` and the staged equivalent | Passed. The pre-existing index and unrelated edits were preserved. |
| AG's `LocalMarketingRenderer.render` through YCI's normal `single-job-cli.ts` with the MH V2 fixture | Correctly returned `ASSET_NOT_FOUND`. The MH fixture has synthetic placeholder hashes and lacks deployed assets. |
| Temporary local TS harness via `node <temp>/render.mts <temp>`, running AG render/verify with the real YCI `executeJob` adapter | Passed with YCI's `v2-trusted-clips` synthetic job and V2 manifest. The harness used YCI's existing programmatic `approvedClipsRoot` input to point to the checkout's synthetic clips. AG checked the persisted input against the original frozen job. |
| `ffprobe -v error -count_frames -show_entries stream=codec_type,codec_name,pix_fmt,width,height,r_frame_rate,avg_frame_rate,nb_read_frames,duration:format=duration,size -of json <synthetic-mp4>` | 870 decoded frames, 1080×1920, H.264/yuv420p, 30/1 nominal and average FPS, AAC, 29.000000 s video/audio/container, 1,350,127 bytes. MP4 SHA-256 `83a18a4acc4fe9a712b13903987bca3a523f96a00d174d660ecfed2aa10ce65e`. FFprobe establishes technical media properties. Visual highlight and audible timing still require presentation checks. |

The final adapter rerun also passed with the same technical media properties, 1,344,460 bytes and SHA-256 `8caf6f97d9495c249ff1cec25b19460be7b3e0770385f6433f332146ed3f7a18`. The command runner blocked recursive deletion of the isolated `ag-blind-song-v2-6a952ffb-1bbc-43d3-9194-c35c98acefa2` directory under the Windows temp folder, so the synthetic evidence remains there.

## Local approved-asset acceptance

YCI's handoff describes a checkout-relative approved clip root. The current CLI calls the resolver whose default is `A:/CODING/data/blind_song/approved_clips`. The three YCI synthetic fixture files exist under the checkout-relative root and were absent from that shared CLI root. The installed CLI offers no clip-root argument. The programmatic override was used only for isolated verification. Before a real local run, verify the approved clip bytes and mappings in the CLI's actual root and resolve this deployment discrepancy with YCI. A local gateway, worker token, actual Storage permissions and authenticated Admin/download behavior remain unverified.

1. Choose the authorized local MH instance and verify its Edge and PostgreSQL target identities. In MH's local ledger, confirm `20261208162057` is present on that same instance. Request separate migration authorization if needed. Record the initial `create_enabled` and `claim_enabled` values and use a disposable local worker/runtime directory.
2. Verify approved clips against the frozen digests and song folder mappings, and verify any referenced optional artwork. If supplying a manifest, provision V2 challenge digests from the trusted workflow. Confirm installed Node, tsx, FFmpeg, FFprobe and the complete YCI checkout. Provision the scoped local worker token for the exact worker ID, following the Marketing Agent runbook.
3. Copy the ignored AG config for the isolated run. Set the marketing worker enabled and `blindSongV2: true`, and configure `edgeBaseUrl` with the verified local origin and `/functions/v1/marketing-worker/v1`. Use `node backend/cli.ts marketing_agent:preview --config <local-config.json>` for offline readiness. Use `--target local-test` for all marketing commands when the selected instance is the dedicated test target.
4. Under local authorization only, enable the MH gates within a cleanup scope. Create one fresh approved-asset V2 job through the authenticated MH Admin Marketing Studio and record its ID and preview. Run `node backend/cli.ts marketing_agent:run --config <local-config.json>`. Check matching job and attempt progress, one winning upload, successful finalization, and authenticated download. Inspect the downloaded MP4 for ordered options, hook styling, correct highlighting and audio/reveal boundaries. Verify the decoded 870-frame media and hashes. Do the equivalent with a real local V1 job using its 660-frame expectations.
5. In a finally step, restore the original local gate values and query them again through the verified local target. Preserve sanitized evidence and clean only owned test artifacts.

Release review still includes MH's historical QA documentation failures, 31 security controls requiring separate verification, the local ledger gap `20261208111500`, hosted parity, and unconfirmed legacy YCI frontend cleanup. The current task changed none of those release conditions.
