#!/usr/bin/env bash
# Builds a throwaway local Postgres 16 from supabase/migrations (same auth stub as sql_check.sh)
# and writes the schema fingerprint (schema_fingerprint.sql) as TSV to stdout or $1.
# Compare with the same query run read-only on the live project:
#   bash supabase/tests/schema_drift.sh /tmp/repo.tsv
#   node scripts/schema-drift-compare.mjs /tmp/repo.tsv /tmp/live.json
# Usage (as root, Postgres 16 binaries installed).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
S=/var/tmp/achargex-pg-drift; PG=/usr/lib/postgresql/16/bin; PORT=55434
rm -rf $S; mkdir -p $S; chown postgres $S
su postgres -c "$PG/initdb -D $S/data -A trust -U postgres >/dev/null && $PG/pg_ctl -D $S/data -o '-p $PORT -k $S' -l $S/log start >/dev/null"
[ "${KEEP:-}" = 1 ] && echo "keeping $S (port $PORT)" >&2 || trap 'su postgres -c "$PG/pg_ctl -D $S/data stop -m fast >/dev/null"; rm -rf $S' EXIT
sleep 2
P="psql -h $S -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -t -A"
$P -c "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as \$\$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid \$\$;
grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
alter default privileges in schema public grant usage on sequences to authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;"  # as on Supabase
for f in "$ROOT"/supabase/migrations/*.sql; do $P -f "$f" >/dev/null 2>"$S/migrate.err" || { echo "migration failed: $(basename "$f")" >&2; cat "$S/migrate.err" >&2; exit 1; }; done
out="${1:-/dev/stdout}"
$P -F $'\t' -f "$ROOT/supabase/tests/schema_fingerprint.sql" > "$out"
# Summary per kind (compare with the footer query of schema_fingerprint.sql run on live):
sed 's/^select kind, name, h from objs order by kind, name;$//; s/^-- select kind, count/select kind, count/' "$ROOT/supabase/tests/schema_fingerprint.sql" \
  | $P -F ' ' >&2
