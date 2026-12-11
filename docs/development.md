# Development notes

## Requirements

- Node 24 (`.nvmrc`) and pnpm 12 (`packageManager` in `package.json`).
- Copy `.env.example` to `.env` at the repo root and to `apps/api/.env` / `apps/web/.env.local` as needed.

## Building the web app

`apps/web` validates its `NEXT_PUBLIC_*` variables at build time and fails fast if any is missing.
For a local build without a configured `.env.local`, pass placeholders (PowerShell):

```powershell
$env:NEXT_PUBLIC_SUPABASE_URL="http://127.0.0.1:54321"; $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="x"; $env:NEXT_PUBLIC_API_URL="http://localhost:4000"; pnpm build
```

## Database connections

There is **one Supabase project** so far, and its session pooler allows about 15 connections.
Production will use a separate project (Phase 7), so that local workers never pick up production
jobs.

Each process opens at most `DB_POOL_MAX` connections. Unset, the API uses 3 (it only adds jobs) and
the worker 4, so one full copy of the app uses up to 7. Setting it in `apps/api/.env` applies to
both processes.

## The ingestion worker

`pnpm dev` starts it next to the API; `pnpm --filter @axiom/api start:worker` runs the built one. It
handles two documents at a time, and at most two of one user's. Follow a document in the log by
its `versionId`: `ingestion stage` (parsing, embedding), then `version ready`, or `ingestion failed`
with a code. `docs/architecture.md` section 5 lists which failures are retried.

On start it asks OpenAI for its model list, and exits with code 1 if OpenAI rejects the key (401), so
a bad key fails the deploy instead of the documents. If OpenAI cannot be reached, it logs a warning
and starts anyway: jobs are retried.

Every worker on one Supabase project takes jobs from the same queues. Stop the local one before
`pnpm test:integration`, which expects its jobs to stay queued.

## Memory

The API needs a Railway service with **at least 1 GB of memory**. Checking a PDF means parsing it,
and a hostile 19 MB file (as many tiny objects as fit) took the process to about 720 MB. The API
therefore checks at most two PDFs at a time (`infrastructure/pdf.ts`); two such files at once peaked
at about 820 MB and four at about 1,280 MB (measured on Windows, Node 24). Don't raise that limit
without more memory.

## `pnpm db:test`

`scripts/db-test.sh` is a Bash script, so on Windows run it from **Git Bash or WSL**. It needs
`psql` on `PATH` and `TEST_DATABASE_URL` pointing at a Postgres 16 with pgvector, for example:

```bash
docker run -d --rm --name axiom-dbtest -e POSTGRES_PASSWORD=postgres -p 5433:5432 pgvector/pgvector:pg16
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/postgres pnpm db:test
```

The checks are **stub-based**: `supabase/tests/supabase_stub.sql` stands in for Supabase's `auth`
schema and roles. Like a new Supabase project, the stub grants no table privileges by default, so a
missing `grant` fails here. CI runs this script on every push and pull request.

## `pnpm test:integration`

Runs `apps/api/src/**/*.integration.ts` against the real Supabase project in `apps/api/.env`. It
creates two throwaway users (`axiom-test-<uuid>@example.com`), proves user B cannot see or change
user A's rows or call `activate_document_version`, and deletes both users afterwards. Not run in CI
(it needs the service-role key).

## Auth

Email verification is disabled for the evaluation build because Supabase's built-in mailer only
reaches team addresses; production would use custom SMTP and re-enable it. Signup signs the user in
immediately. The minimum password length (8) is set in Supabase Auth and checked in the signup form.
