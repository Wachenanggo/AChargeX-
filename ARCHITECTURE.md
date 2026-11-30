# AChargeX Architecture Snapshot

> Snapshot of the repository at the engineering-foundation branch starting point. It is a map for future verification, not a substitute for reading the implementation.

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

## Known architecture questions to verify

1. Current rendered Go Home/Find components and why current mobile screenshots differ from target references.
2. Map provider configuration and the reported API-key error; confirm fallback and attribution.
3. Whether every owner/driver/admin route has matching server-side permission and RLS enforcement.
4. Payment provider implementation status; README and deployment notes indicate demo wallet only.
5. Whether real charger operation has been tested on physical hardware for both protocol versions.
6. Production persistence, backups, observability, rate limits and operational recovery.
7. Whether current branch protections and environment-specific deployment gates are configured.

Do not mark these as solved without code/test/provider evidence.
