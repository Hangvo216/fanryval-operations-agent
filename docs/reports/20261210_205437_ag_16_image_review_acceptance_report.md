# AG real Fan Card batch acceptance

December 10, 2026 ET

**NO-GO.** Preflight stopped before sealing batch `70b5178d-b817-41df-a6b9-c692b9d2b582`. MH has all 16 final human decisions. The active local Edge runtime differs from the reviewed MH checkout, and the reviewed reports do not establish acceptance of that active runtime for this real batch.

## Target and source

| Component | Observed |
| --- | --- |
| AG | `A:/CODING/fanryval-operations-agent` at `84631905b25a6fce50959409373642a1b4f7b235`, with working-tree changes. Current `backend/fan-card-asset-agent.ts` SHA-256 `69119917cfceb32be816038fe1bc73c4425cc5ee2f8306a87e85427f5814463b`. Node `v24.14.1`. |
| MH | Configured worktree `A:/CODING/music-history-codex` at `29a81cebf092bf06cebe5add47ab32a0d64e191f`, with working-tree changes. The parallel `music-history` main checkout at `482d0398` is outside the configured publication path. |
| YCI | `A:/CODING/music-history-youtube-channel-import` at `876fabbffa77178e007b8578005f0138e4e70e8e`, with working-tree changes. Current bridge SHA-256 `46ff793d37f385ea94d02a3d96d72c1ec203dc14d93729b1ce15da96e856eec1`. Python `3.11.9` via `C:/Windows/py.exe -3`. |
| Runtime and workspace | AG `local`, API `http://127.0.0.1:54321`, PostgreSQL `127.0.0.1:54322`, MH review UI configured for `http://127.0.0.1:5174/admin/review-cutout`, Edge Runtime `v1.77.4`, PostgreSQL container tag `17.6.1.127`. A scoped local worker credential successfully read the archived batch. |
| Local files | YCI workspace `A:/CODING/music-history-youtube-channel-import/fan-card-assets`, registry `metadata/image_registry.sqlite`, source `staging/review-v2`. MH publication root `A:/CODING/music-history-codex/public/fan-card-assets`. |

### Blocking checks

- The local Edge router points to `/tmp/review-cutout-functions`. Its live Review Cutout `handler.ts` has SHA-256 `1500f7031e0de575b607120fd7def4e392a51ace0260c3fe31d7eb3c5f62f8b0` versus `8f6a17fb1343c292f7cfc91a6bb12ee1599153940fd4f6ec3b3b0547773bef6d` in the current MH source. Live `index.ts` and `contract.ts` match the checkout. The deployed worker directory lacks `inspectionWire.ts`, which the reviewed handler imports. Both MH migrations `20261210162346` and `20261210193102` are in the active ledger, and this batch has inspection seal `42dbcfc56586269b94d8837a85fcaeae998f08f7e2e61419d7e4a1d256589aed`. The feature gate therefore remains open despite successful v1 status readback.
- The AG implementation report and MH implementation, parity and inspection reports cover fixture verification and leave active-workstation acceptance outstanding. The archived real-batch upload readback establishes 16 verified images and an open review queue. It supplies no acceptance of the active finalization runtime.
- Separately, MH `node scripts/security-baseline.js check` exited 1 with source drift and 31 controls requiring separate verification. Direct catalog readback confirmed a private 8 MiB review bucket, service-only worker RPC, authenticated-only reviewer RPCs and no anonymous EXECUTE on those three RPCs. These limited checks leave the broader drift and current active-runtime behavior unverified.

## Batch and historical reconciliation

| Measure | Count |
| --- | ---: |
| Verified uploads | 16 |
| Keep / Reject | 5 / 11 |
| Pending / Skip / unavailable in scoped queue and Storage metadata readback | 0 / 0 / 0 |
| MH review events / Skip events / Undo events | 16 / 0 / 0 |
| Revision discrepancies / assignment events / assigned items | 0 / 0 / 0 |
| Imported / physically applied | 0 / 0 |
| Newly published / already-published identical among the five Keep folders | 0 / 0 |
| Temporary Storage objects removed / remaining | 0 / 16 |

The exact UUID and SHA-256 set matched the AG manifest, MH queue and YCI pilot inventory. All 16 staged WebPs matched their SHA-256 hashes. MH showed one effective event per asset, item and event revisions of 1, and an existing authenticated reviewer record for each event. Reviewer UUIDs and note text are omitted from this report. Full reasons, notes and lineage were not exported because sealing was blocked. Storage readback checked verified timestamps and exact object-key presence. It did not download the current private objects.

