# AChargeX Architecture

**Purpose:** how the system in this repository is built. Checked against source on 2026-12-23.
Readiness and live state are in [PROJECT_STATUS.md](PROJECT_STATUS.md); decisions are in [docs/decisions](docs/decisions/README.md).

## Topology

```
Go · Network · Control ── apps/web (React, Vite, Tailwind, PWA/Capacitor)
          │
          │  apps/web/src/lib/api.ts picks the backend for each call
          │
   ┌──────┴───────────────────────────┐
   ▼ target                           ▼ demo, fallback, OCPP 2.0.1
apps/ocpp-worker                   apps/ocpp
Cloudflare Worker                  Node CSMS + simulator
REST /api/*                        REST /api/* + SSE
one Durable Object per charger     in-memory state
OCPP 1.6J                          OCPP 1.6J and 2.0.1
   │                                  │
   └──────────────┬───────────────────┘
                  ▼
       Supabase: Postgres + RLS + Auth
       (Realtime: change signal to the browser)

packages/shared: domain rules, OCPP-J framing, credentials, web ↔ Worker call list
```

## Workspace map

| Path | Responsibility |
|---|---|
| `apps/web` | Go, Network and Control UI |
| `apps/ocpp-worker` | Target backend: chargers, customer, owner and operator APIs, payment and notification jobs |
| `apps/ocpp` | Node CSMS, REST/SSE API and simulator |
| `packages/shared` | Shared rules and protocol core |
| `supabase` | Migrations, seed, SQL and RLS tests |
| `render.yaml`, `Dockerfile`, `deploy/oracle` | All-in-one Node container |
| `vercel.json`, `netlify.toml` | Static frontend options |
| `codemagic.yaml`, `.github/workflows` | Mobile builds, CI, GitHub Pages |

## Trust boundaries

- The browser is never the authority for roles, ownership, charger state, meter values, payment state or totals.
- The charger is the authority for protocol state. A remote command is pending until it answers, times out or is offline; a session is active only after the charger reports the start.
- On the Worker, state changes go through SQL functions that check both the user's token and the Worker token. The Worker does not use the Supabase service-role key.
- The Node service uses the service-role key, on the server only.
- Payment is confirmed only by a verified server-side provider event, not a browser redirect.
- Test identities (`SIM-*` on Node, `CF-TEST-*` on the Worker) stay separate from physical chargers.
- Scanning a QR code only navigates.

## Current behaviour

- **Products:** separate route trees in `apps/web/src/App.tsx`. Network is limited to the owner's stations; Control is for staff. They share a backend, not permissions.
- **Backend selection:** `VITE_CHARGING_API_URL` sends customer calls to the Worker; `VITE_OWNER_API_ON_WORKER` and `VITE_CONTROL_API_ON_WORKER` add the other two. The 60 calls are listed in `packages/shared/src/web-worker-calls.ts` and tested on both sides.
- **Worker flags** (`apps/ocpp-worker/wrangler.jsonc`): the test environment has `CUSTOMER_API`, `OWNER_API` and `CONTROL_API` on. The production environment has only `CUSTOMER_API` on. Payment and notification jobs are off in both.
- **Live updates:** Supabase Realtime signals a change and the page reloads through the API ([ADR-003](docs/decisions/ADR-003-live-updates-on-cloudflare.md)). Node uses SSE.
- **Payments:** gateway-neutral checkout, signed webhooks, settlement, refunds and reconciliation. A sandbox gateway and an unproven, disabled PayMongo adapter exist. There is no stored customer balance. What AChargeX owes station owners is an append-only ledger ([settlements](docs/payments/OWNER_SETTLEMENTS.md)).
- **Notifications:** queued in the database and sent by the Worker's scheduled job. The default provider only logs.
- **Map:** Leaflet with OpenStreetMap tiles and Nominatim search, no API key. The list works if tiles fail. The public services give no uptime guarantee.

## Known limits

| Limit | Task |
|---|---|
| OCPP 2.0.1 is only on Node | AX-OCPP-003 |
| No OCPP frame log or unregistered-charger list on the Worker | AX-CTL-001 |
| Eviction and hibernation of Durable Objects not exercised by a real eviction | AX-OCPP-002 |
| Realtime checks permissions per subscriber, so it suits a small pilot | AX-QA-004 |
| Public map services | AX-GO-002 |
| Node keeps sessions in memory; a restart loses them | Fallback and demo use only |

More detail: [design index](docs/design/README.md).
