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
    kill "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

# Demo mode uses the repository's seeded in-memory station network. No Supabase,
# provider secrets, external API or real charger is used by this visual audit.
(
  cd "$ROOT"
  DEMO_MODE=true SIMULATOR=true PORT="$PORT" \
    PUBLIC_APP_URL="http://127.0.0.1:$PORT" \
    STATIC_DIR="$ROOT/apps/web/dist" CORS_ORIGIN='*' \
    npm run dev -w @achargex/ocpp
) >"$SERVER_LOG" 2>&1 &
PID=$!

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

node "$ROOT/scripts/screens.mjs" "http://127.0.0.1:$PORT" "$OUT/screens"
