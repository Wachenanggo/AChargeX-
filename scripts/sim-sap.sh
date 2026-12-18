#!/usr/bin/env bash
# Run N SAP e-mobility charging-station simulators (Apache-2.0, pinned) against an AChargeX CSMS.
# Test harness only: simulated stations, DEMO identities, never real chargers.
#
#   scripts/sim-sap.sh <ws-base-url> <count> <ocpp-version: 1.6|2.0.1>
#
#   Worker (wrangler dev):  scripts/sim-sap.sh ws://127.0.0.1:8787/ocpp 1 1.6     → CF-TEST-SAP-01 …
#   Node CSMS:              SAP_ID_PREFIX=SIM scripts/sim-sap.sh ws://127.0.0.1:8080/ocpp 5 1.6
#
# Environment (keep values in .env or CI secrets, never in git):
#   SAP_ID_PREFIX          CF-TEST (default, Worker) or SIM (Node). Anything else is refused.
#   SAP_CHARGER_PASSWORD   Basic-auth password for every station (user = station id). Optional in dev mode.
#   SIM_SECRET             Node only: the simulator secret header that SIM-* identities need.
#   SAP_RUN_SECONDS        stop after this many seconds (default: run until interrupted).
set -euo pipefail
SAP_SHA=92ab426e1442d683455a5320c7a7fcb7fd5c13a4
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SAP="$ROOT/tools/sap-simulator"
URL="${1:?ws base url, e.g. ws://127.0.0.1:8787/ocpp}"
COUNT="${2:?number of stations (1-50)}"
VERSION="${3:-1.6}"
PREFIX="${SAP_ID_PREFIX:-CF-TEST}"
case "$PREFIX" in CF-TEST|SIM) ;; *) echo "SAP_ID_PREFIX must be CF-TEST or SIM (test identities only)" >&2; exit 2 ;; esac
case "$VERSION" in 1.6|2.0.1) ;; *) echo "version must be 1.6 or 2.0.1" >&2; exit 2 ;; esac
[[ "$COUNT" =~ ^[0-9]+$ ]] && [ "$COUNT" -ge 1 ] && [ "$COUNT" -le 50 ] || { echo "count must be 1-50" >&2; exit 2; }

if [ ! -f "$SAP/dist/start.js" ] || [ "$(git -C "$SAP" rev-parse HEAD 2>/dev/null)" != "$SAP_SHA" ]; then
  [ -d "$SAP/.git" ] || git clone -q https://github.com/SAP/e-mobility-charging-stations-simulator "$SAP"
  git -C "$SAP" fetch -q --depth 1 origin "$SAP_SHA" 2>/dev/null || true
  git -C "$SAP" checkout -q "$SAP_SHA"
  (cd "$SAP" && corepack pnpm install --frozen-lockfile --ignore-scripts >/dev/null && corepack pnpm build >/dev/null)
fi

RUN="$ROOT/tools/sap-run/$(date +%Y%m%d-%H%M%S)-$$"
mkdir -p "$RUN"
cp -r "$SAP/dist/assets" "$RUN/assets"
echo '["SAP-TEST-0001","SAP-TEST-0002"]' > "$RUN/assets/achargex-idtags.json"
SUFFIX=$([ "$VERSION" = "2.0.1" ] && echo "-201" || echo "")
node - "$ROOT/scripts/sap/achargex.station-template.json" "$RUN/assets" "$URL" "$COUNT" "$VERSION" "$PREFIX$SUFFIX" <<'NODE'
const fs = require('node:fs');
const [tpl, assets, url, count, version, prefix] = process.argv.slice(2);
const base = JSON.parse(fs.readFileSync(tpl, 'utf8'));
const stationTemplateUrls = [];
for (let i = 1; i <= Number(count); i++) {
  const id = `${prefix}-SAP-${String(i).padStart(2, '0')}`;
  const t = { ...base, baseName: id, ocppVersion: version };
  if (process.env.SAP_CHARGER_PASSWORD) Object.assign(t, { supervisionUser: id, supervisionPassword: process.env.SAP_CHARGER_PASSWORD });
  if (process.env.SIM_SECRET && prefix.startsWith('SIM')) t.wsOptions = { headers: { 'x-achargex-simulator': process.env.SIM_SECRET } };
  const file = `${id}.station-template.json`;
  fs.writeFileSync(`${assets}/station-templates/${file}`, JSON.stringify(t, null, 2));
  stationTemplateUrls.push({ file, numberOfStations: 1 });
}
fs.writeFileSync(`${assets}/config.json`, JSON.stringify({
  $schemaVersion: 2,
  supervisionUrls: [url],
  supervisionUrlDistribution: 'round-robin',
  log: { file: '../logs/combined.log', errorFile: '../logs/error.log', statisticsInterval: 0 },
  worker: { processType: 'workerSet' },
  performanceStorage: { enabled: false },
  uiServer: { enabled: false },
  persistState: false,
  stationTemplateUrls,
}, null, 2));
NODE
chmod -R go-rwx "$RUN"
echo "SAP simulator: $COUNT × OCPP $VERSION → $URL (ids $PREFIX$SUFFIX-SAP-NN), run dir $RUN"
cd "$RUN"
if [ -n "${SAP_RUN_SECONDS:-}" ]; then
  exec timeout --preserve-status "$SAP_RUN_SECONDS" env EVSE_ASSETS_DIR="$RUN/assets" NODE_ENV=production node "$SAP/dist/start.js"
fi
exec env EVSE_ASSETS_DIR="$RUN/assets" NODE_ENV=production node "$SAP/dist/start.js"
