> **ARCHIVED 2026-12-23. Historical evidence, not current status or instructions.** The Oracle VM plan was replaced by Cloudflare ([ADR-005](../decisions/ADR-005-cloudflare-target-platform.md)).

# AChargeX free-first pilot deployment plan (historical draft)

> **Superseded for the active Cloudflare migration.** This document describes the earlier Pages + Oracle VM + Node CSMS design on `claude/nice-meitner-26a3s1`. The active target is Cloudflare Pages + Workers/Durable Objects + Supabase on `migration/cloudflare`, with Node CSMS retained as fallback. Use `docs/deployment/CLOUDFLARE_WORKERS.md` and `docs/cloudflare-ocpp-migration.md` for current Cloudflare setup. Do not provision Oracle or use this branch/config as the current go-live path without a new architecture decision.

**Status:** Planned; not deployed or externally verified  
**Target:** supervised 1–10 charger pilot  
**Branch:** `claude/nice-meitner-26a3s1`

This plan minimizes fixed monthly hosting cost while keeping the website, API/OCPP service, identity/data service, and payment provider responsibilities separate. Free-tier eligibility, capacity, limits, terms, and availability can change. Recheck vendor terms before provisioning.

## 1. Target architecture

| Component | Pilot choice | Responsibility | Important limitation |
|---|---|---|---|
| Driver/Network/Control static web build | Cloudflare Pages Free | Serve the PWA/static frontend | Static hosting only; it does not host the OCPP CSMS |
| API + OCPP 1.6J/2.0.1 | Oracle Cloud Always Free Ampere A1 VM, if available and eligible | Run the existing root Docker image via `deploy/oracle/docker-compose.yml` | Single VM, no uptime SLA; capacity may be unavailable; free-tier terms can change |
| TLS and reverse proxy | Existing Caddy service in Compose | HTTPS, API/SSE and WSS reverse proxy | Requires public DNS and inbound TCP 80/443 |
| Database/Auth | Supabase Free initially | PostgreSQL, Auth, RLS and application records | Free projects can pause; no automatic production backup guarantee; upgrade before relying on it for paid public service |
| DNS | DuckDNS temporary hostname | Point a hostname to the VM public IP | Suitable for pilot only; use a business-controlled domain for public commercial service |
| Payments | PayMongo merchant account after approval | Dynamic QR Ph checkout and server-verified payment events | Fees and product eligibility apply; standard merchant checkout does not automatically imply marketplace split settlement |

Do not treat free-tier hosting as a production uptime commitment. A supervised pilot must have a person able to respond to charger/backend/network failures.

## 2. Before provisioning

1. Confirm Oracle account eligibility and home region. Oracle may require identity/card verification. Do not select a paid shape or paid storage by accident.
2. Check current Always Free compute/storage allowances and region capacity in Oracle's console. A commonly documented Ampere A1 maximum is 4 OCPUs/24 GB RAM equivalent, but this plan's proposed pilot allocation is **2 OCPUs/12 GB**. Confirm the current allowance and estimated monthly usage in the console before creating the VM.
3. Confirm the selected Ubuntu image is ARM64/AArch64.
4. Confirm the repository Dockerfile, Node dependencies, and all runtime packages build and run on ARM64. Build natively on the VM for the first pilot; do not assume an x86-built image is portable.
5. Create Cloudflare and Supabase accounts. Use Singapore region for Supabase if offered and appropriate for the project; record the actual selected region.
6. Obtain a DuckDNS hostname, or use a domain already controlled by the operator. Keep the DuckDNS token outside Git and deployment logs.

## 3. Cloudflare Pages frontend

Connect the GitHub repository `Wachenanggo/AChargeX-` to Cloudflare Pages.

- Production branch: `claude/nice-meitner-26a3s1`
- Root directory: repository root
- Build command: `npm ci --no-audit --no-fund && npm run build -w @achargex/web`
- Build output: `apps/web/dist`
- Framework preset: None / Vite

