# FanRyval Operations Agent — Phase 04: Standalone local automation

## Objective
Build a standalone local Operations Agent that coordinates the existing weekly YouTube synchronization and CSV import pipelines. Deliver a practical deterministic V1, not a distributed workflow platform. Phase 05 AI intelligence is out of scope.

## Starting point and required reading
Read the Phase 01–03 reports, especially `20261130_1834_fanryval_operations_agent_phase03c_api_smoke_report.md`, current weekly sync documentation, the current importer/approval/ledger documentation, and the actual source entry points. Confirm the current worktrees and contracts before implementing. Phase 03 is V1 locally API-verified using synthetic data and a narrowly scoped test configuration; normal mutation remains disabled. Do not interpret the smoke as production readiness or copy its temporary enablement mechanism into the agent.

Existing repositories:
- `music-history-youtube-channel-import`: weekly synchronization, backup, resume, CSV generation and completion manifest.
- `music-history` (current development checkout `A:/CODING/music-history-codex`, branch `codex/ai-agent`): CSV preparation, manifest validation, weekly plan, human approval, guarded artist execution, and local import ledger.
- Proposed new standalone local repository: `fanryval-operations-agent`. Verify its intended location and whether it already exists before creating anything; do not overwrite an existing directory. No remote repository creation or GitHub actions.

## Agreed architecture
- Node.js + TypeScript backend, React + Vite dashboard, local JSON state, CLI/subprocess integration, Windows Task Scheduler for eventual weekly triggers. Reuse installed tooling where practical; report any required installation before proceeding if authorization is missing.
- Local-first, single operator, single host. Bind web services to loopback by default; protect privileged local actions from cross-origin requests and never expose secrets to the dashboard or logs.
- The agent owns orchestration and its own run summaries only. The sync repository owns sync/checkpoints/manifests; the importer owns validated plans, approvals, import history and database mutations. Do not copy or reimplement either repository's business logic or maintain competing authoritative ledgers.
- One human approval per weekly plan; no per-artist approval. Use the existing bound approval contract and expiry/revocation behavior. Do not simulate approval, set force flags, or bypass the existing terminal review mechanism. If a browser approval interface cannot safely reuse that mechanism, launch the existing trusted local CLI review and display its result; propose any necessary source-side bridge separately.
- One database transaction per artist. Preserve the existing manual Admin CSV import and song review workflows. No new database tables or import engine.
- Normal guarded database execution stays disabled until separately authorized. A blocked or disabled execution is not a successful import.

## Implementation sequence

### 04A — Repository foundation and configuration
Create a minimal standalone project with backend, frontend and concise README. Provide explicit configuration for both checkout paths, supported command entry points, local state/log location, and optional scheduling. Validate paths and commands; use argument arrays rather than shell-interpolated commands. Do not store credentials in source, local run JSON, command logs or frontend state. Keep secrets in the existing trusted runtime mechanism. Provide a simple configuration/preflight/status command and document startup on Windows.

### 04B — Weekly orchestration
Implement a single-run workflow with a persistent local run ID, ISO week, timestamps, status, stage results, and links to existing manifest/plan/ledger artifacts:
1. Invoke the existing weekly sync supervisor (including its existing backup, retries and checkpoint behavior). Use only documented flags; preserve manual sync commands. Never start a second concurrent sync.
2. Validate successful completion through the existing manifest and importer provenance contracts, not exit code alone. Stop if incomplete, invalid or missing.
3. Invoke the existing importer preparation/preview workflow and obtain a sealed weekly plan. Handle zero-change weeks using its existing no-op behavior. Never mark an offline snapshot as authoritative executable evidence.
4. Pause at awaiting human review. Display the exact plan and its status. Resume only after a valid existing approval is confirmed for that plan and target.
5. Invoke the existing guarded artist execution entry point only if its normal runtime policy permits it. If no supported callable entry point exists or mutation is disabled, show an explicit blocked status and report the minimal integration gap. Do not enable execution or edit the other repositories without separate approval.
6. Summarize actual importer ledger results, failures, pending song review candidates and completion status. Do not count staged candidates as published songs.

For V1, persist simple orchestration state, prevent overlapping agent runs, and reuse existing checkpoint behavior. On process restart inspect authoritative artifacts; do not automatically resend an interrupted/unknown import. Log failures, stop on uncertain execution and leave investigation to the operator. No replacement-plan recovery, rollback-proof protocol, exactly-once guarantees or cross-host coordination.

### 04C — Local dashboard and controls
Build a simple responsive dashboard showing current/last weekly run, pipeline stages, counts sourced from actual artifacts, approval status, recent history and readable sanitized logs. Provide manual start, refresh/status and a safe stop request where supported. A stop request must not imply cancellation or rollback of an in-flight mutation. Show disabled/blocked/unknown states accurately. Keep UI polling simple; no WebSocket/event-bus infrastructure needed. Do not fabricate data when artifacts are missing.

### 04D — Weekly review interface
Display the existing import plan's summary, per-artist breakdown, warnings, and exact plan identity. Provide the trusted local review flow described above, with explicit operator confirmation and no approval bypass. Display expiration, revocation, no-op acknowledgement and execution-disabled status. Approval must not automatically publish songs or override the separate activation boundary.

### 04E — Scheduling and verification
Provide an optional Windows Task Scheduler-compatible entry point and documented setup instructions; do not register a task or pick a weekly day/time without explicit operator approval. Scheduling starts sync and planning, never auto-approves. Do not require the dashboard to be open for an already configured scheduled run. Prevent scheduled/manual overlap. Validate the deterministic workflow using temporary synthetic artifacts and fixture subprocesses; test sync failure, missing/invalid manifest, successful plan, no-op, approval wait/expiry, execution disabled, duplicate starts, uncertain interruption, restart and summary accuracy. Use targeted unit/integration checks rather than a broad new test infrastructure.

## Boundaries and stop conditions
- Work locally in the new agent project. Inspect the two existing repositories read-only and do not change them without separate approval. If a missing CLI/interface blocks a stage, report the exact proposed change and stop that integration path; continue independent work where useful.
- No real weekly sync, real CSV import, hosted/production access, database configuration changes, new migrations or activation without separate authorization. Do not print local gateway keys, tokens or credentials. Do not register schedules without approval.
- No GitHub modifications, staging, commits, pushes, branch changes, resets or cleanup of pre-existing work. Preserve the Phase 03 worktree and evidence. Do not assume its current implementation is committed.
- No AI, cloud infrastructure, Docker requirement for the agent itself, queues, extra database, or complex recovery mechanisms.
- Existing security baseline drift, migration provenance outside the verified local target, production HTTPS/Auth/gateway configuration and deferred browser verification remain release considerations; do not silently claim they passed. The prior local gateway key disclosure is a separate owner security decision; do not repeat or rotate the key in this task.

## Acceptance and report
Deliver the project, README with setup/configuration/commands and a timestamp-prefixed Phase 04 implementation report. Work through 04A–04E incrementally, keeping each stage usable; distinguish implemented, fixture-verified, blocked and deferred capabilities. Include exact paths, commands, test results, actual integration contract findings, any decisions made, remaining blockers and next recommended action. Demonstrate a local synthetic workflow from trigger to review and accurate disabled-execution state; do not claim a completed real import from mocks. If a stage requires additional permission, report it rather than improvising or expanding scope.

Prioritize a usable local workflow over comprehensive infrastructure. Reuse existing capabilities and keep the implementation small.
