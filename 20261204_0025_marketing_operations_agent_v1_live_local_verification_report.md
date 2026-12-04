# Marketing Studio V1 — live local verification

Recorded: 2026-12-04, America/New_York. Resumed from `20261203_2351_marketing_operations_agent_v1_integration_report.md`.

**IMPLEMENTED — OPERATIONS AGENT LOCAL INTEGRATION VERIFIED — READY FOR THREE-REPOSITORY E2E ACCEPTANCE.**

Both fresh designated synthetic QA jobs completed the real local claim → render → signed Storage PUT → finalize workflow on attempt 1. Independent owner readback confirmed `succeeded` for both. The owner's existing authorized download workflow returned both MP4s, and downloaded byte counts/SHA-256 checksums matched the finalized records. No implementation fixes were required.

## Prerequisites confirmed

- Target: `http://127.0.0.1:54321/functions/v1/marketing-worker/v1`; protocol `fanryval-marketing-worker-v1`; worker `desktop-marketing-1`.
- The scoped credential was available in the agent's existing Git-ignored `.env`. It was loaded into the launch environment without printing its value, placing it in arguments, or changing secret files. No service-role key was used by the worker.
- Authenticated worker health initially reported exactly two queued jobs and zero running. The owner's authenticated admin listing independently confirmed both were cleared `Lam Hạ (Local QA Synthetic)` jobs, preset `side-fade`, with attempt counts zero and no unrelated queued jobs. Both were created at approximately 00:07:51 Eastern on December 4.
- Designated fresh IDs: Guess Song `b8465c1f-017f-4121-b14e-63d9c2d1232e`; Artist Quiz `243bc372-3df6-45d2-b135-f43f5391308a`.
- Neither rolled-back offline snapshot ID (`211eec2f-3cf6-4fcd-956d-caaa264f9e08`, `dacc1afb-3c0e-4390-9920-29c51df6bf51`) was processed.
- Initial `npm run marketing_agent:status` reported not-started with no worker lock or stop request. After Guess Song finished, an owner readback confirmed Artist Quiz was the only remaining queued job before the second launch.

## Executed runs and finalized outputs

`npm run marketing_agent:run` was executed once per designated job, sequentially. Both commands exited zero; no retries or recovery runs were needed. The accepted renderer CLI and worker's existing independent media validation ran as part of those live jobs. No offline renderer tests or acceptance matrices were repeated.

| Type | Fresh job ID | Attempt | Final owner state | MP4 bytes | Container duration | Worker command duration |
| --- | --- | ---: | --- | ---: | ---: | ---: |
| Guess Song | b8465c1f-017f-4121-b14e-63d9c2d1232e | 1 | succeeded | 1,635,437 | 22.058667 s | 55.605 s |
| Artist Quiz | 243bc372-3df6-45d2-b135-f43f5391308a | 1 | succeeded | 1,508,628 | 22 s | 57.168 s |

Final SHA-256 checksums:

- Guess Song: `5b79b868401f5e57a3406c08691d6636d1901edb0fc1b092f1565e2339f97388`.
- Artist Quiz: `44fa0547bd644be8c91d60970b6780788e93197052a228cdb080d2914170878e`.

The worker independently verified each MP4 before upload with its existing filesystem/hash/FFprobe path: positive size below 20 MiB, contained output path, matching result and SHA-256, H.264/exact yuv420p, 1080×1920, 30 FPS, 660 frames, canonical video/container timing, AAC for Guess Song and no audio for Artist Quiz. Both used renderer version `fanryval-marketing-v1.0.0`. Owner finalized media records agree on size, checksum, dimensions, FPS and container duration; last error codes are null.

## Transport and lease evidence

A passive Node diagnostics subscriber recorded only operation, HTTP method/status and observation time for this verification. It did not alter requests or record headers, bodies, tokens, object URLs or query strings. This is an ignored local evidence helper, not a worker feature or validation layer.

