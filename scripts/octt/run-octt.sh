#!/usr/bin/env bash
# Run the tzi-OCTT OCPP 1.6J pre-check suite (MIT, pinned) against an AChargeX CSMS.
# NOT certification: a pass here is a self-test, not OCA conformance.
#
#   scripts/octt/run-octt.sh <ws-base-url> <trigger-base-url> <identity-prefix> [pytest args...]
#
#   ws-base-url       e.g. ws://127.0.0.1:8090/ocpp         (Node)  or ws://127.0.0.1:8787/ocpp (wrangler dev)
#   trigger-base-url  e.g. http://127.0.0.1:8090/__octt/$OCTT_TRIGGER_TOKEN
#   identity-prefix   SIM-OCTT  (Node)  or  CF-TEST-OCTT  (Worker)
#
# Needs OCTT_CHARGER_PASSWORD (≥ 16 chars, from .env or CI secrets; never committed).
# The suite is cloned into tools/tzi-octt (git-ignored) at the pinned commit on first use.
set -euo pipefail
TZI_SHA=944c4780593f62839be7fd900c9b139658351e46
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="$ROOT/tools/tzi-octt"
WS="${1:?ws base url}"; TRIG="${2:?trigger base url}"; PREFIX="${3:?identity prefix}"; shift 3
: "${OCTT_CHARGER_PASSWORD:?set OCTT_CHARGER_PASSWORD (16+ characters)}"

if [ ! -d "$DIR/.git" ]; then
  git clone -q https://github.com/tzi-app/tzi-OCTT "$DIR"
fi
git -C "$DIR" fetch -q --depth 1 origin "$TZI_SHA" 2>/dev/null || true
git -C "$DIR" checkout -q "$TZI_SHA"
if [ ! -x "$DIR/.venv/bin/pytest" ]; then
  python3 -m venv "$DIR/.venv"
  "$DIR/.venv/bin/pip" install -q -r "$DIR/requirements.txt"
fi

export CSMS_ADDRESS="$WS" CSMS_ADDRESS_SP1="$WS" CSMS_TRIGGER_ADDRESS="$TRIG"
export CP16_SP1="$PREFIX-16-SP1" CP16_SP2="$PREFIX-16-SP2" CP16_SP3="$PREFIX-16-SP3"
export CP201_SP1="$PREFIX-201-SP1" CP201_SP2="$PREFIX-201-SP2" CP201_SP3="$PREFIX-201-SP3"
export BASIC_AUTH_CP_PASSWORD="$OCTT_CHARGER_PASSWORD"
cd "$DIR"
exec .venv/bin/pytest -p no:warnings -p no:cacheprovider "$@"
