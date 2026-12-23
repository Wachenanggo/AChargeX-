# ADR-005: Cloudflare as the target platform

- **Status:** Proposed. Records the direction already followed on `migration/cloudflare` since 2026-12-17; the maintainer's formal acceptance is pending.
- **Date:** 2026-12-23
- **Decision owners:** AChargeX maintainers

## Context

ADR-002 proposed an Oracle VM running the Node CSMS. Work since then moved to Cloudflare, following the
[migration plan](../cloudflare-ocpp-migration.md), but no ADR recorded the change. Documents therefore contradicted each other.

## Decision

1. The web app targets Cloudflare Pages.
2. OCPP 1.6J and the customer, owner and operator APIs run on a Cloudflare Worker with one Durable Object per charger.
3. Supabase holds the data, authentication and row-level security. The Worker does not use the service-role key.
4. The Node CSMS (`apps/ocpp`) stays as the local and demo server, the fallback, and the only OCPP 2.0.1 path until AX-OCPP-003.
5. The Render, Vercel, Northflank and VM configurations stay in the repository as options, not as the target.

## Consequences

- Two servers must keep the same behaviour. Shared rules live in `packages/shared`, and `web-worker-calls.ts` fixes the API contract.
- Free-plan quotas limit a public pilot; estimates are in [PILOT_ACCEPTANCE.md](../deployment/PILOT_ACCEPTANCE.md).
- This ADR does not approve a production deployment.

## Revisit when

The physical pilot fails on this platform, quotas or costs become unsuitable, or OCPP 2.0.1 cannot be supported.
