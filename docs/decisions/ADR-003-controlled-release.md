# ADR-003: Controlled deployment lanes

- **Status:** Proposed — awaiting review and infrastructure prerequisites
- **Date:** 2026-12-13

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
