# AChargeX — notes for Claude Code

AChargeX ("Find. Charge. Manage.") is a Philippine EV-charging platform with three products in one codebase:

| Module | Route | Audience | Look |
|---|---|---|---|
| **AChargeX Go** | `/` | EV drivers (mobile-first, PWA + Capacitor) | white / pale-mint, electric-green actions, navy primary buttons |
| **AChargeX Network** | `/network` | charger owners / station operators | same light theme, denser |
| **AChargeX Control** | `/control` | CSMS operators & admins | dark navy + green, dense tables |

## Project operating documents

Read these before planning or implementing work:
- `SDLC.md` — lifecycle, quality gates, risk gates and AI anti-slop rules.
- `TASK.md` — active task, acceptance criteria, backlog and evidence status.
- `ROADMAP.md` — eight milestones from the AChargeX master plan.
- `ARCHITECTURE.md` — current system topology and known questions.
- `DEPLOY.md` — Render and Vercel deployment paths.
- `docs/decisions/` — material architecture decisions.

## Architecture
```
packages/shared   domain types, status/tariff/role/payment/QR rules, demo network,
                  runtime-agnostic OCPP-J RPC core (ocpp-rpc.ts) — used by both apps
apps/ocpp         Node CSMS: WebSocket /ocpp/<identity> (OCPP 2.0.1 + 1.6J, negotiated),
                  REST /api/*, SSE /api/events, isolated SIM-* simulator, Supabase mirror
apps/web          Vite + React 18 + TS + Tailwind + react-router + react-leaflet (OSM) +
                  Capacitor config + PWA. Talks ONLY to apps/ocpp's API (+ Supabase Auth)
supabase/         migrations/0001_init.sql (schema + RLS), seed.sql (DEMO), tests/rls_check.sh
design-references/achargex-go/  visual references + tokens
```

Key files:
- OCPP: `apps/ocpp/src/csms.ts` (sessions, commands, simulator isolation), `ocpp/v16.ts`, `ocpp/v201.ts` (version adapters → `domain.ts` contracts), `app.ts` (WS upgrade: subprotocol negotiation, Basic auth, SIM secret), `api.ts` (REST/SSE + permission checks), `auth.ts` (Supabase JWKS/HS256 + demo roles)
- Web: `src/App.tsx` (routes), `src/ui/index.tsx` (design-system components), `src/go/GoLayout.tsx` (bottom nav + Scan FAB < 1024px, sidebar ≥ 1024px), `src/go/data.tsx` (stations + live SSE patches + offline preview), `src/go/pages/*`, `src/network/*`, `src/control/*`
- Tokens: `apps/web/tailwind.config.js` (`ax-*` light, `ctl-*` dark)

## Commands
```bash
npm ci --no-audit --no-fund
npm run dev            # OCPP service :8080 (with simulator) + web :5173
npm test               # shared rules + OCPP end-to-end over real sockets (1.6 & 2.0.1)
npm run typecheck
npm run build          # shared typecheck, OCPP bundle, web build (PWA)
node scripts/screens.mjs http://localhost:4173 screenshots
node scripts/e2e.mjs http://localhost:4173 screenshots/e2e
sudo bash supabase/tests/rls_check.sh
node scripts/make-icons.mjs
npx tsx scripts/gen-seed.ts > supabase/seed.sql
docker build -t achargex:local .
```
For screenshots/E2E: build the web workspace, run Vite preview and keep the OCPP service running.

## Deployment topology
- **Render:** root Dockerfile + `render.yaml` run web, REST/SSE API and OCPP WebSocket on one origin. Current Blueprint is demo/simulator mode; free service sleep and ephemeral state make it preview-only.
- **Vercel:** root project directory, static frontend output `apps/web/dist`; `VITE_API_URL` points to a separately hosted backend. Never treat Vercel static hosting as the CSMS.
- **Always-on backend:** use a persistent Node host/VM for production charger connections. `deploy/oracle` is an existing Docker/Caddy option.
- Details and release limitations: `DEPLOY.md`, `docs/decisions/ADR-001-dual-host-deployment.md`.

## Design principles
- Mobile-first. Verify at 320, 360, 390, 430, 768, 1024, 1440. No horizontal overflow.
- Phones: single column, compact bottom nav; Find uses map OR list + selected-station sheet. ≥768 adaptive split where useful. ≥1024 operational sidebar.
- Primary action = navy pill; charging action = green pill with navy text. Prices/IDs/timers in JetBrains Mono (`.num`).
- Lucide icons only, no emoji. Illustrations are original SVGs.
- Simulated data must be labelled **DEMO**.

## Safety invariants — do not break
- Never fabricate live data. Simulated chargers use `SIM-`, `isSimulated` and simulator-secret checks; sessions never cross simulator/real boundaries.
- A command is pending until charger CALLRESULT/CALLERROR or timeout/offline. A session is charging only after charger-reported start; totals come from meter readings.
- Charging limit is bounded (₱1,500 cap for "Full"). Payment hold → capture (≤ hold) → optional refund; void on failure. Demo payments are refused on real chargers.
- QR tokens are opaque and resolved server-side. Scanning only navigates; it never starts/authorizes charging or changes payment state.
- Permissions are enforced server-side (`api.ts` + RLS). Client guards are UX only. Roles come from `app_metadata.role`, never `user_metadata`.
- Never put `SUPABASE_SERVICE_ROLE_KEY` or provider secrets in browser code or `VITE_*` variables.

## Required workflow
1. Read SDLC, task, roadmap, architecture and relevant skill(s).
2. Inspect git status, branch, recent commits and actual rendered route/service before editing.
3. State existing implementation to reuse, scope, risks and acceptance criteria.
4. Work on a focused branch and keep changes reviewable.
5. Implement only the active task; add regression tests and update docs.
6. Run applicable quality gates. For UI, render and inspect screenshots at target viewports. For OCPP, test both versions where applicable. For deployment, build and smoke-test the image.
7. Update TASK.md with evidence, not optimism. Open a PR; do not merge or deploy production without explicit maintainer approval.

## Anti-slop rules
- No disconnected prototype, replacement app, unused component, duplicate API/domain model or unnecessary dependency.
- No generic dashboard template that erases the AChargeX visual identity.
- No fake success, simulated data presented as live, or TODO presented as implemented.
- Do not rewrite working infrastructure merely to match personal preference.
- Never claim visual, security, hardware, payment or deployment verification unless actually performed.
- When credentials, provider access or hardware are missing, record a blocker and stop at that boundary.

## Project skills
Use the focused skills under `.claude/skills/`: `achargex-ui-ux`, `achargex-evse-ocpp`, `achargex-quality`, `achargex-architecture`, and `achargex-deployment`. Read relevant skills before touching their domain.
