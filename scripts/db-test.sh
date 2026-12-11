#!/usr/bin/env bash
# Stub-based SQL invariant checks: runs the migration on plain Postgres + pgvector
# with supabase_stub.sql standing in for Supabase's auth schema and roles.
# The stub grants nothing by default, so missing privileges fail here too.
# Checks against the real Supabase project: pnpm test:integration.
set -euo pipefail

: "${TEST_DATABASE_URL:?TEST_DATABASE_URL must be set (see .env.example)}"

cd "$(dirname "$0")/.."
EXPECTED=33

files=(-f supabase/tests/supabase_stub.sql)
for migration in supabase/migrations/*.sql; do files+=(-f "$migration"); done
files+=(-f supabase/tests/tests.sql)

output=$(psql "$TEST_DATABASE_URL" -X -At -v ON_ERROR_STOP=1 "${files[@]}" 2>&1) || {
  echo "$output"
  echo "db-test (stub-based): psql failed" >&2
  exit 1
}

# Results arrive as SELECT rows on stdout and as RAISE NOTICE lines on stderr
# (prefixed with file:line), so match anywhere in the line.
passed_count=$(grep -oE 'T[0-9]+b? [^:]*: true' <<<"$output" | grep -oE '^T[0-9]+b?' | sort -u | wc -l)
failures=$(grep -E 'FAIL|: false' <<<"$output" || true)

echo "== SQL invariant checks (stub-based, not a real Supabase stack) =="
grep -oE 'T[0-9]+b? .*' <<<"$output" || true
echo

if [[ -n "$failures" || "$passed_count" -ne "$EXPECTED" ]]; then
  [[ -n "$failures" ]] && printf 'Failing lines:\n%s\n' "$failures" >&2
  echo "db-test (stub-based): FAILED, $passed_count/$EXPECTED checks true" >&2
  exit 1
fi
echo "db-test (stub-based): all $EXPECTED checks passed"
