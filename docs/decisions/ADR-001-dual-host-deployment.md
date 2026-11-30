# ADR-001: Separate demo hosting from frontend-CDN hosting

- **Status:** Proposed
- **Date:** 2026-11-30
- **Decision owners:** AChargeX maintainers

## Context

AChargeX includes a browser frontend, REST/SSE API and persistent OCPP WebSocket sessions. The repository already contains an all-in-one Docker image and Render Blueprint. The project also wants an optional Vercel frontend path.

## Decision

1. Keep the existing all-in-one Render deployment as the simplest demo/preview path. It serves web, API and OCPP from one origin.
2. Add Vercel as an optional static frontend deployment. It builds the existing `apps/web` workspace from the monorepo root and publishes `apps/web/dist`.
3. Keep API and OCPP on a separately hosted Node backend. Configure `VITE_API_URL` and exact backend CORS origins.
4. Do not treat a frontend deployment as proof that OCPP is production-ready.
5. Production chargers require an always-on backend, durable data, monitoring and recovery procedures. A sleeping demo service is not an operational CSMS.

## Consequences

- No duplicate frontend or backend implementation is introduced.
- Render can be used without Vercel; Vercel is optional.
- The Vercel project must use the repository root as its Root Directory so npm workspaces and `packages/shared` are available.
- Preview builds require public Vite variables at build time; secrets remain server-side.
- Provider dashboard setup and actual preview deployment require maintainer credentials and are not performed by this repository change.

## Rejected alternatives

- **Vercel-only for the whole platform:** does not meet the current long-lived CSMS process assumptions without a separately proven architecture.
- **Split every service immediately:** adds operational complexity before the current app and deployment are fully audited.
