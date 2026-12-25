#!/usr/bin/env bash
# M4 end to end, with no mocks between the parts AChargeX runs:
#   Postgres 16 (every migration) ← PostgREST 12 ← Worker (wrangler dev) ← a scripted OCPP 1.6J charger.
# The driver (control-integration.mjs) goes through owner onboarding → admin approval → station in
# Find, then commissioning and remote commands whose result comes only from the charger's reply.
#
# Stand-ins, all local and test-only: auth.users and auth.uid() are a stub (no GoTrue; users get
# HS256 JWTs signed with a per-run secret), and the Worker runs in development + dev mode so it may
# use a loopback http registry; dev mode also skips charger Basic auth (covered by the Worker tests).
#
# Usage (as root, Postgres 16 binaries installed): bash scripts/e2e/control-integration.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PG=/usr/lib/postgresql/16/bin
S=/var/tmp/achargex-e2e-control; PGPORT=55434; RESTPORT=54331; PROXYPORT=54332; WPORT=8797
PGRST_VERSION=v12.2.3
PGRST_SHA256=9f71269e61ac3a940281e93ff415760f5957e430e475ba4c3889f3ede7d5527c

rm -rf "$S"; mkdir -p "$S"; chown postgres "$S"
PIDS=()
cleanup() {
  # Each service runs in its own process group (setsid), so workerd and friends stop with it.
  for p in "${PIDS[@]}"; do kill -- -"$p" 2>/dev/null || kill "$p" 2>/dev/null || true; done
  su postgres -c "$PG/pg_ctl -D $S/data stop -m fast >/dev/null" 2>/dev/null || true
  [ "${KEEP_LOGS:-}" = 1 ] || rm -rf "$S"
}
trap cleanup EXIT

# PostgREST: pinned release, checked against its SHA-256.
BIN="${POSTGREST_BIN:-$S/postgrest}"
if [ ! -x "$BIN" ]; then
  curl -sSfL -o "$S/pgrst.tar.xz" "https://github.com/PostgREST/postgrest/releases/download/$PGRST_VERSION/postgrest-$PGRST_VERSION-linux-static-x64.tar.xz"
  echo "$PGRST_SHA256  $S/pgrst.tar.xz" | sha256sum -c --quiet
  tar -xJf "$S/pgrst.tar.xz" -C "$S"
fi

# Per-run secrets, never printed. The Worker token is stored only as its SHA-256.
JWT_SECRET=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
SANDBOX_SECRET=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
WORKER_TOKEN=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')

su postgres -c "$PG/initdb -D $S/data -A trust -U postgres >/dev/null && $PG/pg_ctl -D $S/data -o '-p $PGPORT -k $S -c listen_addresses=127.0.0.1' -l $S/pg.log start >/dev/null"
sleep 2
P="psql -h $S -p $PGPORT -U postgres -v ON_ERROR_STOP=1 -q -t -A"
$P -c "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create role authenticator login noinherit; grant anon, authenticated to authenticator; create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as \$\$
  select nullif(coalesce(current_setting('request.jwt.claim.sub', true), current_setting('request.jwt.claims', true)::jsonb ->> 'sub'), '')::uuid \$\$;
