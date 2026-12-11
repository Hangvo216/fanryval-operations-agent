# AG Blind Song V3 text customization integration report

December 8, 2026, Eastern time

| Scope | Status |
| --- | --- |
| Operations Agent V3 implementation | Implemented. `blindSongV3` defaults off (`false`). TypeScript, 41 scoped tests, and `git diff --check` passed. |
| Real YCI V3 installation preflight | Passed (`LocalMarketingRenderer.verifyV3Installation()` verified CLI entrypoint, V3 template contract, 27 bundled WOFF2 fonts, FFmpeg/FFprobe, and `A:/CODING/data/blind_song/approved_clips`). |
| Synthetic V3 media verification | Independent FFprobe on YCI's synthetic V3 MP4 verified 870 decoded frames, 1080×1920, H.264/`yuv420p`, 30/1 fps, AAC, 29.000000 s. Edge and recovery tests used simulated responses. |
| Local V3 approved-asset E2E | **GO (with prerequisites)**. Ready for the next-phase authenticated local E2E run once local MH gates (`v3_create_enabled`, `v3_claim_enabled`) and approved clips are prepared. |
| Production / Release readiness | **NO-GO / No release readiness claim.** Production untouched. No Git commits, pushes, merges, deployments, or rollout gate changes were performed; pre-existing working-tree changes and staged index were preserved. |

## Baseline revisions and preflight hashes

- **AG (`A:/CODING/fanryval-operations-agent`)**: `main` at `b13b9ba` (pre-existing working-tree changes and staged index preserved).
- **MH (`A:/CODING/music-history`)**: `4ee08134` (read-only).
  - `src/marketing/contract/textLayers.js` — `e8c607585ce2c3bd31b9c1cac4cb2370de26fe817ca5624051a1c4352c2e862c`
  - `src/marketing/contract/blindSongDraft.js` — `5e21f7b5fc41c1ff22b7d797f621c5edbf1aec37278c769fb881a104525d40e7`
  - `supabase/migrations/20261208175046_blind_song_v3_text_layers.sql` — `cbfde308dd89461ed1fb243b6a0a94e018b33e7081689c56fbb081286c57481d`
  - `supabase/functions/marketing-worker/handler.ts` — `39ceeb528ad70d889dfa6536615cd0dabf5628d09e2a77ef464f6b7be34e2b60`
- **YCI (`A:/CODING/music-history-youtube-channel-import`)**: `master` at `52c7ecf` (read-only).
  - `marketing/contract/RENDERER_HANDOFF.md` — `3472d620124b0d6e4181ef9107d269aca2b001bb00f1d92b61a2ebfb7175290a`
  - `marketing/contract/template-guess-song-v3.json` — `2e9326297a2d8213d1c2f284c856ca3f874389e5519b7312a5aefcc6c63ab129`
  - `marketing/contract/examples/guess-song-v2.input.json` — `0cbb20db1481dd2dea4f4f7c884ce0f70dd81102ac2bdf44284296181b3cc646`
  - `marketing/contract/examples/guess-song-v3.input.json` — `34d16fa03d7255089fa9a1d39181fa0b4febcf24cf484f93732e6e2e8384f28d`
  - `marketing/renderer/job-contract.ts` — `85f6efc83a1de34406a3349d43cf26c1d2d4f0eeb3fa12a1799a6301d9e624b7`
  - `marketing/renderer/single-job-cli.ts` — `5b8a81b3ac27f13678f3a8eb0a46a9475f1cd05d72bbe77e437561afd20b3722`
  - `marketing/public/fonts/*.woff2` — 27 files confirmed present.

## Scoped files changed (AG only)

- `backend/marketing-contract.ts` — Added `V3_TEMPLATE`, `V3_CAPABILITY`, `WorkerCapability`, `CURATED_FONTS`, `REQUIRED_V3_FONT_FILES` (27 files), `TEXT_LAYER_SPECS` (all 10 layers), `FrozenJob` V3 union, `ClaimMedia` and `RenderResult` schema 3 support, strict `validateTextLayers` (without mutating frozen input), and `validateClaimJob` V3 `snapshot_sha256` verification.
- `backend/marketing-settings.ts` — Added optional `blindSongV3?: boolean` (defaults off) and required `edgeBaseUrl` whenever `blindSongV2` or `blindSongV3` is enabled.
- `agent.config.example.json` — Added `"blindSongV3": false` alongside `"blindSongV2": false`.
- `backend/marketing-edge.ts` — Extended `HttpMarketingControl` to advertise exact capability pairs (`V2_CAPABILITY`, `V3_CAPABILITY`, or both) and include `worker_id` on V2/V3 `finalize` requests.
- `backend/marketing-process.ts` — Added `LocalMarketingRenderer.verifyV3Installation()` (checks V2 prerequisites + `template-guess-song-v3.json`, `GuessTheSongV3`, `job-contract.ts` V3 import, and all 27 non-empty `.woff2` files in `public/fonts/`), extended `resultFile`, `render`, `verify`, and `validateMediaProbe` for schema 3.
- `backend/marketing-agent.ts` — Extended `capabilitiesOf`, `edgeControl`, `previewMarketing`, `mediaOf`, `JobIdentity` (`mh-renderer-v3`), version dispatch guard (never downgrades V3 to V2), and bounded 3-failure uncertain-publication recovery for V3.
- `tests/fixtures/marketing-fixture.ts` — Included `snapshot_sha256` on simulated V3 claims.
- `tests/marketing-v3.test.ts` — Added focused V3 test suite covering canonical digests, all invalid layer/version/mutation cases, 27-font preflight failures, mixed V2/V3 capabilities, upload/finalize payloads, lease loss, ambiguous publication recovery, and 870-frame FFprobe validation.

