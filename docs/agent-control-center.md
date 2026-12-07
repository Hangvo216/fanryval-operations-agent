# Agent Control Center

Run `npm run weekly_sync_agent:dashboard` from the agent checkout and open the loopback URL printed by the command. The overview opens on Production. Select **Local** or **Local Test** to read that environment’s history. **Details** opens the existing Weekly Sync checkpoint and weekly history page.

The overview refreshes every five minutes. **Refresh** rereads local runtime artifacts, including reports written by foreground CLI runs and watchers. Timestamps are shown in Eastern Time. **History** separates live executions, dry runs, tests, and fixtures. An active watcher may be idle between jobs. Stale heartbeats and unverified process ownership appear as **Unknown**. For Weekly Sync and Pulse, a recorded watcher identifies which environment the configured schedule covers. Weekly Sync uses its one-minute dispatch window, and Pulse allows one polling interval of grace.

**Launch** defaults to Local. Moving Master and Pulse default to dry run for **Run now**. Weekly Sync uses live mode and keeps CSV-selected test runs in the CLI. A production live launch or watcher requires explicit confirmation. The dashboard uses the existing database target resolver, configured checkouts, Pulse Drive service-account configuration, and the Marketing gateway’s separate scoped `MARKETING_WORKER_TOKEN`.

Moving Master resume and retry select checkpoints for the requested target. When recovering a specific production execution from the CLI, pass `--target production` with its execution ID.

Marketing supports local live execution, reconciliation through its existing workflow, and graceful watcher stop. `node backend/cli.ts marketing_agent:preview` checks local configuration, renderer files, and recovery markers without contacting the gateway, claiming work, rendering, or changing target data. The dashboard disables Marketing preview pending verification and leaves production disabled. Historical Marketing status without a verified target is excluded from environment health.

QA Muse Test appears under **Local** because it investigates the local music-history workspace rather than a database target. Its row reads the QA ledger and consolidated reports, shows the active run lock separately from health, and provides sanitized report and history views. Production and Local Test show it as unsupported. QA launch remains in the CLI because a run requires an explicit provider and investigation mode; the dashboard shows a copyable Codex investigation command.

Normalized records are stored under the configured log directory in `control_center/<agent>/<target>/<mode>/<kind>/<run-id>/`. Completed runs have a JSON report, Markdown summary, and sanitized error log. If a process exits before delivering its domain result, the run still has its own diagnostic entry. Original checkpoints, domain reports, and logs remain on disk. Private Marketing journals and raw subprocess output are outside the dashboard’s artifact interface.
