# AChargeX Product and Engineering Roadmap

The roadmap follows the AChargeX Claude Code Master Plan's eight implementation milestones. It is deliberately incremental: improve the actual existing app, not a disconnected prototype.

## Product tracks

- **AChargeX Go:** driver discovery, QR, charging, garage, wallet and receipts.
- **AChargeX Network:** owner/operator onboarding, station setup, tariffs, connectors, QR labels and records.
- **AChargeX Control:** CSMS monitoring, OCPP, charger/session operations, administration and audit.

## Milestones

| Milestone | Outcome | Status |
|---|---|---|
| 1. Repository inspection | Verified routes, rendered components, services, integrations, tests and baseline | Source route/integration audit documented; CI visual screenshot baseline added, awaiting first green run and manual visual review |
| 2. Design system | Reusable tokens, typography, controls, dialogs, sheets and responsive rules | Source inventory documented; automated screenshot artifact added; accessibility, consistency and screenshot-led review still pending |
| 3. Driver mobile UI | Structural mobile redesign of Go Home, Find, Station Details, Charging, Sessions, Garage, Wallet | Historical baseline: 112 screenshots, 0 horizontal overflow, 0 console errors (2026-11-30); refresh and visual comparison to references still pending |
| 4. Tablet and desktop | Adaptive iPad portrait/landscape and desktop operations | Not verified |
| 5. Map and discovery | Working map/fallback, search, filters, map/list, station preview, manual location | Leaflet + OpenStreetMap/Nominatim implementation verified; tile-load failure preserves list/search. Production tile/geocoding SLA and fresh-browser check remain open |
| 6. Driver workflow | QR-to-receipt charging flow with bounded limits and authoritative state | E2E verified 2026-11-30: charge → live kWh from simulator → stop → receipt, guest gating, revoked/valid QR, Control reset. Failure paths tested 2026-12-06 (start rejected, start timeout, cancel, stop rejected + retry, idempotency, disconnect) |
| 7. Network and Control | Owner onboarding, approvals, QR, OCPP, sessions, remote commands, admin | Core flows integration-tested on Node and Cloudflare Worker; owner/operator Worker flags remain off until live migrations and release approval; physical charger commissioning remains open |
| 8. QA and release | Browser, responsive, authorization, build, deployment and rollback evidence | CI includes typecheck, unit/Worker tests, SQL/RLS tests, real-stack browser E2E, OCPP simulator lifecycle, Docker build and new 7-viewport screenshot audit; latest visual job and release review pending |

## Release tracks

### Track A — Render demo
- One all-in-one container serves Go, Network, Control, API and OCPP.
- Demo mode and simulator explicitly enabled.
- Use for preview, product walkthroughs and controlled integration testing.
- Not for unattended public charging: free service sleep/restart and ephemeral local state are incompatible with an always-on production CSMS.

### Track B — Vercel frontend + persistent backend
- Vercel serves the static frontend from the monorepo root build.
- A separately hosted persistent Node backend serves API and OCPP WebSockets.
- Set `VITE_API_URL` to the backend origin and configure exact allowed CORS origins.
- Do not move long-lived charger lifecycle assumptions into serverless functions without a separate load/reconnect/timeout proof.

### Production readiness gate
- Persistent database and backups, production auth, least-privilege secrets, server-side role checks, monitoring/alerts, stable domain/TLS, charger reconnection handling, payment provider verification/reconciliation, incident and rollback procedures.
- Real chargers and real money remain disabled until their specific security and operational gates are signed off.

## Cloudflare track (branch `migration/cloudflare`)

| Item | Status |
|---|---|
| OCPP 1.6J boot/heartbeat/status on Durable Objects | Live-tested (test endpoint) |
| Authorize/Start/Meter/Stop, RemoteStart/Stop, offline stop queue | Integration-tested, deployed to test endpoint |
| Customer API + web feature flag `VITE_CHARGING_API_URL` | Integration-tested, deployed to test endpoint; live browser check pending |
| Owner (Network) and operator (Control) APIs, onboarding and charger commands on Cloudflare | Implemented and integration-tested behind `OWNER_API` / `CONTROL_API`; flags remain off until migrations 0008/0009 are applied to the target live Supabase project and explicitly enabled |
| OCPP 2.0.1 on Cloudflare | Not started; Node CSMS remains the 2.0.1 path until the OCPP 1.6J physical pilot is accepted |
| Physical charger | Blocked (no hardware) — `docs/deployment/PILOT_ACCEPTANCE.md` |
| M8 RFID / card block / reservations / vouchers | Implemented and CI-tested on the Cloudflare migration branch; not applied to live Supabase |
| M8 stored-value wallet | Not implemented; decision and safe ledger gate documented in `docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md` |
| DOE external-station layer | Not implemented; blocked on owner-provided source file and written reuse permission |
| Production (routes, DNS, real payments) | Not approved |

## Progress updates

Update the milestone table only when evidence exists. Link PRs, CI runs, screenshots, deployment smoke tests and ADRs in the relevant task.
