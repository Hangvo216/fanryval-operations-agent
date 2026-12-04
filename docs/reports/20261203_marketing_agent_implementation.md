# Marketing Agent V1 implementation — 2026-12-03

Result: **BLOCKED — CROSS-REPOSITORY INTEGRATION**. Safe local implementation is complete against controlled fixtures. No real admin submission, renderer MP4, private storage upload, database claim, RLS policy, or authorized download was exercised.

## Delivered behavior

The dedicated deterministic agent claims one remote job at a time, validates the frozen renderer-compatible snapshot, heartbeats a fenced lease, invokes the observed single-job renderer CLI with literal arguments and isolated UUID workspace, verifies checksum/media, uploads privately through the proposed scoped worker gateway, and finalizes only with the winning fence. It does not run the local Builder/FIFO queue, use an LLM, copy music assets, or implement video composition.

The persisted journal covers lost claim acknowledgements, renderer completion, interrupted uploads, finalization acknowledgements, and failure acknowledgements. Recovery inspects authoritative remote state and refuses changed configuration scopes. Uploads are create-or-verify at attempt-specific object keys. Expired claims cannot publish a newer attempt. Bounded retries use the remote queue (three attempts; 15/30-second backoff); invalid assets/content fail explicitly. Process-tree uncertainty retains the local slot; stale locks require operator recovery after verifying quiescence.

Configuration defaults to disabled and contains no secrets. Worker identity comes only from `MARKETING_WORKER_TOKEN`, with no privileged credential fallback. No changes were made to the ignored local configuration. Operational status preserves unknown observations as null and states that persisted status does not prove liveness.

## Changed files

| Files | Purpose |
| --- | --- |
| `backend/marketing-agent.ts` | Single-slot workflow, journal/recovery, heartbeat/deadline, retry, cleanup, status/stop/watch. |
| `backend/marketing-contract.ts` | Strict frozen job and claim validation, protocol/template versions, media types, object keys and retry/error policies. |
| `backend/marketing-control.ts` | Scoped authenticated HTTP worker adapter, fenced operations, bounded responses, redirect rejection, streaming upload. |
| `backend/marketing-process.ts` | Renderer CLI/result adapter, minimal environment, timeout/tree termination, contained files, hashing and independent ffprobe checks. |
| `backend/marketing-settings.ts` | Optional marketing configuration and local path validation. |
| `backend/config.ts`, `backend/cli.ts` | Existing configuration/CLI integration and storage overlap protection. |
| `agent.config.example.json`, `package.json`, `tsconfig.json`, `README.md` | Disabled example, commands, smoke script typechecking and documentation entry. |
| `tests/marketing-agent.test.ts`, `tests/fixtures/marketing-fixture.ts` | Focused tests and executable fake queue/renderer/storage fixtures. |
| `scripts/marketing-smoke.ts` | Two sequential format workflows using temporary local marker artifacts. |
| `docs/marketing/README.md`, `integration-handoff.md`, `fixtures/*.json` | Runbook, lifecycle/failure tables, exact proposed gateway and observed renderer interface, versioned examples. |

The original untracked task prompt was preserved. No commit, push, deployment, migration execution, production access, or sibling-repository edits were performed. Renderer files were observed changing concurrently in the sibling checkout; those changes are not attributed to this task.

## Authorized verification

The user explicitly approved local verification after being asked. Final checks after implementation changes:

| Command | Result / limits |
| --- | --- |
| `npm run typecheck` | Passed, including backend, tests and smoke script. |
| `node --test tests/marketing-agent.test.ts` | Focused cases passed; final full suite contains 24 marketing cases. |
| `npm test` | 92/92 tests passed (24 new marketing cases and 68 existing cases). Existing integration tests used their isolated owner fixtures; no production operation was requested. |
| `npm run marketing_agent:smoke` | Passed: `succeeded`, `succeeded`, `idle`; two fake renders and fake finalized objects; peak concurrency 1. Marker bytes are not playable MP4s. |
| `git diff --check` | Passed. Git printed normal LF/CRLF conversion notices. |

Coverage includes controlled atomic/idempotent claims, overlapping workers, duplicate polls, both formats, retry timing/exhaustion, permanent/malformed assets, offline queue preservation, process timeout, heartbeat/lease loss, stale attempts, restart, interrupted upload and finalization, orphan cleanup isolation, progress monotonicity, changed recovery scope, strict inputs/paths/checksums, both formats' ffprobe metadata rules, exact renderer CLI argument/result normalization and completed-workspace reuse. A loopback HTTP contract server exercises the actual client, authorization/version headers, fencing metadata and streamed bytes. All eight HTTP operations are tested for unauthorized rejection.

These fixtures are evidence for local orchestration and transport behavior only. They do not prove transaction isolation, authorization/RLS/grants, storage privacy, large upload capacity, real Remotion/ffprobe execution, visual parity, or user-facing integration in the owning repositories. No browser/Playwright flow was changed or exercised.

## Dependencies and assumptions

1. `music-history` must adopt a canonical versioned contract and supply the scoped worker gateway/identity, atomic claims, lease fencing, retry policy, idempotent inspect/finalize/fail, verified private uploads and safe cleanup. The proposed HTTP calls are documented, not existing endpoints. Its UI, job schema, RLS/grants, storage policies and time-limited authorized downloads are owner responsibilities.
2. The in-progress renderer adapter was inspected read-only and the consumer matches its observed input, template version, four CLI arguments, UUID workspace ownership and nested result shape. Its owner must confirm the final handoff and real-render acceptance. No renderer code was executed in that checkout by this task.
3. Approved production-to-local identity/version/checksum/rights mappings do not come from the agent. The renderer needs an operator-provisioned asset/content manifest. Sample fixture IDs/hashes are synthetic and cannot resolve real content.
4. Every local worker uses the same state directory and the renderer's shared exclusive render slot. Crash recovery requires verifying the whole render process tree before releasing either persistent lock. No unattended scheduler or service was installed.
5. The proposed upload gateway must support expected media size/time and enforce create-or-verify semantics. If its hosting needs resumable upload grants, coordinate a new canonical contract version across all three handoffs before integration. This worker does not silently adopt unrestricted Storage credentials.

Next acceptance belongs to an explicitly authorized local integration across the three owners: submit both formats as an authorized admin; real sequential rendering and ffprobe; scoped private upload/finalize/download; invalid asset; offline/restart; stale attempt; standalone renderer and public app regression checks. The exact operations and setup are in [the integration handoff](../marketing/integration-handoff.md).
