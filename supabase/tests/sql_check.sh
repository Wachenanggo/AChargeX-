#!/usr/bin/env bash
# Applies every migration (0001…latest) and the seed to a throwaway local Postgres 16
# with a minimal Supabase auth stub, then runs every supabase/tests/*_test.sql file, each
# inside one transaction that is rolled back. Calls run as the real anon / authenticated roles
# with auth.uid() taken from request.jwt.claim.sub, as PostgREST does.
# Usage (as root, Postgres 16 binaries installed): bash supabase/tests/sql_check.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
S=/var/tmp/achargex-pg-owner; PG=/usr/lib/postgresql/16/bin; PORT=55433
rm -rf $S; mkdir -p $S; chown postgres $S
su postgres -c "$PG/initdb -D $S/data -A trust -U postgres >/dev/null && $PG/pg_ctl -D $S/data -o '-p $PORT -k $S' -l $S/log start >/dev/null"
trap 'su postgres -c "$PG/pg_ctl -D $S/data stop -m fast >/dev/null"; rm -rf $S' EXIT
sleep 2
P="psql -h $S -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -t -A"
$P -c "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as \$\$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid \$\$;
grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
alter default privileges in schema public grant usage on sequences to authenticated;"
for f in "$ROOT"/supabase/migrations/*.sql; do $P -f "$f" >/dev/null 2>"$S/migrate.err" || { echo "migration failed: $(basename "$f")"; cat "$S/migrate.err"; exit 1; }; done
$P -f "$ROOT/supabase/seed.sql" >/dev/null
status=0
for t in "$ROOT"/supabase/tests/*_test.sql; do
  echo "== $(basename "$t")"
  out=$(psql -h $S -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -t -A -f "$t" 2>&1) || { echo "$out"; status=1; continue; }
  echo "$out" | grep -E '^(PASS|FAIL|RESULT)'
  echo "$out" | grep -q '^RESULT .* 0 failed' || status=1
done
exit $status