grant usage on schema public, auth to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
alter default privileges in schema public grant usage on sequences to authenticated;"
for f in "$ROOT"/supabase/migrations/*.sql; do $P -f "$f" >/dev/null 2>"$S/migrate.err" || { echo "migration failed: $(basename "$f")"; cat "$S/migrate.err"; exit 1; }; done
$P -c "insert into ocpp_private.worker_tokens (name, token_sha256) values ('e2e', sha256(convert_to('$WORKER_TOKEN', 'UTF8')));
insert into auth.users (id, email) values
  ('0e2e0000-0000-4000-8000-00000000000a', 'owner@e2e.test'), ('0e2e0000-0000-4000-8000-00000000000b', 'admin@e2e.test'),
  ('0e2e0000-0000-4000-8000-00000000000c', 'operator@e2e.test'), ('0e2e0000-0000-4000-8000-00000000000d', 'driver@e2e.test'),
  ('0e2e0000-0000-4000-8000-00000000000e', 'root@e2e.test'), ('0e2e0000-0000-4000-8000-00000000000f', 'colleague@e2e.test');
update public.profiles set role = 'admin' where id = '0e2e0000-0000-4000-8000-00000000000b';
update public.profiles set role = 'super_admin' where id = '0e2e0000-0000-4000-8000-00000000000e';
update public.profiles set role = 'operator' where id = '0e2e0000-0000-4000-8000-00000000000c';
-- Payments (0012), local test database only: the sandbox gateway on, DEMO allowed on this live test charger.
update ocpp_private.payment_gateways set enabled = true where gateway = 'sandbox';
insert into ocpp_private.billing_settings (singleton, allow_demo_on_live, max_starts_per_min) values (true, true, 30) on conflict (singleton) do update set allow_demo_on_live = true, max_starts_per_min = 30;
notify pgrst, 'reload schema';"

# Optional (OCTT=1): tzi-OCTT 1.6 against this stack. Three CF-TEST-OCTT chargers at a draft station,
# test mode for the driver account (test cards → local DEMO sessions), the trigger API on this local
# Worker only. Nothing here exists outside this throwaway database.
if [ "${OCTT:-}" = 1 ]; then
  OCTT_TRIGGER_TOKEN=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  $P -c "insert into public.stations (id, name, address, city, lat, lng, listing_status) values ('stn-octt', 'OCTT bench', 'Local', 'Davao', 7.07, 125.6, 'draft');
insert into public.chargers (id, station_id, ocpp_identity, connected, commissioned)
select 'chg-octt-' || n, 'stn-octt', 'CF-TEST-OCTT-16-SP' || n, false, false from generate_series(1, 3) n;
insert into public.connectors (id, charger_id, station_id, ocpp_connector_id, label, type, current_type, power_kw, status)
select 'con-octt-' || n || '-' || c, 'chg-octt-' || n, 'stn-octt', c, 'O' || n || c, 'Type2', 'AC', 7.4, 'Offline' from generate_series(1, 3) n, generate_series(1, 2) c;
insert into ocpp_private.test_settings (singleton, test_user_id, price_per_kwh) values (true, '0e2e0000-0000-4000-8000-00000000000d', 20);"
fi

cat > "$S/pgrst.conf" <<EOF
db-uri = "postgres://authenticator@127.0.0.1:$PGPORT/postgres"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$JWT_SECRET"
server-host = "127.0.0.1"
server-port = $RESTPORT
EOF
chmod 600 "$S/pgrst.conf"
setsid "$BIN" "$S/pgrst.conf" > "$S/pgrst.log" 2>&1 & PIDS+=($!)
# Supabase serves PostgREST under /rest/v1; this loopback proxy strips that prefix.
setsid node "$ROOT/scripts/e2e/rest-prefix-proxy.mjs" "$PROXYPORT" "$RESTPORT" > "$S/proxy.log" 2>&1 & PIDS+=($!)
for i in $(seq 1 30); do curl -fs "http://127.0.0.1:$PROXYPORT/rest/v1/" >/dev/null && break; sleep 1; done

# Worker settings in a private env file (keeps the token out of the process list).
( umask 077; cat > "$S/worker.env" <<EOF
ENVIRONMENT=development
OCPP_DEV_MODE=true
HEARTBEAT_INTERVAL_S=30
CUSTOMER_API=true
OWNER_API=true
CONTROL_API=true
PUBLIC_APP_URL=https://app.e2e.test
ALLOWED_ORIGINS=http://localhost:5173
SUPABASE_URL=http://127.0.0.1:$PROXYPORT
SUPABASE_PUBLISHABLE_KEY=sb_publishable_e2e_local_only
OCPP_LOOKUP_TOKEN=$WORKER_TOKEN
PAYMENT_SANDBOX_SECRET=$SANDBOX_SECRET
PAYMENT_JOBS=true
EOF
)
if [ "${OCTT:-}" = 1 ]; then printf 'OCPP_TEST_TRIGGERS=true\nOCPP_TEST_TRIGGER_TOKEN=%s\n' "$OCTT_TRIGGER_TOKEN" >> "$S/worker.env"; fi
cd "$ROOT/apps/ocpp-worker"
WRANGLER_SEND_METRICS=false setsid npx wrangler dev --port $WPORT --ip 127.0.0.1 --persist-to "$S/wrangler" \
  --env-file "$S/worker.env" --test-scheduled > "$S/wrangler.log" 2>&1 & PIDS+=($!)
cd "$ROOT"
for i in $(seq 1 60); do curl -fs "http://127.0.0.1:$WPORT/health" >/dev/null && break; sleep 2; done

status=0
REST="http://127.0.0.1:$RESTPORT" WORKER_TOKEN="$WORKER_TOKEN" WORKER="http://127.0.0.1:$WPORT" JWT_SECRET="$JWT_SECRET" E2E_STATE="$S/state.json" node scripts/e2e/control-integration.mjs || status=$?

# Optional (WEB_E2E=1): the sandbox payment flow in Chromium against this same stack, with the
# built web app on http://localhost:5173 (an allowed origin and return URL of the Worker).
if [ $status -eq 0 ] && [ "${WEB_E2E:-}" = 1 ]; then
  ( cd apps/web && VITE_SUPABASE_URL="http://127.0.0.1:$PROXYPORT" VITE_SUPABASE_ANON_KEY=sb_publishable_e2e_local_only \
      VITE_API_URL=http://127.0.0.1:9 VITE_CHARGING_API_URL="http://127.0.0.1:$WPORT" \
      npx vite build --outDir "$S/web" --emptyOutDir > "$S/web-build.log" 2>&1 ) || { echo "web build failed"; tail -n 20 "$S/web-build.log"; exit 1; }
  setsid bash -c "cd apps/web && exec npx vite preview --outDir '$S/web' --host localhost --port 5173 --strictPort" > "$S/web-preview.log" 2>&1 & PIDS+=($!)
  for i in $(seq 1 30); do curl -fs http://localhost:5173/ >/dev/null && break; sleep 1; done
  WORKER="http://127.0.0.1:$WPORT" E2E_STATE="$S/state.json" SB_STORAGE_KEY=sb-127-auth-token SHOTS="${SHOTS:-$ROOT/e2e-shots}" \
    node scripts/e2e/web-payments-sandbox.mjs || status=$?
fi
if [ $status -ne 0 ]; then
  echo "--- wrangler (tail)"; tail -n 40 "$S/wrangler.log" | grep -v -i "token\|secret\|authorization" || true
  echo "--- postgrest (tail)"; tail -n 20 "$S/pgrst.log" || true
fi
if [ $status -eq 0 ] && [ "${OCTT:-}" = 1 ]; then
  TRIG="http://127.0.0.1:$WPORT/__octt/$OCTT_TRIGGER_TOKEN"
  for t in "AABBCC01 Accepted" "BLOCKED01 Blocked" "EXPIRED01 Expired"; do
    set -- $t
    curl -fsS -X POST -H 'Content-Type: application/json' -d "{\"token_id\":\"$1\",\"status\":\"$2\"}" "$TRIG/api/octt/create-token" >/dev/null
  done
  VALID_ID_TOKEN=AABBCC01 INVALID_ID_TOKEN=FFFFFFFF BLOCKED_ID_TOKEN=BLOCKED01 EXPIRED_ID_TOKEN=EXPIRED01 \
  OCTT_CHARGER_PASSWORD="${OCTT_CHARGER_PASSWORD:-local-octt-password-0001}" \
    bash scripts/octt/run-octt.sh "ws://127.0.0.1:$WPORT/ocpp" "$TRIG" CF-TEST-OCTT ${OCTT_ARGS:-1.6} || status=$?
fi
exit $status
