# AChargeX Architecture Snapshot

> Updated 2026-12-19 against `migration/cloudflare`. Detailed route and integration evidence: `docs/architecture/ROUTE_AND_INTEGRATION_AUDIT.md`; design token and primitive inventory: `docs/architecture/DESIGN_SYSTEM_AUDIT.md`.

## Product topology

```
AChargeX Go ───────┐
AChargeX Network ──┼── apps/web (React + Vite + Tailwind + PWA/Capacitor)
AChargeX Control ──┘                │
                                    │ REST + SSE
                                    ▼
                         apps/ocpp (Node CSMS)
                          │           │
                    WebSocket      Supabase mirror/auth
                    /ocpp/:id          │
                          │             ▼
                    OCPP 1.6J / 2.0.1  Supabase schema + RLS

             packages/shared: domain rules + OCPP-J RPC contracts
```

## Workspace map

| Path | Responsibility |
|---|---|
| `apps/web` | Go, Network and Control UI; Vite/React/Tailwind; PWA and Capacitor |
| `apps/ocpp` | Node CSMS; OCPP WebSocket endpoint; REST/SSE API; simulator |
| `packages/shared` | Shared domain/business rules and runtime-agnostic OCPP-J RPC core |
| `supabase` | SQL migrations, seed and RLS checks |
| `deploy/oracle` | VM/container deployment and Caddy |
| `render.yaml`, root `Dockerfile` | All-in-one Render/portable container path |
| `codemagic.yaml`, GitHub Actions | Mobile build automation |
| `.claude/skills` | UI/UX, OCPP/EVSE and quality instructions |

## Runtime and trust boundaries

- Browser UI is a client; it must not be the authority for roles, ownership, charger state, meter values, payment state or session totals.
- OCPP server is the authority for charger-reported protocol state and session transitions.
- A remote command is pending until the charger returns CALLRESULT/CALLERROR or the request times out/offlines.
- A charging session is not active until the charger reports the start event/transaction.
- Simulator identities use `SIM-` and must remain isolated from physical charger identities and sessions.
- Supabase service-role credentials are server-only; never expose them through `VITE_*` or browser bundles.
- QR resolution navigates to a station/connector; scanning alone must not authorize charging or mark payment successful.
- Real payment confirmation must come from verified server-side provider events, not a browser redirect.

## Deployment topology

### Render all-in-one
Root Dockerfile builds web and OCPP server; OCPP process serves the built SPA and API from one origin. `render.yaml` currently configures demo/simulator mode. This is a demo/preview path, not an always-on production CSMS.

### Vercel frontend + backend
Vercel is configured as a static frontend host only. API and OCPP remain on a separately hosted long-running Node service. Frontend uses `VITE_API_URL`; backend CORS must allow the exact Vercel origin. Render or a VM can be that backend, depending on uptime requirements.

## Current Cloudflare implementation (verified in source and CI)

- `apps/ocpp-worker` is a separate Cloudflare Worker with one Durable Object per charger identity. The current Worker path supports OCPP 1.6J; the Node service remains the reference/fallback and supports 1.6J plus 2.0.1.
- `apps/web/src/App.tsx` renders Go, Network and Control as distinct route trees. Network is owner-scoped; Control is the operator/administrator CSMS. They share the domain/backend, not a combined permission boundary.
- `apps/web/src/lib/api.ts` selects Node vs Worker per path/method. Customer API, Network API and Control API are separate opt-in flags. In `apps/ocpp-worker/wrangler.jsonc`, `CUSTOMER_API=true`, while `OWNER_API=false` and `CONTROL_API=false` pending live database migration and release approval.
- Worker migrations 0008–0016 add owner, Control, Realtime, vehicle, payments, ID-tag, reservation and voucher functionality. These migrations are tested in local Postgres CI; this does not mean all have been applied to the live Supabase project.
- Network and Control Worker implementations exist and have local real-stack integration coverage. Production routing is not enabled. Control on the Worker does not currently provide an OCPP frame log or an unregistered-charger list.
- The Go Find map uses Leaflet + OpenStreetMap tiles and Nominatim place search; it does not require a Google Maps API key. Tile failure shows a warning while list/search remains available. Public OSM services are not a production SLA.
- Cloudflare live updates use Supabase Realtime as a change signal and reload authorized rows through the API. The Node backend uses SSE.
- Payments are gateway-neutral and include webhook verification contracts, settlement/refund/reconciliation paths and DEMO support. No real gateway is enabled. Stored-value wallet/top-up capability is not implemented and is intentionally gated on legal/product approval.

## Remaining architecture questions and release gates

1. Capture fresh browser screenshots and inspect Go, Network and Control at mobile, tablet and desktop sizes; source audit is not visual sign-off.
2. Apply and verify the remaining required Supabase migrations on the target live project before enabling Worker Network/Control/payment flags.
3. Verify Cloudflare Realtime against the real Supabase service after migration 0010 is live.
4. Choose and configure a real payment provider only after webhook, settlement, refund, reconciliation and operational approvals; keep real-money paths disabled until then.
5. Test with a physical OCPP charger. OCPP 2.0.1 remains on the Node service until the 1.6 physical pilot is accepted.
6. Complete backup/restore, monitoring, usage/load limits, incident response and rollback evidence before production routing.
7. Obtain an authorized DOE station dataset and explicit reuse terms before importing external station data.

Do not mark these as solved without code/test/provider evidence.
