# ADR-004: Controlled deployment lanes

- **Status:** Proposed — awaiting review and infrastructure prerequisites
- **Date:** 2026-12-13
- **Origin:** written as "ADR-003" in PR #2; renumbered on 2026-12-23 because ADR-003 is the live-updates decision.
- **Conflict:** the Docker-host and self-hosted-runner parts disagree with [ADR-005](ADR-005-cloudflare-target-platform.md). Only the promotion lanes (`develop` → `main`) remain open for a decision, under AX-DEP-005.

## Context

AChargeX has a frontend, a Node.js OCPP service, durable Supabase data, and a demo deployment. A push-triggered production release without environment separation creates avoidable risk for physical chargers and payment records.

## Decision

Use pull-request promotion through `develop` (staging) and `main` (production). Keep CI separate from deployment. Staging and production deploy only on distinct self-hosted Linux runners, and production uses a protected GitHub Environment approval gate. GitHub Pages publishes from `main` only.

Keep the existing Node OCPP service on an always-on Docker host. Use separate Supabase projects and host-local secret configuration per environment. Keep Render demo-only.

## Consequences

- Releases become reviewable and auditable.
- Deployment requires two separately secured Docker hosts/runners and GitHub Environment configuration.
- This ADR does not claim infrastructure is provisioned or the system is production-ready.
- Database migrations, charger session reconciliation, and payment verification remain explicit release gates.
