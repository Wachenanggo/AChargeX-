# ADR-002: Free-first hosting and security boundaries for the AChargeX pilot

- **Status:** Superseded in part by [ADR-005](ADR-005-cloudflare-target-platform.md) (the Oracle VM and Caddy backend). The payment, demo-isolation and Supabase boundaries still apply.
- **Date:** 2026-12-07
- **Decision owners:** AChargeX maintainers

## Context

AChargeX targets an initial supervised network of 1–10 chargers, with a mix of platform-owned and partner-owned chargers and prepaid customer checkout. The project needs low fixed cost while preserving persistent OCPP connections, tenant isolation and trustworthy payment authorization.

A free static website host cannot run the OCPP CSMS. Free backend/database tiers may sleep, pause, have no uptime SLA or lack production backup guarantees. Mixed ownership also introduces merchant-of-record, settlement and partner-fund handling questions that are not solved by a QR code alone.

## Proposed decision

1. Host the static PWA on Cloudflare Pages Free.
2. Use the existing root Docker image and `deploy/oracle/docker-compose.yml` on an Oracle Cloud Always Free Ampere VM if account eligibility and capacity permit.
3. Use Caddy for TLS and reverse proxy to the existing API/OCPP service.
4. Use Supabase Free only for development/supervised pilot validation; upgrade before relying on it for paid public operations.
5. Use a temporary DNS hostname for pilot setup; adopt a business-controlled domain before commercial operation.
6. Integrate a provider-approved merchant payment flow (candidate PayMongo dynamic QR Ph) only after merchant eligibility and funds flow are approved.
7. Keep demo mode, simulator and real charger/payment operation explicitly separated.

## Consequences

- Fixed monthly hosting can be zero while all free-tier limits and eligibility conditions remain satisfied; this is not guaranteed and does not include connectivity, electricity, domains, transaction fees, backups or support.
- The OCPP service remains on a persistent VM rather than a sleeping static/serverless host.
- The initial VM is a single point of failure and is suitable only for a supervised pilot with a recovery plan.
- A standard merchant QR payment does not by itself solve partner sub-merchant onboarding or split payouts.
- AChargeX must maintain separate owner/operator records and a reconciled financial ledger before third-party settlement.
- Production readiness requires security, backup/restore, payment, charger interoperability and operational gates documented in the deployment and security plans.

## Alternatives considered

- **Render Free all-in-one:** convenient for demo, but sleeping/restarts and ephemeral local state are unsuitable for physical chargers requiring persistent connectivity.
- **Vercel Hobby:** static frontend hosting only and its Hobby terms restrict commercial use; not selected as the commercial pilot frontend.
- **Cloudflare Pages + paid VPS + Supabase Pro:** preferred upgrade path once real customer payments or uptime commitments begin.
- **Personal QR transfer:** rejected for automated charging authorization because screenshots/manual transfers do not provide a trustworthy server-verifiable session payment flow.

## Revisit when

- Oracle Always Free capacity/account eligibility is unavailable.
- The pilot begins collecting real customer payments.
- Third-party charger owners require automated payouts.
- Availability commitments, charger count, telemetry volume or data-retention requirements increase.
- Provider pricing or free-tier terms change.
