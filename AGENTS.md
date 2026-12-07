# Operations agent instructions

## Supabase database targets

Use `backend/database-target.ts` to resolve `local-test`, `local`, and `production` database URLs for every database-backed agent. Reuse the configured `music-history` checkout's `.env.local` and `.env.production.local` plus the documented environment overrides. Do not add agent-specific database credentials or infer a Supabase HTTP API key from a PostgreSQL URL. An HTTP-only workflow must state its separate API credential requirement explicitly.

## Database migrations

Do not execute or apply database migrations on any database without an explicit request for that task. Creating, editing, reviewing, and statically checking migration files is allowed.

## Tests

Ask for confirmation before running tests.

## Commits

After implementing a feature, commit only its intended files. Preserve unrelated working-tree changes.
