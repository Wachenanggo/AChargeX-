#!/usr/bin/env bash
# Starts the full AChargeX stack (website + API + OCPP + simulator) on port 8080.
# Used by .devcontainer (GitHub Codespaces); also works on any Linux/macOS machine.
set -euo pipefail
cd "$(dirname "$0")/.."
PORT="${PORT:-8080}"
if [ -n "${CODESPACE_NAME:-}" ] && [ -n "${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-}" ]; then
  PUBLIC="https://${CODESPACE_NAME}-${PORT}.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}"
else
  PUBLIC="http://localhost:${PORT}"
fi
[ -f apps/web/dist/index.html ] || npm run build -w @achargex/web
pkill -f "apps/ocpp/src/main.ts" 2>/dev/null || true
export STATIC_DIR=apps/web/dist PORT DEMO_MODE="${DEMO_MODE:-true}" SIMULATOR="${SIMULATOR:-true}" \
  SIM_SPEED="${SIM_SPEED:-20}" ALLOW_UNREGISTERED_CHARGERS="${ALLOW_UNREGISTERED_CHARGERS:-true}" \
  PUBLIC_APP_URL="$PUBLIC" PUBLIC_OCPP_URL="${PUBLIC/http/ws}/ocpp"
nohup npx tsx apps/ocpp/src/main.ts > /tmp/achargex.log 2>&1 &
for i in $(seq 1 30); do
  if curl -fsS "http://localhost:${PORT}/healthz" >/dev/null 2>&1; then
    echo "AChargeX is running: ${PUBLIC}  (log: /tmp/achargex.log)"
    exit 0
  fi
  sleep 1
done
echo "AChargeX did not start; see /tmp/achargex.log" >&2
tail -20 /tmp/achargex.log >&2
exit 1