Build-time variables (public browser configuration only):

- `VITE_API_URL=https://<backend-hostname>`
- `VITE_SUPABASE_URL=<project-url>` when Supabase is configured
- `VITE_SUPABASE_ANON_KEY=<publishable-or-anon-key>` when Supabase is configured
- `VITE_GOOGLE_OAUTH=false` until OAuth redirect configuration and real auth have been tested

The Vite variables are public. Never place service-role, payment, JWT signing, charger, or webhook secrets in Pages variables used by the frontend build.

After the first deployment, copy the exact production Pages origin into backend `CORS_ORIGIN`. Do not use wildcard CORS for a live environment. Preview deployments should not be trusted origins for live credentials.

## 4. Oracle VM and network

Proposed starting VM: Ubuntu 24.04 ARM64, 2 OCPUs, 12 GB RAM, 50 GB boot volume, subject to the current Always Free allowance and console estimate. This is a starting allocation, not a tested capacity claim.

At the Oracle VCN/security-list or NSG layer, allow only:

| Port | Source | Purpose |
|---|---|---|
| TCP 22 | Administrator's fixed public IP only | SSH administration |
| TCP 80 | Internet | Caddy HTTP redirect / ACME validation |
| TCP 443 | Internet | HTTPS, API/SSE and OCPP WSS |

Do not expose 8080, PostgreSQL, Docker, SSH to the whole internet, or any internal management port. Apply host firewall rules as a second layer, but remember Docker-published ports can bypass some UFW filtering; enforce ingress at the cloud network layer too.

Use SSH keys, disable password SSH and root SSH login, keep the OS patched, and restrict administrative access. If the administrator's IP changes, update the SSH allowlist deliberately rather than opening SSH globally.

## 5. Existing repository deployment

The repository already contains:

- `Dockerfile` — builds the web app and OCPP/API service in one image.
- `deploy/oracle/docker-compose.yml` — application and Caddy services.
- `deploy/oracle/Caddyfile` — HTTPS reverse proxy and WebSocket support.
- `deploy/oracle/.env.example` — public backend hostname.

On the VM, clone the intended branch:

```sh
git clone --branch claude/nice-meitner-26a3s1 https://github.com/Wachenanggo/AChargeX-.git
cd AChargeX-
cp apps/ocpp/.env.example apps/ocpp/.env
cp deploy/oracle/.env.example .env
chmod 600 .env apps/ocpp/.env
```

Set root `.env`:

```env
OCPP_DOMAIN=<backend-hostname>
```

Configure `apps/ocpp/.env` using the actual app/API contract. For the initial demo-only deployment:

```env
PORT=8080
PUBLIC_OCPP_URL=wss://<backend-hostname>/ocpp
PUBLIC_APP_URL=https://<pages-project>.pages.dev
CORS_ORIGIN=https://<pages-project>.pages.dev
DEMO_MODE=true
SIMULATOR=true
ALLOW_UNREGISTERED_CHARGERS=false
ALLOW_DEMO_PAYMENT_ON_REAL=false
```

Leave Supabase server credentials empty until a Supabase project exists. Add them only to the server-side `apps/ocpp/.env`; never commit the file. Keep `DEMO_MODE=true` until the live auth/RLS/authorization release gate is passed. Never attach real chargers to demo mode.

Validate and start from the repository root:

```sh
docker compose --env-file .env -f deploy/oracle/docker-compose.yml config
docker compose --env-file .env -f deploy/oracle/docker-compose.yml up -d --build
docker compose --env-file .env -f deploy/oracle/docker-compose.yml ps
docker compose --env-file .env -f deploy/oracle/docker-compose.yml logs --tail=200 ocpp
curl -i https://<backend-hostname>/healthz
```

The first build should run on the ARM64 VM. Confirm that the image builds, the container health check succeeds, and the service is reachable before configuring the public frontend.

## 6. Supabase setup