| Operation | Guess Song (Eastern) | Artist Quiz (Eastern) | Result |
| --- | --- | --- | --- |
| Authenticated claim | 00:23:29.148 | 00:24:37.281 | POST 200 |
| Lease heartbeat | Six acknowledged calls through 00:24:19.766 | Six acknowledged calls through 00:25:28.074 | Every POST 200 |
| Signed upload authorization | 00:24:24.395 | 00:25:34.078 | POST 200 |
| Direct signed Storage upload | 00:24:24.452 | 00:25:34.116 | PUT 200 |
| Fenced finalize | 00:24:24.600 | 00:25:34.331 | POST 200 |
| Independent owner completion timestamp | 00:24:24.588445 | 00:25:34.325256 | succeeded |

The presence of a successful direct PUT for each job confirms the real upload path was exercised rather than relying solely on an already-uploaded object. Finalization returned before worker success, and independent owner reads showed each job assigned to `desktop-marketing-1` with attempt count 1.

Final authenticated worker health reports zero queued and zero running. Final `npm run marketing_agent:status` reports succeeded/complete at 100%, no error, no lock and no stop request. Its persisted queueHealth is the time-stamped pre-claim observation; current queue emptiness was verified separately through health and owner readback. No foreground poller or service remains running.

## Authorized retrieval verified

Using the existing local admin account and public client key from the owner's local development configuration, verification called the existing `marketing-download` Edge Function separately for each completed job. Each authorized response supplied a private signed URL, which was consumed only in memory and never printed or written. The returned URLs targeted the same loopback origin. Both downloads returned HTTP 200.

For each downloaded MP4, its actual byte count and SHA-256 matched both the download authorization metadata and the independent owner finalized record. Thus authorized owner retrieval is verified for both videos; this check is not pending. This exercised the existing authenticated backend download workflow, not a browser-driven Admin UI acceptance run.

## Commands, configuration and evidence

The existing implementation and configuration were reused. Node's `--env-file=.env` option loaded the existing scoped token before invoking npm, so npm's worker child inherited it without exposing a value on the command line. A preliminary attempt to put `--env-file` in `NODE_OPTIONS` was rejected by Node before starting any worker; using the launch option resolved that invocation issue. It did not create an extra claim or require a source fix.

Executed command sequence: initial `npm run marketing_agent:status`, first `npm run marketing_agent:run`, owner state/queue readback, second `npm run marketing_agent:run`, final owner readback and authorized downloads, final authenticated health and `npm run marketing_agent:status`. Read-only status observations were also made during the runs. `git diff --check` passed. No unit/typecheck/offline render suites were rerun because no implementation code changed.

Ignored local evidence is preserved under `runtime/marketing-live-20261204_0022/`:

- `transport.jsonl`: sanitized operation/status/timing evidence for both real worker runs.
- `owner-readback.json`: first completion and the remaining designated queued job.
- `owner-final.json`: both finalized records and both verified download results.
- `final-health.json`: final authenticated queue counts.
- `guess_song-b8465c1f-017f-4121-b14e-63d9c2d1232e.mp4` and `artist_quiz-243bc372-3df6-45d2-b135-f43f5391308a.mp4`: bytes retrieved through authorized downloads.
- `observe.mjs` and `owner-check.mjs`: local verification helpers. Neither contains credentials or signed URLs. The owner-check helper uses authenticated owner RPCs/downloads; it does not issue direct database mutations.

Existing sanitized worker lifecycle events remain in `runtime/logs/marketing_agent/events.jsonl`. Successful attempt workspaces/journals were cleaned by the existing worker after acknowledgement; downloaded copies preserve the delivered videos. Existing trusted QA assets, offline evidence and unrelated uncommitted work were preserved.

## Remaining scope and blockers

There are no remaining blockers for the requested live local Operations Agent verification. The next phase is the separately scoped three-repository browser acceptance from Admin UI job submission through completed video download and playback. This report verifies synthetic local content only and does not establish commercial-media or production readiness.

This task created this report and ignored verification artifacts only. It added no worker locks, services, validation layers or production infrastructure. No implementation source files or sibling source files were edited; no migrations, direct database mutation shortcuts, credential issuance, unrelated jobs, production access, commits, pushes or GitHub modifications were performed. The download workflow's normal authorization audit events are part of the existing owner workflow.
