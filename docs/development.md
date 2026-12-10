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

## `pnpm db:test`

`scripts/db-test.sh` is a Bash script, so on Windows run it from **Git Bash or WSL**. It needs
`psql` on `PATH` and `TEST_DATABASE_URL` pointing at a Postgres 16 with pgvector, for example:

```bash
docker run -d --rm --name axiom-dbtest -e POSTGRES_PASSWORD=postgres -p 5433:5432 pgvector/pgvector:pg16
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/postgres pnpm db:test
```

The checks are **stub-based**: `supabase/tests/supabase_stub.sql` stands in for Supabase's `auth`
schema and roles. Checks against a real Supabase stack arrive in Phase 2. CI runs this script on
every push and pull request.
