# Deploying AChargeX

AChargeX has two supported hosting shapes. They serve different purposes and should not be confused.

## A. Render — simplest all-in-one demo / preview

The root `Dockerfile` builds the web app and OCPP server into one image. The Node server serves the SPA and API from the same origin and accepts OCPP WebSockets. `render.yaml` configures demo mode and the simulator.

1. Sign in to Render using GitHub.
2. Choose **New → Blueprint** and select this repository and the branch you intend to preview.
3. Review the Blueprint resources and environment variables before applying.
4. Wait for the image build and deployment.
5. Verify the deployed URL:
   - `/healthz` responds healthy.
   - Go, Network and Control routes load directly and after refresh.
   - `/api/health` returns healthy.
   - Demo/simulator labels are visible.
   - OCPP WebSocket connection is tested only with a simulator or approved test charger.
6. Record the service URL, commit SHA, smoke-test result and known limitations in the release task.

**Free/demo limitations:** service sleep/restarts can interrupt charger WebSockets; in-memory/demo data may reset. Do not use this plan for public charging operations or production charger connectivity. Keep `DEMO_MODE=true` and simulator behavior explicit.

## B. Vercel — optional static frontend + separate backend

Vercel hosts the browser frontend only. The API, SSE and OCPP WebSocket service remain on a separately hosted Node backend (Render paid/always-on plan, VM or another persistent host).

### Vercel project configuration

- **Repository:** `Wachenanggo/AChargeX-`
- **Root Directory:** repository root (`.`), not `apps/web`. This is required because the web workspace imports `packages/shared` and uses the root npm workspace lockfile.
- **Install Command:** `npm ci --no-audit --no-fund`
- **Build Command:** `npm run build -w @achargex/web`
- **Output Directory:** `apps/web/dist`
- **Configuration:** root `vercel.json` provides SPA fallback routing.

Set these Vercel project environment variables for Preview and Production as appropriate:
```
VITE_API_URL=https://<your-persistent-backend-host>
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<public-anon-key>
VITE_GOOGLE_OAUTH=false
```
`VITE_*` values are bundled into browser assets. Never put service-role keys, JWT signing secrets, payment secrets or charger credentials in them.

### Backend requirements for the Vercel frontend

- Set backend `CORS_ORIGIN` to the exact trusted Vercel deployment/custom-domain origins; do not use wildcard CORS for authenticated production traffic.
- Configure `PUBLIC_APP_URL` and `PUBLIC_OCPP_URL` for the backend's actual public endpoints.
- Verify API, SSE and WebSocket paths from the Vercel-hosted frontend.
- Ensure the backend is long-running, persistent and sized for concurrent chargers. Test reconnects, heartbeat timeouts and rolling restarts.
- A Vercel frontend deployment does not deploy or operate the OCPP server.

## C. Always-on backend / VM

The existing `deploy/oracle` Docker Compose + Caddy setup can run the all-in-one image on a VM. Review the current files and Oracle account eligibility, network rules, domain, TLS, firewall and backup plan before use. An always-on VM is an option, not a guarantee of production readiness.

Before real charger operation, require durable database persistence, secure credentials, monitoring/alerting, backups, incident response, charger reconnect testing and a rollback plan.

## Supabase (accounts and durable data)

Use the existing `supabase/migrations` and RLS policies. Apply migrations through a reviewed staging process first. Configure:
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` on the backend only.
- `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` on the frontend build.
- Auth site URL and redirect allowlist for each deployed frontend origin.

Do not switch `DEMO_MODE=false` until auth, data persistence, role metadata, RLS and negative authorization tests pass.

## Mobile packaging

- PWA: open the HTTPS app URL in Safari and use **Share → Add to Home Screen**.
- Android: existing GitHub Actions workflow can produce a debug APK; configure only public Vite variables as repository variables.
- iOS: existing `codemagic.yaml` requires Apple signing/App Store Connect credentials held in Codemagic, not source control.

## Payments and real money

The repository currently documents the wallet as demo-only. Do not accept real payments until a provider adapter is implemented and reviewed, webhook signatures are verified server-side, idempotency/reconciliation/refunds are tested and capture is bounded by the authorization hold. Never store raw card numbers or CVVs.

## Release checklist

- [ ] Correct branch and commit recorded
- [ ] Typecheck, tests and build pass
- [ ] Docker image builds and container health check passes
- [ ] Direct SPA route refresh, API, SSE and OCPP paths tested
- [ ] Exact environment variables and CORS origins checked
- [ ] No secrets in Vite bundles, logs or repository
- [ ] Demo/live flags and simulator isolation verified
- [ ] Persistence, backups, monitoring and rollback verified for production
- [ ] UI screenshots/E2E inspected at required viewports
- [ ] Explicit approval received before production deployment