1. Create a dedicated pilot Supabase project. Do not reuse a personal or unrelated production project.
2. Review the existing migration files and RLS policies before applying them.
3. Apply migrations in order using the Supabase CLI or SQL Editor, following the repository's migration process. Do not assume a single initial migration is the complete current schema; inspect the branch's full `supabase/migrations` directory.
4. Test RLS with separate driver, charger-owner, station-operator and admin accounts. Include negative tests for cross-organization and cross-station access.
5. Set frontend URL + anon/publishable key as Vite public build variables.
6. Set `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` only on the backend host.
7. Keep demo mode enabled until auth, profile provisioning, server-side role enforcement, RLS, persistence and recovery have been tested.

Supabase Free can pause inactive projects and does not provide the backup/uptime characteristics required for a paid public charging service. Plan and test off-platform backups; upgrade before production reliance.

## 7. Payment integration is a separate release

Do not use a personal GCash/bank QR as proof of payment for automated charger authorization. Do not accept customer screenshots as payment confirmation.

For the pilot, investigate PayMongo dynamic QR Ph under an approved AChargeX merchant account. Before implementation, confirm in writing that the merchant account and intended charging service are eligible. The backend must:

- Create a unique payment reference for each charging checkout.
- Validate the expected amount, currency, reference and provider status.
- Verify provider webhook signatures using the documented algorithm.
- Make webhook processing idempotent.
- Persist payment state and audit events.
- Authorize the charger only after a verified successful payment.
- Bound the charging authorization by the paid amount and tariff.
- Reconcile provider transactions against session and meter records.
- Handle charger offline, start failure, interrupted session, expiry and refund paths.
- Never trust browser redirects, client-side success messages or screenshots.

Because AChargeX supports mixed charger ownership, record owner, operator, platform fee, payment fees, taxes, refunds and settlement obligations separately. Do not assume standard QR Ph checkout automatically supports marketplace split payments or payouts. Obtain provider approval for the legal funds flow and partner settlement model before collecting customer money for third-party owners. Do not operate an unapproved stored-value wallet or hold partner funds without appropriate provider/legal review.

## 8. Pilot release gates

The pilot can be considered technically ready for supervised testing only after evidence exists for:

- ARM64 Docker build and runtime.
- Caddy TLS, HTTPS API, SSE and OCPP WSS.
- Exact CORS origin and no public internal ports.
- Health check and recovery after container/VM restart.
- Simulator isolation from physical charger identities.
- Registered charger identity and authentication; unknown chargers rejected.
- OCPP 1.6J and 2.0.1 boot, heartbeat, status, authorization, transaction and meter flows.
- Supabase auth, RLS, cross-tenant negative tests and data persistence.
- Backup restore test.
- Payment test-mode webhook verification, idempotency and reconciliation before live keys.
- Security review, monitoring, incident contact and rollback procedure.

A successful `/healthz` response alone is not proof of OCPP interoperability, payment correctness, or production readiness.

## 9. Rollback and operations

- Keep the last known-good image/commit available.
- Record deployed commit SHA and migration version.
- Back up the database and deployment configuration off-host; protect environment files as secrets.
- Test database restore and host rebuild before onboarding real chargers.
- To roll back application code, deploy the previous known-good commit/image without rolling back database migrations unless a reviewed, compatible rollback exists.
- Do not delete or rewrite financial, payment, meter, audit or settlement history during rollback.
- Maintain a manual customer/charger support procedure for outages.

## 10. Cost model

The target is **$0 monthly infrastructure only while all selected free-tier limits and eligibility conditions are met**. It is not a guaranteed $0 commercial operating cost. Domain, electricity, connectivity, payment processing, taxes, backups, monitoring, SMS, hardware and support may cost money. Free tiers can change or become unavailable. Re-check vendor terms and console estimates before provisioning.

## 11. Current status

This document is a deployment runbook only. It does not mean an Oracle account/VM, Cloudflare project, Supabase project, DNS record, PayMongo merchant account, payment integration, or live charger has been configured or verified.
