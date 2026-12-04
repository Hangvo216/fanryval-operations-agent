# Marketing Agent V1 integration

Canonical owner: `A:/CODING/music-history/docs/marketing/canonical-contract-v1.md` and `handoff-operations-agent.md`. Renderer interface: `A:/CODING/music-history-youtube-channel-import/marketing/contract/RENDERER_HANDOFF.md`. Protocol `fanryval-marketing-worker-v1`, schema 1, template `fanryval-marketing-v1.0.0`.

The worker consumes the existing gateway; it owns no database schema, queue, asset approval or rendering compositions. Sibling source repositories remain read-only. See the timestamped integration report in the repository root for actual verification evidence and remaining live blockers.

## Gateway

Local base: `http://127.0.0.1:54321/functions/v1/marketing-worker/v1`. Each operation is JSON POST with the scoped bearer credential and `X-Marketing-Contract`. All responses must match the canonical version. The agent consumes `health`, `claim`, `inspect`, `heartbeat`, `upload`, `finalize`, `fail` and `cleanup`.

The gateway issues the job UUID, attempt number, lease token and expiry. The worker uses those unchanged for fencing. The renderer's required attempt UUID is local correlation only: the canonical claim does not expose a database attempt UUID. It neither replaces the attempt number nor carries the lease token.

The object key matches the owner's SQL: `<job_id>/<attempt>-<first 24 hex of SHA256(raw UTF-8 lease token)>/video.mp4`.

1. Authorize upload with `{job_id,attempt,lease_token,worker_id,object_key,media}` at `/upload`.
2. Require `upload_mode:signed_storage_put`, matching key/hash and `max_bytes:20971520`.
3. For `already_uploaded`, skip PUT. Otherwise stream bytes directly to the returned signed Storage URL using PUT and only `content-type:video/mp4`, `x-upsert:false`. The worker bearer token is never sent to Storage. Redirects, another origin and a different bucket/object path are rejected.
4. Finalize with the current fence and canonical media fields only: `{width,height,fps,duration_seconds,file_size,sha256}`. Renderer `size_bytes` maps to `file_size`.

A timeout/lost response during upload or finalize leaves the existing journal. A subsequent invocation inspects the original claim request before repeating any action; active attempts use create-or-verify upload authorization. Remote success is acknowledged without rerendering. Lost attempts request the owner's scoped cleanup; no sweep service is added.

JSON requests have a 10-second deadline; signed PUT has a 120-second deadline. Heartbeats and lease expiry cancellation cover render, independent verification, PUT and finalize. Rendering failures use the existing server retry policy (three attempts, 15/30-second backoff). A lease loss prevents further upload/finalize; the gateway remains the authoritative fence.

## Renderer

Working directory: `A:/CODING/music-history-youtube-channel-import/marketing`. Node is spawned directly with an argument array and `shell:false`:

```powershell
node node_modules/tsx/dist/cli.mjs renderer/single-job-cli.ts `
  --input '<private frozen job.json>' `
  --asset-manifest '<trusted approved-assets.json>' `
  --workspace '<new attempt root>/<job_id>/<attempt_uuid>' `
  --attempt-id '<attempt_uuid>' --timeout-ms 900000
```

The adapter saves the frozen job without changing its values and checks the canonical UTF-8 hash. It accepts UTF-8 NDJSON, requires exit zero, exactly one correlated terminal success and identical persisted `result.json`. On recovery it uses the persisted result, never starts the renderer again in an existing workspace. It compares the renderer's frozen input/provenance hash with the claimed input.

One independent filesystem/hash/FFprobe pass checks contained `output.mp4`, positive size <=20,971,520 bytes, matching SHA-256, MP4, H.264, exact yuv420p, 1080x1920, 30 fps, 660 frames, video duration within one frame and container duration within 0.1 seconds of 22. Guess Song requires AAC; Artist Quiz requires silence. Returned media must agree with observed bytes/probe. Round-only audio timing, content clearance, layouts and compression retries stay renderer-owned.

Exit 2 represents invalid inputs/assets/media; exit 3 is render busy; exit 1 is runtime failure. Stable renderer codes map to existing worker failure codes. `PROCESS_CLEANUP_FAILED` holds for operator reconciliation. The renderer receives a minimal environment without worker/database credentials. Its own timeout runs before the outer process deadline; cancellation uses the existing process-tree helper. No second renderer lock or browser controller is introduced.

## Local integration gate

The trusted synthetic QA manifest's provisioned file SHA-256 is `a3a4a1c565cda88ea9f14a6fad03f0aff65da7818494505b42d3b53ba9e35044`. This is evidence for that local fixture, not a production allowlist. The owner exports `tmp/marketing-studio-qa/jobs/guess_song.json` and `artist_quiz.json` are offline inputs from rolled-back transactions; never claim/finalize their IDs as live jobs.

Live acceptance requires a scoped worker token and a fresh, explicitly designated local synthetic queue with one job of each type. Queue via the owner's Admin Marketing Studio or authenticated `admin_create_marketing_render_job` workflow, commit through that workflow, and record the new IDs. Never use direct database writes or fabricate approvals. Admin UI-to-download and three-repository E2E acceptance remain separate.
