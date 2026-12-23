#!/usr/bin/env bash
# Rehearses backup and restore with the real tools (scripts/ops) on throwaway local Postgres 16 databases:
# build a database with accounts, payments, refunds, ledger and payouts → back up → restore into a new one → compare.
# Usage (as root, Postgres 16 binaries installed): bash supabase/tests/restore_rehearsal.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
S=/var/tmp/achargex-pg-restore; PG=/usr/lib/postgresql/16/bin; PORT=55435
rm -rf $S; mkdir -p $S; chown postgres $S
su postgres -c "$PG/initdb -D $S/data -A trust -U postgres >/dev/null && $PG/pg_ctl -D $S/data -o '-p $PORT -k $S' -l $S/log -w start >/dev/null"
trap 'su postgres -c "$PG/pg_ctl -D $S/data stop -m fast >/dev/null"; rm -rf $S' EXIT
export PATH="$PG:$PATH" BACKUP_PASSPHRASE_FILE=$S/pass GNUPGHOME=$S/gpg
mkdir -m 700 "$GNUPGHOME"; echo "rehearsal only" > "$BACKUP_PASSPHRASE_FILE"
url() { echo "postgresql://postgres@localhost:$PORT/$1?host=$S"; }
q() { local db=$1; shift; psql "$(url "$db")" -X -q -At -v ON_ERROR_STOP=1 "$@"; }
status=0
check() { if [ "$2" = "$3" ]; then echo "PASS  $1"; else echo "FAIL  $1 → got: $2, expected: $3"; status=1; fi; }

q postgres -c "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls"
new_db() {
  q postgres -c "create database $1"
  q "$1" -c "create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as \$\$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid \$\$;
grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
alter default privileges in schema public grant usage on sequences to authenticated;"
  for f in "$ROOT"/supabase/migrations/*.sql; do q "$1" -f "$f" >/dev/null 2>&1; done
}
new_db source; new_db target
q source -f "$ROOT/supabase/seed.sql" >/dev/null
# The ledger suite leaves realistic records when it commits instead of rolling back.
sed "s/^rollback;/commit;/; s#^\\\\ir #\\\\i $ROOT/supabase/tests/#" "$ROOT/supabase/tests/owner_ledger_test.sql" > $S/fill.sql
q source -f $S/fill.sql >/dev/null

# One line per table: name, rows, hash of the content.
contents() {
  q "$1" -c "select format('select %L, count(*), coalesce(md5(string_agg(t::text, chr(10) order by t::text collate \"C\")), ''-'') from %I.%I t', schemaname || '.' || tablename, schemaname, tablename)
    from pg_tables where schemaname in ('public','ocpp_private') or (schemaname = 'auth' and tablename = 'users') order by 1" | sed 's/$/;/' > $S/contents.sql
  q "$1" -f $S/contents.sql
}
contents source > $S/before
for t in auth.users public.payment_transactions public.refunds ocpp_private.owner_ledger ocpp_private.owner_payouts public.audit_logs; do
  check "the source has rows in $t" "$(awk -F'|' -v t=$t '$1==t {print ($2 > 0)}' $S/before)" 1
done

start=$(date +%s)
DATABASE_URL="$(url source)" bash "$ROOT/scripts/ops/db-backup.sh" $S/b.tar.gpg >/dev/null
check "the backup is not readable text" "$(grep -c 'COPY public' $S/b.tar.gpg || true)" 0
DATABASE_URL="$(url target)" bash "$ROOT/scripts/ops/db-restore.sh" $S/b.tar.gpg >/dev/null
echo "Backup and restore took $(( $(date +%s) - start )) s"
contents target > $S/after
check "every table has the same rows and content ($(wc -l < $S/before) tables, $(awk -F'|' '{n+=$2} END {print n}' $S/before) rows)" "$(diff $S/before $S/after | head -5)" ""
for d in source target; do q $d -f "$ROOT/supabase/tests/schema_fingerprint.sql" > $S/schema.$d; done
check "same schema" "$(diff $S/schema.source $S/schema.target | head -5)" ""
check "triggers work again: the ledger cannot be changed" "$(q target -c "update ocpp_private.owner_ledger set amount = 1" 2>&1 | grep -c ERROR)" 1
check "new ledger lines continue the numbering" "$(q target -c "insert into ocpp_private.owner_ledger (unique_key, owner_id, kind, amount, is_demo) values ('rehearsal', gen_random_uuid(), 'adjustment', 1, true) returning id > (select max(id) from ocpp_private.owner_ledger)")" t
check "a database in use is refused" "$(DATABASE_URL="$(url target)" bash "$ROOT/scripts/ops/db-restore.sh" $S/b.tar.gpg 2>&1)" "Refused: the target already has users or payments."
echo wrong > "$BACKUP_PASSPHRASE_FILE"; new_db empty
if DATABASE_URL="$(url empty)" bash "$ROOT/scripts/ops/db-restore.sh" $S/b.tar.gpg >/dev/null 2>&1; then r=restored; else r=refused; fi
check "a wrong passphrase restores nothing" "$r/$(q empty -c 'select count(*) from auth.users')" "refused/0"
exit $status
