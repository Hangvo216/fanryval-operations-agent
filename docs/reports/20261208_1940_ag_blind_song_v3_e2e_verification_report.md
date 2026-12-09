# Blind Song V3 Local E2E Acceptance Report

December 8, 2026, 19:40 Eastern time

| Decision | Result |
| --- | --- |
| Local V3 approved-asset lifecycle | **GO** for the exercised V3 Blind Song path (`schema_version: 3`, `fanryval-marketing-guess-song-v3.0.0`) from authenticated Admin creation through AG one-shot CLI, YCI single-job CLI, private Storage upload/finalize, authenticated Admin download, and non-admin 403 denial. |
| Full local presentation acceptance | **NO-GO (pending human listening)** for perceptual audio judgment, plus **1 known presentation discrepancy** (MH `✓ Correct` reveal marker vs YCI filled `#65e7ca` highlight without marker; owner: MH / YCI presentation alignment). |
| Production / Release readiness | **NO-GO.** Local-only verification against `127.0.0.1:54321` / `54322`. No production credentials, migrations, deployments, commits, stages, pushes, or merges were performed. |

---

## 1. Preflight

| Criterion | Status | Evidence & Notes |
| --- | --- | --- |
| Contract & report review | **PASS** | Read AG `20261208_1815` report, MH `textLayers.js`, `MarketingStudioPreview.jsx`, `marketingFonts.css`, migration `20261208175046_blind_song_v3_text_layers.sql`, live `marketing-worker/handler.ts`, and YCI `RENDERER_HANDOFF.md` + `template-guess-song-v3.json`. |
| Local DB, Edge mount, Storage, migration | **PASS** | Verified `supabase_db_music-history` (`127.0.0.1:54322`), Kong (`127.0.0.1:54321`), Edge mount `/CODING/music-history/supabase/functions`, private bucket `marketing-videos` (`public=false`), and migration `20261208175046` applied. |
| Initial rollout flags & idle queue | **PASS** | Recorded initial `private.marketing_v2_rollout`: `create_enabled=false`, `claim_enabled=false`, `v3_create_enabled=false`, `v3_claim_enabled=false`. Active jobs: `0`. |
| Approved clips & artwork | **PASS** | Verified all 3 Hồ Quang Hiếu clips under `A:/CODING/data/blind_song/approved_clips/<song_id>/clip_02.mp3` and cutout `A:/CODING/music-history/public/fan-card-assets/ho-quang-hieu/cutout1.webp` (`60,632` bytes, SHA-256 `d9eded97b0425481e1c469d9073f0d47486de3f16ab456f40b81cebafe15b06d`) matched catalog hashes. |
| Bundled fonts & FFmpeg/FFprobe | **PASS** | Verified 27 `.woff2` files in MH `public/fonts` and YCI `marketing/public/fonts` with **0 hash mismatches**. `system-sans` falls back to `Arial, sans-serif`. FFmpeg 8.1 and FFprobe 8.1 verified. |
| Disposable worker & AG V3 preview | **PASS** | Disposable scoped worker token passed `/health` (HTTP 200, `queued=0, running=0`). `node backend/cli.ts marketing_agent:preview --config <isolated>` returned `state: "preview-ready"`, `pendingRecovery: false`, `workerLockPresent: false`. |

---

## 2. V3 Real UI, Render, Storage & Download

Designated V3 job ID: `a8c3657f-e5c5-484d-9c54-9f22d28c58bf`

| Criterion | Status | Evidence & Notes |
| --- | --- | --- |
| All 10 text layers & customization | **PASS** | Exercised `hook_artist` (Oswald 700, 48px, `#65e7ca`, `{0.1234, 0.0812}`), `hook_text` (Be Vietnam Pro 700, 72px, `#fff3c4`, `{0.5, 0.7855}`, long Vietnamese string), `round_label` (Inter 700, per-round positions), `round_difficulty` (Oswald 700, per-round positions), `round_prompt` (Be Vietnam Pro 600, long Vietnamese prompt, per-round positions), `round_options` (Inter 600, per-round positions), `round_countdown` (system-sans 800, per-round positions), `cta_primary` (`Chơi ngay`, Be Vietnam Pro 700, `{0.5, 0.34}`), `cta_game_label` (`Guess the Song`, Oswald 700, `{0.5, 0.54}`), `cta_brand_label` (`Trên FanRyval`, Inter 700, `{0.5, 0.72}`). |
| Draft persistence, 4-decimal coords, hook alias & digest | **PASS** | Browser reload preserved draft. Frozen snapshot `schema_version: 3`, `template_version: fanryval-marketing-guess-song-v3.0.0`, 4-decimal normalized coordinates, `hook_text.position === hook_position`, `hook_text.color === hook_color`, 4 ordered choices + correct index per round, canonical SHA-256 `bc0aa51f2c67332930c819151a1ef7369e48a3c9cb4251a2b0007e654de9c100` matched frozen DB snapshot and AG received input without mutation. |
| AG one-shot CLI & YCI single-job CLI | **PASS** | Completed in `76s` (`code: 0`, `status: succeeded`, `attempts: 1`). Transport trace confirmed HTTP 200 on `/claim`, `/heartbeat`, `/upload`, same-origin signed Storage `PUT`, and `/finalize`, with monotonic progress and 1 winning object. |
| Authenticated Admin download & non-admin denial | **PASS** | Admin `POST /functions/v1/marketing-download` returned HTTP 200 and signed Storage `GET` returned `1,559,089` bytes, SHA-256 `77da17e617bbf724b309e01a0514e6c30afc29f06e3f5fdd37b95047e1a47a60` matching MH `output_sha256` and `output_size_bytes`. Authenticated non-admin received **HTTP 403**. |
| Independent FFprobe technical media | **PASS** | `1080×1920`, `h264` (`yuv420p`, BT.709 `tv`), `30/1` fps, `870` decoded frames (`nb_read_frames`), `29.000000s` video and audio, `aac` stereo 48 kHz, `1,559,089` bytes (`<= 20 MiB`). |
| Audio identity & boundary waveform analysis | **PASS (automated) / NOT RUN (human listening)** | 8 kHz cross-correlation against approved clips: Round 1 `0.99783` (`0.0 ms`), Round 2 `0.99806` (`0.0 ms`), Round 3 `0.99680` (`0.0 ms`). Listening RMS `-6.91 / -13.30 / -7.96 dBFS`; first reveal frame `-69.37 / -41.88 / -35.85 dBFS`; hook `-67.33 dBFS`; CTA `-200.0 dBFS`. Human listening verdict required before full perceptual sign-off. |