YCI registry schema is 6. SQLite integrity returned `ok` and no foreign-key violations. All tables and the logical dump match the post-pilot snapshot, including historical review rows. Logical dump SHA-256 is `81b2b35d67e5b7462a8ad22c233870fa1cbae835c7c9cdd3ef3ff57276823da6`. All 2,050 historical WebPs matched the registry hashes. Historical active decisions remain 1,054 Keep and 996 Reject. The 16 pilot items remain pending **in YCI** because the MH decisions have not been imported.

The five Keep artist keys each matched one exact MH catalog slug. YCI's current number allocator and append guard found five vacant destinations and no mixed-name or case collision for those folders. The MH inventory covered 1,628 files and has SHA-256 `bc247c853d74b5ae6827ec983f3edc59efb1ad1ef402277c3e1914adda36cae5` over the sorted compact JSON array of relative path and file SHA-256 pairs. The supported `review-apply` and `publish` dry runs require a durable import, so this preflight used the read-only allocator and append guard without creating an import. A fresh backup and isolated restore were deferred at the runtime blocker. The pilot's prior backup and restore are historical evidence only. No maintenance lock was present at readback. Exclusive access must be coordinated before an authorized retry.

Each YCI file is still in `staging/review-v2/<first two hex digits>/<SHA-256>.webp`. There are no final organized YCI paths. MH paths below are relative to the configured publication root.

| Asset UUID | Artist | MH decision | Reviewer event time (UTC) | WebP SHA-256 | MH destination |
| --- | --- | --- | --- | --- | --- |
| `49280f6b-0549-4c4d-8e86-8704e8f102e0` | du-uyen | Reject | `2026-12-11T01:25:31.362Z` | `609087067c9963eed586ded43ec5dd9945a610a4538fb97d10efe206609cc4ea` | N/A |
| `68a53a55-a467-4e09-8086-d06f71dbe3cb` | bigdaddy | Reject | `2026-12-11T01:25:40.366Z` | `b3757ef8fb17786e0d12ef869392f1bfe4a42c1891c91d671fdcf16a2988c4b9` | N/A |
| `85f9ec27-d95a-45d4-83b2-14c1308228e4` | dang-khoi | Keep | `2026-12-11T01:27:07.618Z` | `a757983a25f901895564d2aae807c0554841eb984b8e4424342ef80be2abbc50` | `dang-khoi/cutout5.webp` (projected) |
| `8ff686f1-4fca-418d-9407-cc1e550499b9` | datkaa | Reject | `2026-12-11T01:27:15.035Z` | `7a9b386a98be66137550254225bb4c4261106a90913a85d7945f6c5727d75ca8` | N/A |
| `9620938e-4687-4cb3-ab47-56f65b08b7ad` | giao-linh | Reject | `2026-12-11T01:27:27.199Z` | `cdc820aeed370425ce7d397d136200d094d6ddb3e9d456b6442c01de5a1969a2` | N/A |
| `a7224848-ea90-47ff-ac46-8b4efb640f5d` | da-lab | Reject | `2026-12-11T01:27:43.514Z` | `1272f3b09b7c90cf9f9d816ddae170090207c99ecc791bee801ed74afe43d6c9` | N/A |
| `a7b1d64d-bdbf-4cd6-b9a2-b3796e99c559` | hieuthuhai | Reject | `2026-12-11T01:28:57.033Z` | `d8cc7d0a215afe17083bb12d33a9d0df24fab1ada1735dd6dd003c91cc36a933` | N/A |
| `b6cb64ae-36c5-4029-b75a-e9a4e8fa7f23` | duong-ngoc-thai | Keep | `2026-12-11T01:29:00.815Z` | `8002b90318c7ef4a9149d609f78429f1c14266bbf3d64df70bd00c3b2581c0a2` | `duong-ngoc-thai/cutout4.webp` (projected) |
| `ba2d3ddd-5062-4eaf-9330-fac64dbc4a83` | doan-trang | Reject | `2026-12-11T01:29:16.382Z` | `7e5859ae5469603e786b3633b5433e75857d636f77898776e56fe80571d73cb2` | N/A |
| `c685022c-6085-4f27-98af-f238439ec03b` | duong-hong-loan | Reject | `2026-12-11T01:29:25.325Z` | `b49f9898248a04261a4c71814212f7a734c1600e8fefb54f8cf33aea1e467e01` | N/A |
| `d9deb03c-bb92-4692-a9dc-aeb85b9fabce` | cam-ly | Keep | `2026-12-11T01:29:27.713Z` | `e14465660936af05ebf711107abdb296f5f293dfceba7005ec25787e170d31df` | `cam-ly/cutout6.webp` (projected) |
| `eb4a30ec-6a9a-44fc-a2c4-9ee03628712b` | ha-van | Keep | `2026-12-11T01:29:40.557Z` | `9d92bdb08f06c6493dd69a982fbf4b168d021725068a20dd122f0ab56a362f1a` | `ha-van/cutout6.webp` (projected) |
| `f45cd44b-fbe9-44f9-b3cb-579e16980013` | ha-an-huy | Reject | `2026-12-11T01:29:50.971Z` | `c500fa91e2cff188ff01c554e15cfce73245e6faf982d52ad22f800a5fa6a4de` | N/A |
| `f901d95b-dfee-452d-b754-df0bed0d3f06` | anh-tho | Reject | `2026-12-11T01:30:32.102Z` | `ae31f82f71d9adf7b01ce70e2675ea9d316f46a19b4b18b0fde18cbbe48c46ab` | N/A |
| `f9f4521d-af7b-4da2-ba39-520535642c35` | bao-anh | Keep | `2026-12-11T01:30:37.347Z` | `6970473be08356bdf5b52f474b8e4f212a110ac216fd66c9fd1cd61064147edf` | `bao-anh/cutout9.webp` (projected) |
| `fb9996c6-fd67-479c-bdb6-edbdbc5aa3b7` | ha-le | Reject | `2026-12-11T01:30:47.961Z` | `fe76b3d80a9973f41ebf5f2960b2e16c98acd70825528c99a4a4afe85419db94` | N/A |

