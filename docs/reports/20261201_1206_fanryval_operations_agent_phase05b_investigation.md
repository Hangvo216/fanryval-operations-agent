# Phase 05B investigation

Prepared 2026-12-01 12:06 America/New_York, before implementation.

## Verified sources

Read the Phase 05A investigation (1144), implementation report (1151), verification summary (1158), current `weekly_sync.py`, `supervisor_claim.py`, `sync_provenance.py`, README, claim/process tests and fixture in `A:/CODING/music-history-youtube-channel-import`. Read the agent's Phase 04 requirements/final assessment, configuration, workflow, persistence, process, CLI/server, scheduling and tests. Read current importer `weekly-import-plan.js` and agent `importer-worker.ts`.

Phase 05A's guard and durable claim now protect every supported supervisor launch. `--status-json` is read-only and advisory. `--launch-json` is synchronous, returns one JSON object on stdout, and sends human logs to stderr. Accepted responses usually contain execution ID, ISO week, invocation exit code, weekly status and recovery flag. Finalization failure intentionally has a smaller accepted response; pre-launch failure may omit rejection status. These exceptional shapes must remain blocked rather than being mistaken for successful completion.

`completed`/exit 0 describes an invocation, including a targeted batch. Only the existing importer verifier establishes full weekly completion: all ten batches, no failed channels, canonical checkpoint/latest provenance identity, journal completion, source hashes and immutable evidence rechecks. Do not reproduce those rules in the agent.

## Integration decisions

- Add a version 1 protocol/transport adapter; map actual supervisor states to advisory operational observations. Validate required fields, types and cross-field consistency; project allowlisted fields instead of exposing owner tokens/reasons/checkpoint payloads.
- Add read-only supervisor status CLI access. Leave operational launch hard disabled with no config/environment/HTTP activation switch. Exercise the same launch transport and workflow using synthetic injection only.
- Persist launch intent before dispatch using existing agent records. Release the existing agent record writer before awaiting the synchronous supervisor process. It is never a supervisor reservation. Persist final observations afterward. Concurrent launch exclusion continues to belong to the supervisor.
- Missing/malformed responses, timeout, signal termination, identity disagreement and persistence interruption retain an unknown hold. Never retry launch or infer acceptance from a status owner. Restart/refresh never clears an ambiguous hold, even if external status later becomes available.
- Verify a successful full result through the existing owning provenance worker and require its week/execution ID to match the accepted response. Recheck supervisor terminal identity before recording eligibility. Eligibility is an observation, never permission to import; planning/runtime remain disabled.
- Keep bounded diagnostic metadata (exit/signal, stream byte counts/digests and classified warning/error line counts), not raw potentially credential-bearing stderr. Existing supervisor logs and provenance remain owned by the supervisor.

## Risks, dependencies and architectural boundaries

The agent directory has no Git metadata. The sync checkout contains Phase 05A changes and unrelated staged fan-card work; it will remain read-only. No ancestor/repository AGENTS.md was found here. Task-specific no-commit instructions override the supplied general auto-commit rule. Tests require approval; static parsing/type checking may proceed first.

Accepted identity is unavailable until synchronous launch returns. An intermediate status observation cannot safely bind a pending attempt to that owner. A crash after dispatch therefore remains ambiguous and requires operator investigation. A timeout may leave descendants alive; killing a parent never authorizes recovery. No cancellation/process-tree recovery contract will be invented.

Status exposes only this week's checkpoint but may expose an earlier terminal claim; ready-for-claim and completed-week evidence must be represented separately. Status/verification are snapshots, not reservations or transactional authorization against future writers. Downstream owner validation must still run at use time.

No architectural conflict requires source expansion: Phase 05A's smaller error variants can be handled conservatively. Live launch/scheduling and authoritative import planning remain deferred. Windows/NTFS races will use temporary source mirrors with real supervisor code and synthetic child scripts, never operational data or live services. No new dependencies are needed.

## Verification plan

Prepare protocol, subprocess, workflow/restart, provenance/hash and actual competing-process tests. Copy current owner source into captured temporary directories; assert fixture markers before synthetic execution. Cover manual/agent and multiple-agent races, retained claims, partial weeks, malformed/versioned responses, timeout/signal/missing output, readonly status, mismatches and owner regression. First run TypeScript and Python syntax/static checks. Request approval before all automated execution. Report distinct counts without adding focused reruns to full-suite counts.
