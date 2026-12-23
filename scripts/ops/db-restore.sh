#!/usr/bin/env bash
# Loads a backup from db-backup.sh into a NEW database that has the same migrations and no users.
#   DATABASE_URL=postgresql://… BACKUP_PASSPHRASE_FILE=/path/pass bash scripts/ops/db-restore.sh <file.tar.gpg>
# It refuses a database that has users or payments. Restoring production data needs maintainer approval.
set -euo pipefail
umask 077
IN="${1:?backup file}"; : "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE_FILE:?}"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
Q=(psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1)
used=$("${Q[@]}" -At -c "select (select count(*) from auth.users) + (select count(*) from public.payment_transactions)")
[ "$used" = 0 ] || { echo "Refused: the target already has users or payments." >&2; exit 1; }
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$IN" | tar -C "$T" -xf -
cat "$T/info.txt"
# Migrations insert default rows; the backup has the real ones. Triggers stay off while loading: the rows are already final.
cat > "$T/restore.sql" <<'SQL'
set session_replication_role = replica;
do $$ declare t text; begin
  select string_agg(format('%I.%I', schemaname, tablename), ', ') into t from pg_tables where schemaname in ('public', 'ocpp_private');
  execute 'truncate ' || t;
end $$;
\i auth.sql
\i app.sql
SQL
(cd "$T" && "${Q[@]}" --single-transaction -f restore.sql >/dev/null)
echo "Restored."
