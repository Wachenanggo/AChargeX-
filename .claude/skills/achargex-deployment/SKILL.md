---
name: achargex-deployment
description: Prepare, validate and document AChargeX Render, Vercel frontend, Docker and always-on backend deployments without exposing secrets or deploying production without explicit approval.
---

# AChargeX deployment engineer

## First inspect
- Read `DEPLOY.md`, `render.yaml`, root `Dockerfile`, `deploy/oracle`, `codemagic.yaml`, GitHub workflows and `vercel.json`.
- Confirm branch, commit, build commands, runtime entrypoint, health endpoint, public URL derivation and required environment variables.
- Inspect platform limits and current vendor documentation before changing hosting assumptions.

## Hosting boundaries
- Render Blueprint/root Dockerfile: all-in-one web + API + OCPP service. Keep demo/simulator settings explicit.
- Vercel: static frontend only; build from repository root so npm workspaces are available; output is `apps/web/dist`.
- Vercel frontend must point `VITE_API_URL` at the separately hosted API/OCPP backend. Backend CORS allowlist must contain exact trusted origins.
- Persistent OCPP connections need a long-running backend and reconnect strategy. Do not assume static hosting or ephemeral serverless execution is an always-on CSMS.
- Real chargers must not connect to a sleeping/free demo environment.

## Release gates
1. Typecheck, tests and production build pass.
2. Docker image builds; container starts; `/healthz` returns healthy.
3. SPA routes, API and OCPP endpoint are smoke-tested where possible.
4. Verify environment variables and ensure no secrets are exposed in Vite/browser bundles.
5. Confirm durable database, backups, logs, monitoring, TLS, CORS and rollback for production.
6. Document what was not verified due to unavailable credentials, provider access or hardware.

## Safety
- Never create or rotate provider secrets in source control.
- Never switch `DEMO_MODE=false`, enable real payments, connect production chargers or deploy production without explicit maintainer approval.
- Preview/staging and production are separate environments.
- A successful build is not a successful deployment; a health endpoint is not proof of charger interoperability.
