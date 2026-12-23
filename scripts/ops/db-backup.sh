#!/usr/bin/env bash
# Writes one encrypted backup of all AChargeX data. Reads the database only.
#   DATABASE_URL=postgresql://… BACKUP_PASSPHRASE_FILE=/path/pass bash scripts/ops/db-backup.sh <out.tar.gpg>
# The file holds personal data and payment records: keep it outside this repository and outside Supabase.
# It holds data only; the tables themselves come from supabase/migrations. pg_dump must not be older than the server.
set -euo pipefail
umask 077
OUT="${1:?output file}"; : "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE_FILE:?}"
[ -s "$BACKUP_PASSPHRASE_FILE" ] || { echo "The passphrase file is empty." >&2; exit 1; }
[ ! -e "$OUT" ] || { echo "$OUT already exists." >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
AUTH=(--table=auth.users)
[ -z "$(psql "$DATABASE_URL" -XAtc "select to_regclass('auth.identities')")" ] || AUTH+=(--table=auth.identities)
pg_dump "$DATABASE_URL" --data-only --no-owner "${AUTH[@]}" -f "$T/auth.sql"
pg_dump "$DATABASE_URL" --data-only --no-owner --schema=public --schema=ocpp_private -f "$T/app.sql" 2> >(grep -v "circular foreign-key\|pg_dump: detail\|pg_dump: hint" >&2) # the restore keeps those checks off
{ date -u +"created=%Y-%m-%dT%H:%M:%SZ"; echo "migrations=$(cd "$ROOT/supabase/migrations" && ls ./*.sql | tail -1)"; echo "commit=$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"; } > "$T/info.txt"
tar -C "$T" -cf "$T/b.tar" auth.sql app.sql info.txt
gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 -o "$OUT" "$T/b.tar"
echo "Backup written: $OUT ($(stat -c %s "$OUT") bytes)"; cat "$T/info.txt"