## Contract mapping

| Boundary | V3 implementation |
| --- | --- |
| Capability negotiation | Opt-in `marketing.blindSongV3` (default `false`) requires `marketing.edgeBaseUrl` and `MARKETING_WORKER_TOKEN`. Advertises exact `{schema_version: 3, template_version: "fanryval-marketing-guess-song-v3.0.0"}` alongside V2 when both are enabled. Preflight verifies YCI V3 template, 27 local WOFF2 fonts, FFmpeg/FFprobe, and `A:/CODING/data/blind_song/approved_clips`. |
| Frozen job & `text_layers` | Requires `schema_version: 3`, `template_version: fanryval-marketing-guess-song-v3.0.0`, `video_type: guess_song`, 1080×1920, 30 fps, 870 frames, 29 s, timing 120/210/[30,30,60]/120, and all 10 exact `text_layers` keys (`hook_artist`, `hook_text`, `round_label`, `round_difficulty`, `round_prompt`, `round_options`, `round_countdown`, `cta_primary`, `cta_game_label`, `cta_brand_label`). Enforces strict per-layer keys, curated font IDs/weights/sizes, 6-digit hex colors, `[0, 1]` coordinates, editability/text limits, and `hook_text` color/position alias matching without mutating the frozen input. |
| Canonical SHA-256 | UTF-16 key sort, compact UTF-8, preserved arrays, unescaped Vietnamese text. Verified independently against YCI V2 (`af85dd87294013bdabfebb470970ac9a3e31e72b8132a01c688901c0e038f0bc`) and V3 (`52d6becc985c0274314771020620a06fc38d08535c1dd9b201fccbb26a7cb557`) fixtures. |
| Upload, finalize & recovery | Sends `schema_version: 3`, `template_version`, `snapshot_sha256`, `frames: 870`, `worker_id`, and `object_key` on both `upload` and `finalize`. Preserves same-origin PUT grant checks, journal identity (`mh-renderer-v3`), lease fencing, and bounded 3-attempt ambiguous publication recovery. |

## Verification results

| Command | Result |
| --- | --- |
| `npm run typecheck` | Passed (0 errors). |
| `node --test tests/marketing-v3.test.ts tests/marketing-v2.test.ts tests/marketing-agent.test.ts` | Passed (41/41 tests; simulated Edge/storage responses). |
| `git -c core.safecrlf=false diff --check` | Passed (0 whitespace/conflict issues). |
| `LocalMarketingRenderer.verifyV3Installation()` against `A:/CODING/music-history-youtube-channel-import/marketing` | Passed (`REAL_YCI_VERIFY_V3=OK`). |
| Independent `ffprobe -v error -count_frames ...` on YCI synthetic V3 MP4 (`974,863` bytes, SHA-256 `6678c6f9cd98761b8d745a4ca11938fa3af65df99106128c77efd10366cc7a1e`) | Verified `1080×1920`, `h264`, `yuv420p`, `30/1` fps, `870` decoded frames (`nb_read_frames`), `29.000000` s video/audio/container, `aac` audio. |

## Follow-up observations (not fixed in AG)

1. **Reveal marker mismatch (MH vs YCI)**: MH preview (`src/admin/MarketingStudioPreview.jsx`) appends a `✓ Correct` marker on the revealed option, whereas YCI renders the filled `#65e7ca` highlight without the marker. Owner: MH / YCI presentation alignment.
2. **Custom `round_options` overlap**: Placing `round_options` near the top/middle while leaving `round_prompt` at its default (`null`) can overlap in rendered frames because YCI honors custom coordinates without silent clamping. Owner: MH Studio (optional editor overlap warning).
3. **Hook coordinate precision policy**: V2 SQL (`20261208175046_blind_song_v3_text_layers.sql` lines 444–456) preserves full `double precision` for V2 `hook_position` (e.g., `1e-7`), whereas V3 (`private.marketing_v3_normalize_position` and `textLayers.js` `COORDINATE_PRECISION = 4`) rounds V3 coordinates to 4 decimal places. AG and YCI compare `hook_text.position` against `hook_position` at 4-decimal precision without mutating the frozen input before hashing.

## Local V3 approved-asset E2E prerequisites (**GO** for next phase)

1. Confirm local MH database has migration `20261208175046_blind_song_v3_text_layers.sql` applied and record initial `private.marketing_v2_rollout` values (`create_enabled`, `claim_enabled`, `v3_create_enabled`, `v3_claim_enabled`).
2. Verify approved clip files and SHA-256 digests exist under `A:/CODING/data/blind_song/approved_clips/<song_id>/clip_*.mp3`.
3. Configure an isolated local AG config with `marketing.enabled: true`, `marketing.blindSongV2: true`, `marketing.blindSongV3: true`, `marketing.edgeBaseUrl` pointing to local `/functions/v1/marketing-worker/v1`, and `MARKETING_WORKER_TOKEN` for the registered worker ID.
4. Under local authorization, temporarily enable `v3_create_enabled` and `v3_claim_enabled` (restoring them in a `finally` step), create an authenticated V3 job in MH Admin Marketing Studio, run AG claim -> YCI render -> private Storage upload/finalize -> authenticated Admin download, and verify non-admin denial, all 10 text layers, Vietnamese fonts, audio timing, and V3/V2 lease recovery.
