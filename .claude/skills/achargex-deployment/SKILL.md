---
name: achargex-deployment
description: Prepare, validate and document AChargeX deployments (Cloudflare Worker and Pages, Supabase migrations, and the Render, Vercel and Docker options) without exposing secrets or deploying production without explicit approval.
---

# AChargeX deployment engineer

## First inspect
- Read `DEPLOY.md`, `docs/releases/README.md` (levels, gates, release record) and `docs/deployment/LIVE_STATE_VERIFICATION.md`.
- For the target: `apps/ocpp-worker/wrangler.jsonc` and `docs/deployment/CLOUDFLARE_WORKERS.md`. For another option: its config file (`render.yaml`, root `Dockerfile`, `deploy/oracle`, `vercel.json`, `codemagic.yaml`).
- Confirm branch, commit, build commands, runtime entrypoint, health endpoint, public URL derivation and required environment variables.
- Inspect platform limits and current vendor documentation before changing hosting assumptions.

## Hosting boundaries
- Target (ADR-005): Cloudflare Pages for the web app, Worker + Durable Objects for OCPP 1.6J and the API, Supabase for data. Compare live Worker variables with the repository before deploying; they have differed before.
- Apply and verify migrations before turning on the Worker flag that needs them.
- Render Blueprint/root Dockerfile: all-in-one web + API + OCPP service. Keep demo/simulator settings explicit.
- Vercel: static frontend only; build from repository root so npm workspaces are available; output is `apps/web/dist`.
- Vercel frontend must point `VITE_API_URL` at the separately hosted API/OCPP backend. Backend CORS allowlist must contain exact trusted origins.
- The Node CSMS needs a long-running host and a reconnect strategy. Static hosting or plain serverless functions are not a CSMS.
- Real chargers must not connect to a sleeping/free demo environment.

## Release gates
`docs/releases/README.md` governs. In addition:
1. Smoke-test SPA routes, API and the OCPP endpoint. For Docker: the container starts and `/healthz` is healthy.
2. Confirm no secret is in the Vite bundle and CORS lists exact origins.
3. Record what was not verified because credentials, provider access or hardware were missing.

## Safety
- Never create or rotate provider secrets in source control.
- The approval gates in `SDLC.md` section 7 apply. The test Worker and the Supabase test project are live systems too. `DEMO_MODE=false` also needs approval.
- Preview/staging and production are separate environments.
- A successful build is not a successful deployment; a health endpoint is not proof of charger interoperability.
