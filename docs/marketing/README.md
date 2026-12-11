# Marketing Agent local runbook

The optional Marketing Agent runs one job at a time through the YCI renderer CLI. It uses the existing worker slot, heartbeat and journal, plus the renderer's shared render slot. The current V1 path uses the database target and server-side Storage credential. V2 opt-in selects the scoped HTTP gateway.

## Local configuration

Preserve the existing ignored `agent.config.json`. Merge the `marketing` block from `agent.config.example.json`, set `enabled:true`, and use these values:

| Setting | Local value |
| --- | --- |
| contractVersion | `fanryval-marketing-worker-v1` |
| edgeBaseUrl (V2 opt-in) | `http://127.0.0.1:54321/functions/v1/marketing-worker/v1` |
| workerId | `desktop-marketing-1` (must match token scope) |
| pollSeconds | `15` |
| renderer.checkout | `A:/CODING/music-history-youtube-channel-import/marketing` |
| renderer.executable | Absolute installed Node 24.14+ executable (`(Get-Command node).Source`) |
| renderer.args | `["node_modules/tsx/dist/cli.mjs","renderer/single-job-cli.ts"]` |
| renderer.assetManifest | `A:/CODING/music-history-youtube-channel-import/marketing/contract/approved-assets.json` |
| renderer.ffprobe | `ffprobe` on PATH, or an absolute binary path |
| renderer.timeoutMs | `900000` |

FFmpeg/FFprobe and renderer dependencies must already be installed. Keep the existing trusted manifest and physical QA assets. The worker never invents asset approvals or runs owner provisioning.

The owner/operator provisions the local scoped credential in a private terminal:

```powershell
Set-Location A:\CODING\music-history
# This owner script refuses non-local Supabase URLs. Use the owner's local secret configuration.
node scripts/export-marketing-manifest.js --issue-worker desktop-marketing-1 --description "Local Marketing Agent"
```

Store its returned token securely and expose it as `MARKETING_WORKER_TOKEN` to the launching process. Do not paste it into chat, JSON, Git or command arguments. The worker never loads sibling secrets or accepts a service-role/secret key or JWT as its worker token.

## Commands

Blind Song V2 is opt-in. With the current V1 database-backed worker configuration, omit `blindSongV2` or leave it false to keep the existing database target and Storage credential. Reconcile any pending V1 journal with its original configuration before changing transports. To opt in on a controlled local worker, set `marketing.blindSongV2` to `true` and set `marketing.edgeBaseUrl` to the full Edge base shown above, using the verified local target's origin. Provision `MARKETING_WORKER_TOKEN` for the configured worker ID. This selects the scoped Edge worker path for both versions. It requires the separate worker token.

V2 uses the installed YCI CLI, its shared approved clip root and frozen SHA-256 bindings. Set `renderer.v2AssetManifest` only for a trusted schema 1 manifest with full **V2** challenge digests. `renderer.assetManifest` remains the V1 setting. Leave the MH create and claim gates disabled until local acceptance is authorized. The [V2 integration report](../reports/20261208_1658_ag_blind_song_v2_worker_integration_report.md) records staging requirements and verification scope.

Run from `A:\CODING\fanryval-operations-agent`:

```powershell
npm run marketing_agent:status   # persisted observations; no network
npm run marketing_agent:run      # reconcile or process at most one job
npm run marketing_agent:start    # foreground polling loop
npm run marketing_agent:stop     # another terminal: finish current attempt, then stop
```

To select a separate config: `node backend/cli.ts marketing_agent:run --config <absolute-config.json>`. Validate the target is the local URL before any live QA work, and have the owner queue fresh designated synthetic Guess Song and Artist Quiz jobs. The old exported frozen QA IDs are not live jobs. A stop request persists until `start` clears it. Ctrl+C/SIGTERM aborts active work and leaves ambiguous state for inspection.

With test authorization, `node --test tests/marketing-agent.test.ts` runs focused tests, `npm test` runs existing unit suites, and `npm run typecheck` checks TypeScript. No lint/build script exists. `npm run marketing_agent:smoke` is fixture-only: it writes marker bytes, not playable MP4s, and proves no live gateway behavior.

## Status, failures and recovery

Operational status/logs contain job ID, server attempt number, progress, heartbeat, timestamps, sanitized error code and observed queue counts. Unobserved queue counts remain null. Persisted status has `liveness:unverified`; it does not prove a process is alive.

Private runtime state is under `runtime/state/marketing_agent/`; logs are under `runtime/logs/marketing_agent/`. `journal.json` contains scoped lease credentials and frozen answers. Protect these directories with the trusted worker account's filesystem permissions. The renderer receives only job JSON, approved manifest and attempt paths. Successful/known-failed local attempts are cleaned after remote acknowledgement; ambiguous artifacts remain for reconciliation. Renderer diagnostic tails are private and bounded to 256 KiB per file.

After a graceful exit, run again with the same marketing configuration: the journal is inspected remotely before upload/finalize is repeated. Changing configuration while recovering fails closed with `MARKETING_RECOVERY_SCOPE_CHANGED`; restore it before reconciliation. A failed invocation can mean the owner requeued a retry; inspect remote state rather than assuming terminal failure.

A hard crash can leave the existing `worker.lock` or renderer `.render-slot.lock`. Never remove an unexplained lock by age or a dead parent PID. Confirm the whole process tree is quiescent and reconcile the remote attempt first. Remove only the confirmed abandoned local lock; preserve journal and attempt evidence. `PROCESS_ISOLATION_REQUIRED` / renderer `PROCESS_CLEANUP_FAILED` requires that manual investigation. No watchdog, orphan sweeper or new recovery engine is installed.