---

## 3. Presentation Parity (Browser Preview vs Decoded Frames)

| Check | Status | Findings & Owner |
| --- | --- | --- |
| All 10 layers, fonts, weights, sizes, colors, Vietnamese glyphs | **PASS** | All 4 curated font families (`Oswald`, `Be Vietnam Pro`, `Inter`, `system-sans`), weights, colors, Vietnamese diacritics, and long-string wrapping rendered accurately across Hook (frames 0–119), Rounds 1–3 (120/330/540), Reveals (300/510/690), and CTA (750–869). |
| Per-round positioning & independent CTA positioning | **PASS** | Per-round position shifts visible across Rounds 1, 2, and 3; `Chơi ngay`, `Guess the Song`, and `Trên FanRyval` rendered at independent vertical coordinates without overlap. |
| Reveal marker discrepancy (`✓ Correct` vs highlight) | **FAIL (known discrepancy)** | MH `MarketingStudioPreview.jsx` appends `<span className="preview-correct-marker-1080">✓ Correct</span>` on revealed options, whereas YCI `GuessTheSongV3` renders the filled `#65e7ca` highlight without `✓ Correct`. **Owner: MH / YCI presentation alignment** (decide whether MH removes `✓ Correct` or YCI adds it). |
| Overlap & contrast observations | **PASS (documented)** | Deliberate overlap test (`round_options` placed at `{0.5, 0.18}` over `round_prompt`) was honored without silent clamping (`v3-preview-overlap.png`). On the clean V3 render, `#fff3c4` hook text slightly crosses the artist's white shirt collar on the right. **Recommendation (Owner: MH Studio):** optional non-blocking overlap/contrast warning in editor. |

---

## 4. Live Recovery Acceptance

| Test | Status | Evidence & Notes |
| --- | --- | --- |
| V3 controlled lease expiry & stale-worker fencing | **PASS** | Disposable V3 job `9277fa53-54e1-43e8-8554-a6cf68f00a6a` claimed on attempt 1, lease expired in local DB, reclaimed and completed by AG one-shot CLI on attempt 2 (`75s`, `status: succeeded`, `schema_version: 3`, immutable snapshot `3130cbac0f678271f25c65eeefedfd2a8a1b57214acdf16c58813b1aca2e3cd7`, 1 winning object). Stale heartbeat with attempt 1's lease token returned **HTTP 409** (fenced). |
| V2 transition recovery under mixed V2+V3 worker | **NOT RUN (blocked by pre-existing queued job)** | Claim picked up an earlier queued job (`853ab2ce-f6df-47ec-b738-2b21468a3ffd`) instead of the newly created disposable V2 job (`3ee3ecfb-87ac-48eb-b762-6622f3b9ad99`), tripping the strict job-ID assertion. Both were cancelled during cleanup. |
| Ambiguous upload/finalize live fault injection | **NOT RUN** | Covered by unit/simulated tests in `tests/marketing-v3.test.ts`; live local proxy fault injection was not executed in this run. |

---

## 5. Cleanup, Repository Status & Evidence Paths

- **Gates restored & verified:** `create_enabled=false`, `claim_enabled=false`, `v3_create_enabled=false`, `v3_claim_enabled=false`.
- **Queue & credentials:** `active_jobs=0`; disposable worker tokens revoked (`is_active=false`); temporary configs (`config-v3.json`, `config-v2v3.json`, `ag-transport.cjs`) removed; Vite and Chromium stopped.
- **Repository status:** MH and YCI remained read-only with no edits. AG source files and git index were untouched; only `runtime/blind-song-v3-20261208/` evidence and this report were added.
- **Evidence for operator review:**
  - Downloaded V3 MP4 (for human listening): `runtime/blind-song-v3-20261208/approved-v3.mp4`
  - Decoded 17-frame contact sheet: `runtime/blind-song-v3-20261208/v3-contact-sheet.png`
  - Browser previews: `runtime/blind-song-v3-20261208/v3-preview-{hook,round-1,reveal-1,round-2,reveal-2,round-3,reveal-3,cta,overlap}.png`
  - Frozen snapshot & worker traces: `runtime/blind-song-v3-20261208/frozen-v3.json`, `worker-v3.json`, `worker-v3-recovery.json`
  - FFprobe JSON & audio analysis: `runtime/blind-song-v3-20261208/ffprobe-v3.json`, `v3-audio-analysis.json`
