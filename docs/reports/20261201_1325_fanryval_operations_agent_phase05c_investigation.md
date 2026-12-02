# Phase 05C investigation

Prepared 2026-12-01 13:25 America/New_York, before implementation.

## Current ownership and evidence

The requested application is `A:/CODING/fanryval-operations-agent`, outside the prompt's sync checkout. It has no Git metadata. The importer owner is `A:/CODING/music-history-codex`; its current Git status is clean. The sync checkout has existing staged fan-card additions, Phase 05A changes and other work; preserve its index and all files. No Git initialization, staging, commit or push is authorized.

Read the Phase 04 requirements, 04B report/final assessment, Phase 03B/03C references, Phase 05A investigation and Phase 05B investigation/implementation report; inspected current supervisor, workflow, records, process guards, server/dashboard, review and tests. Current source supersedes historical assertions that no bridge exists.

`scripts/lib/weekly-import-plan.js` SHA-256 is `6ebe02c3851d8c6484d121d2ce7d8eacffc0b7c7af8f0f3bf05fbece8130e0d2`. It exports async `buildWeeklyPlan({sourceRoot, manifestPath, context, target, snapshot, runId})`, returning `{plan, staging, markdown}`. Its imports are preparation, CSV utilities and pure import contracts; it has no database client or network call. It reads explicit source files and calls its own `verifyWeeklyInputs` before preparation and `revalidate` afterward. The verifier owns ten-batch completeness, manifest/checkpoint/execution/journal consistency, provenance chaining and exact source hashes. Do not clone these rules.

The planner creates schema 1 `weekly-song-import-plan`, canonical `planIdentity`, provenance/target/request/preview identities, per-artist effects/counters, staging bytes and Markdown. It always sets `liveExecutionEnabled:false`. Nonempty plans explicitly have unverified offline target evidence and activation blockers; snapshots are not authoritative database proof. Empty weeks have a supported no-work outcome. Invalid preparation, overlapping files and unsupported artist capacity fail the entire plan. Counters include inspected input rows, queued-new, updated-songs, updated-pending and unchanged effects; removals are not supported. Do not label candidates as published songs or fabricate removal counts.

The review CLI wraps planning in canonical `import_history` and `withHistory`; its default action writes owner history. `import-local-store.js` provides sealed plans, staged bytes, Markdown, ledger, global writer exclusion, duplicate/overlap policy and exclusive creation. `weekly-import-approval.js` binds local review to exact plan/target/preview identity and a 24-hour receipt; `approveWeeklyPlan` requires exact `REVIEW <identity>`. Runtime mutation remains separately hard disabled.

## Integration decisions and scope conflict

Invoking the CLI against operational data would violate this task. Use exported owner functions only in explicitly injected, marker-guarded temporary fixture trees, including an isolated copy of importer source and its canonical history. Normal planning/review factories reject before dispatch; provide no activation config/environment flag or HTTP planning/review route. No modification to either owning repository is needed. The reusable function contract is safe for this isolated scope; operational planning and executable target proof remain deferred, not bypassed.

Preserve ownership: the owner store persists complete plans/staging/review and owns duplicate policy and approvals. The agent stores intent, immutable identity/hash references and sanitized review summaries in existing run records. It does not create a competing import ledger or supervisor. Fixture approval uses the same owner review function with injected confirmation, never a dashboard approval substitute. Rejection is an agent review disposition and cannot release owner work reservations.

Require fresh owner verification plus a released matching full supervisor terminal/checkpoint immediately before dispatch, after planning and at review/refresh. Compare week, execution, provenance and manifest hashes with saved evidence. Intent must be durable before asynchronous dispatch; release the agent writer during subprocess work. One planning identity per run; duplicate/concurrent requests reuse or reject, never overwrite/retry an uncertain operation. Pending intent after restart becomes an unknown hold. Source/planner input changes invalidate summaries and review use. Exact plan and content hashes bind review.

Dashboard adds an allowlisted provisional-plan panel and exact per-effect inspection; no operational planning/review buttons. Saved summaries are historical observations until explicit refresh; all execution/scheduling/recovery controls stay disabled.

## Verification plan

Prepare contract, provenance/tamper, concurrency, restart, persistence, review binding, malformed transport/timeout and dashboard tests. Use isolated copies of the actual planner/store/approval modules and synthetic manifests/journals/CSVs; retain owner source hashes. Reuse the full agent suite for Phase 05B regressions and request existing isolated Python supervisor regressions for Phase 05A. Static syntax, typecheck and build are authorized first. Automated tests require a new approval for this task; previous phase approvals do not apply. No tests or live operations have run in this phase.

Limitations: single trusted host/local filesystem; observations are not reservations against independent source writers. Fixture receipts are local review only and never runtime approval. Owner permissions use native PowerShell ACL inspection on Windows. No production readiness or next-phase activation is claimed.
