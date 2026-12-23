# AChargeX — notes for Claude Code

AChargeX ("Find. Charge. Manage.") is a Philippine EV-charging platform with three products in one codebase:

| Module | Route | Audience | Look |
|---|---|---|---|
| **AChargeX Go** | `/` | EV drivers (mobile-first, PWA + Capacitor) | white / pale-mint, electric-green actions, navy primary buttons |
| **AChargeX Network** | `/network` | charger owners / station operators | same light theme, denser |
| **AChargeX Control** | `/control` | CSMS operators & admins | dark navy + green, dense tables |

## Session start

1. Read this file, then `SDLC.md` (process and approval gates).
2. Read `PROJECT_STATUS.md` (what is true now) and `docs/SESSION_HANDOFF.md` (where work stopped).
3. Read the task in `TASK.md`: the one the user names, else the one in progress, else the highest-priority `READY` one.
4. Run `git status`, check the branch and latest commit, and fetch `migration/cloudflare`, the integration branch.
5. Read the matching skill in `.claude/skills/` and the code involved. Then start.

Do not re-audit finished tasks, and do not ask for information these files already contain.
If documents disagree with the code or a live system, trust what you can verify, then fix the document.

## During work

- One task at a time, on a task branch, following every SDLC phase. State what existing code you will reuse before editing.
- Add regression tests. Run the checks for the task's risk class (`SDLC.md` section 6).
- If blocked, record the exact blocker in `TASK.md` and continue with an independent `READY` task.
- Merging, deploying, live migrations, live settings, real chargers and real money each need the maintainer's explicit approval (`SDLC.md` section 7).

## Session end

1. Finish the task or stop at a safe point; leave nothing half-applied.
2. Run the relevant tests and `node scripts/check-docs.mjs`.
3. Commit and push verified work to the task branch.
4. Update the task's status and evidence in `TASK.md`, and `PROJECT_STATUS.md` if the state of the product changed.
5. Rewrite `docs/SESSION_HANDOFF.md` with the exact next action. Record what happened, not what was hoped.

## Repository map

```
packages/shared     domain types, status/tariff/role/payment/QR rules, demo network, OCPP-J RPC core (ocpp-rpc.ts),
                    web-worker-calls.ts (list of the web app's Worker API calls)
apps/web            Vite + React 18 + TS + Tailwind + react-router + react-leaflet (OSM) + Capacitor + PWA
apps/ocpp-worker    target backend: Cloudflare Worker, one Durable Object per charger, OCPP 1.6J, REST /api/*
apps/ocpp           Node CSMS: OCPP 1.6J + 2.0.1, REST, SSE, SIM-* simulator, Supabase mirror (demo, fallback, 2.0.1)
supabase/           migrations 0001…, seed.sql (DEMO), tests/ (SQL suites, RLS, schema drift, pilot preflight)
scripts/            screenshots, browser and real-stack E2E, simulators, check-docs.mjs
docs/               requirements, design, decisions, testing, releases, incidents, security, deployment, archive
```

Key files:
- Worker: `apps/ocpp-worker/src/index.ts` (routing, config guard), `charger-do.ts` (sockets, state, alarms), `transactions16.ts`, `commands16.ts`, `customer-api.ts`, `owner-api.ts`, `operator-api.ts`, `payments/`
- Node: `apps/ocpp/src/csms.ts` (sessions, commands, simulator isolation), `ocpp/v16.ts`, `ocpp/v201.ts` (adapters → `domain.ts`), `app.ts` (WebSocket upgrade, Basic auth, SIM secret), `api.ts` (REST/SSE + permission checks), `auth.ts`
- Web: `apps/web/src/App.tsx` (routes), `src/ui/index.tsx` (design system), `src/lib/api.ts` (Node or Worker per call), `src/lib/live.ts` (live updates), `src/go/`, `src/network/`, `src/control/`
- Tokens: `apps/web/tailwind.config.js` (`ax-*` light, `ctl-*` dark)

## Commands

```bash
npm ci --no-audit --no-fund
npm run dev            # Node CSMS :8080 (with simulator) + web :5173
npm run typecheck
npm test               # shared rules, Node OCPP end-to-end (1.6 & 2.0.1), web units
npm run test:worker    # Cloudflare Worker in local workerd
npm run build
sudo bash supabase/tests/sql_check.sh
sudo bash supabase/tests/rls_check.sh
sudo bash supabase/tests/restore_rehearsal.sh   # backup and restore with scripts/ops
node scripts/check-docs.mjs
node scripts/screens.mjs http://localhost:4173 screenshots
node scripts/e2e.mjs http://localhost:4173 screenshots/e2e
node scripts/a11y.mjs http://localhost:4173   # accessibility: axe-core and keyboard
node scripts/make-icons.mjs
npx tsx scripts/gen-seed.ts > supabase/seed.sql
docker build -t achargex:local .
```

For `screens.mjs`, `e2e.mjs` and `a11y.mjs`: build the web workspace, run Vite preview and keep the Node service running.
Test strategy: `docs/testing/README.md`. Hosting: `DEPLOY.md`.

## Design principles

- Mobile-first. Verify at 320, 360, 390, 430, 768, 1024, 1440. No horizontal overflow.
- Phones: single column, compact bottom nav; Find uses map OR list + selected-station sheet. ≥768 adaptive split where useful. ≥1024 operational sidebar.
- Primary action = navy pill; charging action = green pill with navy text. Prices/IDs/timers in JetBrains Mono (`.num`).
- Lucide icons only, no emoji. Illustrations are original SVGs. No generic dashboard template that erases the visual identity.
- Simulated data must be labelled **DEMO**.

## Safety invariants — do not break

- Never fabricate live data. Simulated chargers use `SIM-`, `isSimulated` and simulator-secret checks; sessions never cross simulator/real boundaries. On the Worker, test chargers are `CF-TEST-*`.
- A command is pending until charger CALLRESULT/CALLERROR or timeout/offline. A session is charging only after charger-reported start; totals come from meter readings.
- Charging limit is bounded (₱1–₱1,500). Payment hold → capture (≤ hold) → optional refund; void on failure. Demo payments are refused on real chargers. (Exception on the live test project only: `allow_demo_on_live`, see `PROJECT_STATUS.md`.)
- QR tokens are opaque and resolved server-side. Scanning only navigates; it never starts/authorizes charging or changes payment state.
- Permissions are enforced server-side (Node: `api.ts` + RLS; Worker: SQL functions + RLS). Client guards are UX only. Roles come from `app_metadata.role`, never `user_metadata`.
- Never put `SUPABASE_SERVICE_ROLE_KEY` or provider secrets in browser code or `VITE_*` variables.

The rules against fake success, duplicate implementations and unsupported claims are in `SDLC.md` section 10.

## Project skills

Under `.claude/skills/`: `achargex-ui-ux`, `achargex-evse-ocpp`, `achargex-quality`, `achargex-architecture`, `achargex-deployment`. Read the relevant one before touching its domain.
