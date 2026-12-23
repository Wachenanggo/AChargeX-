#!/usr/bin/env bash
# Build and screenshot the actual demo app at every target viewport.
# Usage: bash scripts/visual-audit.sh [output-directory]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$ROOT/visual-audit}"
PORT="${VISUAL_AUDIT_PORT:-8780}"
mkdir -p "$OUT"
SERVER_LOG="$OUT/server.log"
PID=""

cleanup() {
  if [ -n "$PID" ]; then
    kill -- "-$PID" 2>/dev/null || true # the whole group: npm does not pass the signal on to the server
    wait "$PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

if curl -fsS "http://127.0.0.1:$PORT/api/config" >/dev/null 2>&1; then
  echo "Port $PORT is already in use. Stop that server first: it may serve an older build."
  exit 1
fi

# Always build: without this the audit silently tests whatever build was left in apps/web/dist.
(cd "$ROOT" && npm run build -w @achargex/web) >"$OUT/build.log" 2>&1 || { tail -n 30 "$OUT/build.log"; exit 1; }

# Demo mode uses the repository's seeded in-memory station network. No Supabase,
# provider secrets, external API or real charger is used by this visual audit.
set -m # the server gets its own process group
(
  cd "$ROOT"
  DEMO_MODE=true SIMULATOR=true PORT="$PORT" \
    PUBLIC_APP_URL="http://127.0.0.1:$PORT" \
    STATIC_DIR="$ROOT/apps/web/dist" CORS_ORIGIN='*' \
    npm run dev -w @achargex/ocpp
) >"$SERVER_LOG" 2>&1 &
PID=$!
set +m

ready=false
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$PORT/api/config" >/dev/null; then
    ready=true
    break
  fi
  if ! kill -0 "$PID" 2>/dev/null; then
    echo "AChargeX demo server exited before becoming ready."
    tail -n 80 "$SERVER_LOG" || true
    exit 1
  fi
  sleep 2
done
if [ "$ready" != true ]; then
  echo "AChargeX demo server did not become ready."
  tail -n 80 "$SERVER_LOG" || true
  exit 1
fi

# Side by side: both mostly wait for the browser. Both must pass.
node "$ROOT/scripts/a11y.mjs" "http://127.0.0.1:$PORT" >"$OUT/a11y.log" 2>&1 &
A11Y=$!
status=0
node "$ROOT/scripts/screens.mjs" "http://127.0.0.1:$PORT" "$OUT/screens" || status=1
wait "$A11Y" || status=1
cat "$OUT/a11y.log"
exit "$status"
