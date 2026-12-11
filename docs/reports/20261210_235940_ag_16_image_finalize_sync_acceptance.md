# AG local 16-image Finalize & Sync acceptance

December 10, 2026, completed at 23:59:40 ET · Batch `70b5178d-b817-41df-a6b9-c692b9d2b582`

**GO.** AG recovered the original MH journal and the actual YCI bridge imported all 16 events into an isolated restore. The active workflow then imported and physically applied all 16 decisions, published the five Keep WebPs to the configured MH worktree, and removed all 16 temporary Storage objects after receipt verification. The AG checkpoint and MH batch are both `cleaned`.

| Acceptance stage | Decision | Evidence |
| --- | --- | --- |
| Decision retrieval | **GO** | Scoped MH `journal` returned all 16 exact asset UUID/hash pairs and 16 original events. AG verified the seal and matched all event IDs, revisions, reviewers, timestamps, reasons, notes, and lineage against the protected MH snapshot. Decisions were 5 Keep and 11 Reject. |
| Isolated YCI import validation | **GO** | Bridge dry-run, apply, and readback passed for 16 of 16 assets. The isolated workspace's path-bound manifest was independently exported with the same upload seal and source identities. The isolated receipt stayed in the recovery area. |
| Active import and physical apply | **GO** | 16 imported, 16 complete moves, zero pending pilot reviews. The registry's durable event mappings and all organized WebP hashes matched the active evidence. Historical asset and review rows outside the pilot matched the preflight digest. |
| Local publish | **GO** | Five exact new Keep paths. All 1,628 pre-existing MH path/hash pairs matched the baseline, and the final inventory contained 1,633 files. No Reject was published. |
| Cleanup | **GO** | The workflow persisted and independently read back both active receipt digests before requesting cleanup. All 16 batch objects were removed. An independent Storage metadata read found zero remaining batch keys and the same unrelated key inventory. |

## Target, pause, and recovery

AG ran against `local` through `backend/database-target.ts` and its scoped worker credential. MH gateway and DB were `127.0.0.1:54321` and `127.0.0.1:54322`. The publication directory was `A:/CODING/music-history-codex/public/fan-card-assets`. The active YCI schema-6 registry was `A:/CODING/music-history-youtube-channel-import/fan-card-assets/metadata/image_registry.sqlite`. The [MH gate closure](/A:/CODING/music-history-codex/docs/fan-card-review/20261210_2351_active_review_cutout_gate_closure.md) supplies the active-runtime authorization, signed URL and cleanup evidence. The broader security baseline was outside this run.

During recovery the AG batch lock blocked competing AG operations, a PostgreSQL row lock blocked competing MH writes to the real batch, and YCI's workspace maintenance lock fenced the registry backup. YCI's standard import/apply locks controlled the active mutations. No Review Cutout tab settings changed. The AG and YCI locks were absent on completion.

The fresh YCI backup contained the registry, 16 staged WebPs and three metadata files. The isolated restore matched the active SQLite logical dump, preserved the preflight historical row digest, and matched all copied file hashes. For MH, the live protected-state digest and all 16 downloaded private WebPs matched the existing verified backup. The network-isolated restore was restarted and independently read back for this attempt. It matched all 16 items, original review events, WebPs, and reviewer provenance links. The container was stopped after verification.

The seal request completed in MH while the lock handoff check stopped locally. AG recovered from the durable sealed state by retrieving the saved journal through the scoped API, without resealing or reopening the batch. In addition to checking its seal and status, AG compared every journal event to the verified pre-seal MH snapshot before attempting the isolated import.

## Publication evidence

| New path relative to the local MH asset directory | SHA-256 |
| --- | --- |
| `bao-anh/cutout9.webp` | `6970473be08356bdf5b52f474b8e4f212a110ac216fd66c9fd1cd61064147edf` |
| `cam-ly/cutout6.webp` | `e14465660936af05ebf711107abdb296f5f293dfceba7005ec25787e170d31df` |
| `dang-khoi/cutout5.webp` | `a757983a25f901895564d2aae807c0554841eb984b8e4424342ef80be2abbc50` |
| `duong-ngoc-thai/cutout4.webp` | `8002b90318c7ef4a9149d609f78429f1c14266bbf3d64df70bd00c3b2581c0a2` |
| `ha-van/cutout6.webp` | `9d92bdb08f06c6493dd69a982fbf4b168d021725068a20dd122f0ab56a362f1a` |

The final YCI status reported 2,066 active assets, 1,059 Keep, 1,007 Reject and zero pending reviews. A pre-existing missing historical asset remains recorded separately. SQLite integrity and foreign-key checks passed. The 2,050 historical reviewed assets and their reviews were preserved.

## Digests and execution record

| Evidence | SHA-256 |
| --- | --- |
| Upload manifest | `b5d0007c7aef664c46bc8a5b9331cbc77a2a1017a84b93b99306082706f6bcf2` |
| Active local manifest | `d25ce840f255658db805b48890b171e2eb3302038a12fca82f383b1faf1112dc` |
| MH inspection | `42dbcfc56586269b94d8837a85fcaeae998f08f7e2e61419d7e4a1d256589aed` |
| MH protected backup and restore | `c5ab3def3a669761ea1b5ba835845f4e45fa37da4d2bff65c56cac8fb5e014aa` |
| Fresh YCI registry backup | `6d363f5be8ef8d1d5b27ee776254dcae02254ca65632ab52a613b35b209ba948` |
| YCI historical row digest, before and after | `f9510fc4c4e84ee666bde8251d7e7156cc61300baf289a290a08a93841781eca` |
| Original sealed journal | `3b1b3ed54298a67e739e9596b9e1f3202e5e4ac6552450e19fd7586664a9ab8b` |
| Isolated import evidence | `94992c8e529462873a9fe59b02ec5e280e7a469a4323e91327d96197df9a28ae` |
| Active MH import receipt | `d782e0941073cd000ec5373d9690fc15efd66fa11de4d550975112278dd46834` |
| Active MH publish receipt | `949806d4107d3a32841631cc91d7ff4e98a523922b7bd91cbaad5050cf201f00` |

Run from the AG checkout. These task-local entry points used the existing AG worker client, YCI bridge and AG `runFanCard` finalize implementation. The finalize invocation added a pre-acknowledgment check of active SQLite event mappings and actual organized and published bytes, and a pre-cleanup readback of MH receipt hashes and exact object keys.

```powershell
node --env-file=runtime/state/fan_card_asset_agent/local-worker.env runtime/state/fan_card_asset_agent/resume-70b5178d/prepare.mjs
node --env-file=runtime/state/fan_card_asset_agent/local-worker.env runtime/state/fan_card_asset_agent/resume-70b5178d/retrieve.mjs
node runtime/state/fan_card_asset_agent/resume-70b5178d/isolated.mjs
node --env-file=runtime/state/fan_card_asset_agent/local-worker.env runtime/state/fan_card_asset_agent/resume-70b5178d/finalize.mjs
py -3 -m scripts.image_registry.cli --workspace fan-card-assets status
```

The final command ran from the YCI checkout. The private AG batch archive contains the original journal response, durable import/move/publish evidence, and acknowledged receipts. Backup, isolated validation and verification artifacts are in the ignored AG `resume-70b5178d` runtime directory. No migration, commit, push or production operation ran.