## Digests, commands and checkpoint

- Verified the archived local manifest with YCI's current manifest validator. Upload manifest seal `b5d0007c7aef664c46bc8a5b9331cbc77a2a1017a84b93b99306082706f6bcf2`. Local manifest seal `d25ce840f255658db805b48890b171e2eb3302038a12fca82f383b1faf1112dc`.
- AG `node --env-file=runtime/state/fan_card_asset_agent/local-worker.env backend/cli.ts fan_card_asset_agent:status --target local --batch-id 70b5178d-b817-41df-a6b9-c692b9d2b582` exited 0. Both MH status and the AG checkpoint are `open`. Journal, import and publish digests are null. AG has the manifest and 16 upload receipts under its existing batch archive.
- YCI `py -3 -m scripts.fan_card_review_bridge review-status --workspace fan-card-assets --batch-id 70b5178d-b817-41df-a6b9-c692b9d2b582` exited 2 with `Batch must be imported before apply or publish`. That agrees with MH and the unchanged SQLite table hashes. There is no partial import to resume.
- YCI `py -3 -m scripts.image_registry.cli --workspace fan-card-assets integrity-check` and `py -3 -m scripts.image_registry.cli --workspace fan-card-assets status` returned schema and registry evidence. The additional read-only Python inspection opened SQLite with `mode=ro`, rehashed the archived pilot's tables and files, and invoked the existing `validate_manifest`, `next_number` and `check_mh_append` helpers.
- Local PostgreSQL audit used `docker exec -i supabase_db_music-history psql -U postgres -d postgres -X -qAt -v ON_ERROR_STOP=1` with `BEGIN READ ONLY`. It read the scoped batch, linked effective events, authenticated reviewer existence, assignments and Storage keys, plus migration ledger, artist mapping and RPC grants. The audit did not invoke mutation RPCs.
- Live source comparison used `docker exec supabase_edge_runtime_music-history sh -c 'sha256sum /tmp/review-cutout-functions/review-cutout/index.ts /tmp/review-cutout-functions/review-cutout/handler.ts /tmp/review-cutout-functions/review-cutout/contract.ts'` and `Get-FileHash` on the corresponding checkout files. MH source inventory check ran in the configured MH worktree. No test suite or migration ran.

## Safe recovery

Reconcile the active Edge snapshot with the reviewed source and establish active-local acceptance for the scoped worker, journal and cleanup gates. Resolve or document the disposition of security drift material to this batch. Repeat the read-only status and publication preflight, then take and verify the fresh isolated backup under the existing exclusive-access procedure. Once those gates pass, use the same UUID for the documented AG finalization with the existing scoped credential.

```powershell
node --env-file=runtime/state/fan_card_asset_agent/local-worker.env backend/cli.ts fan_card_asset_agent:finalize --target local --batch-id 70b5178d-b817-41df-a6b9-c692b9d2b582
```

This command was not executed. The batch remains open and all 16 temporary objects remain. Defer YCI rate-limit remediation and keep the four rate-limited sources and 1,597 unattempted sources on hold pending this acceptance. No production access, source change, commit or push occurred.
