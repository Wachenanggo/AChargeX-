# Deploying AChargeX

AChargeX supports three hosting shapes for different stages.

## Test from GitHub (no other accounts needed)

Static hosts can only serve the website. The API, OCPP chargers and simulator need a running Node server. GitHub covers both:

| Option | What runs | Setup | URL |
|---|---|---|---|
| **GitHub Pages** | Website only. "Preview mode": browse stations, details, Garage; charging disabled and labelled | Once: Settings → Pages → Source: **GitHub Actions**. Then every push publishes it (`.github/workflows/pages.yml`) | `https://wachenanggo.github.io/AChargeX-/` |
| **GitHub Codespaces** | Everything: website + API + OCPP + simulator (full charging, Network, Control) | Repo → **Code → Codespaces → Create codespace**. It builds and starts by itself (`.devcontainer/`, `scripts/codespace-start.sh`) | Opens automatically, `https://<codespace>-8080.app.github.dev` |

- **Pages + a backend:** set repository variable `VITE_API_URL` (Settings → Secrets and variables → Actions → Variables) to a running backend, e.g. your Render URL. Re-run the Pages workflow. The backend's `CORS_ORIGIN` must allow `https://wachenanggo.github.io` (`*` in the demo).
- **Codespaces:** the free tier for personal accounts is limited (monthly core-hours) and codespaces stop when idle. Port 8080 is private to your GitHub account by default; to share it, set the port's visibility to Public in the Ports panel. Stop the codespace when you're done.
- **Same build elsewhere:** Vercel (`vercel.json`) and Netlify (`netlify.toml`) use the same website build at `/`. Cloudflare Pages: build command `npm ci && npm run build -w @achargex/web`, output `apps/web/dist`. All of them take `VITE_API_URL` the same way. A sub-path host sets `BASE_PATH=/<path>/` at build time.

## A. Render — demo / preview

The root `Dockerfile` builds the web app and OCPP server into one image. `render.yaml` configures demo mode and the simulator. Deploy through Render Blueprint and verify `/healthz`, direct SPA route refresh, API health, and simulator labels.

Free/demo services may sleep or restart and interrupt charger WebSockets; demo data may reset. Do not use this plan for physical chargers that need continuous connectivity or public charging operations.

### Staff passcode (public demo)
On the public demo, the driver views are open to everyone. Owner, operator and admin views are locked. `render.yaml` sets `DEMO_STAFF_PASSCODE` with `generateValue: true`, so Render creates a random passcode.
- **Find it:** Render → achargex → **Environment** → `DEMO_STAFF_PASSCODE` (tap the eye icon). If it's empty on an older service, type your own value and save.
- **Use it:** in the app, open **Account → Demo mode**, enter the passcode, then pick Charger owner, Station operator or Administrator. The unlock lasts 7 days on that device. Changing the passcode signs out every device.

### How to test online
1. **By hand:** open the app URL. As a driver, charge from Find → station → Available connector → ₱500 → Authorize, then Stop. Check the receipt.
2. **Automatically (from GitHub, no computer needed):**
   1. Optional: add a repository secret `DEMO_STAFF_PASSCODE` (GitHub → Settings → Secrets and variables → Actions) with the same value as on Render, so the operator test is included.
   2. GitHub → **Actions → Live smoke test → Run workflow**. Paste your app URL, e.g. `https://achargex.onrender.com`.
   3. It waits for the app to wake up, then runs the charging, QR, guest, staff-lock and Control flows and the 7-viewport screen check. Results are in the run summary. The screenshots are in the `live-smoke-screenshots` artifact.

## B. Vercel — static frontend only

Vercel hosts the browser frontend; API, SSE, and OCPP remain on a separate long-running Node backend.
- Root Directory: repository root (`.`), not `apps/web`.
- Install: `npm ci --no-audit --no-fund`.
- Build: `npm run build -w @achargex/web`.
- Output: `apps/web/dist`.
- Root `vercel.json` provides SPA fallback routing.

Set `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_GOOGLE_OAUTH` for the intended environment. VITE values are public browser assets. Never expose service-role keys, JWT signing secrets, payment secrets, or charger credentials. Backend CORS must allow exact trusted frontend origins.

## Free-first 1–10 charger pilot

The recommended low-fixed-cost pilot architecture, exact Cloudflare Pages + Oracle VM + Supabase setup, limitations and release gates are documented in [the free-first deployment runbook](docs/deployment/FREE_FIRST_DEPLOYMENT.md). Security controls and verification gates are in the [AChargeX security plan](docs/security/SECURITY_PLAN.md). The hosting decision is recorded in [ADR-002](docs/decisions/ADR-002-free-first-pilot-hosting.md).

This is a plan, not evidence that any provider account, VM, payment integration or physical charger has been configured or verified. Keep demo mode enabled until the release gates pass.

## C. Portable single-host deployment — local VM or cloud VM

The same root Docker image runs on an always-on Linux VM, mini PC, or VPS. Compose and Caddy provide the web/API/OCPP service and HTTPS/WSS termination. See [deploy/oracle/README.md](deploy/oracle/README.md). The historical folder name does not make the stack Oracle-specific.

Local hosting may require router port forwarding and a reachable public IP; CGNAT may require a verified tunnel or relay. Include power, UPS, internet, domain, and maintenance costs. A single host is not highly available.

## Supabase and durable data

Use the existing `supabase/migrations` and RLS policies. Apply migrations through a reviewed staging process. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are backend-only; `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are public frontend configuration. Do not switch `DEMO_MODE=false` until auth, persistence, role metadata, RLS, and negative authorization tests pass.

### Switch-over checklist (Render, free plan)
1. Create the Supabase project (Singapore region). Run `supabase/migrations/0001_init.sql` in the SQL Editor. Optional DEMO stations: run `supabase/seed.sql`.
2. In Render → achargex → Environment, set the four Supabase keys listed in `render.yaml`:
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (public)
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (secret, dashboard only)
3. Keep `DEMO_MODE=true` for the first deploy so the app stays usable, then confirm `GET /api/config` shows `supabaseConfigured: true`.
4. Sign up with a test account, confirm a `profiles` row with role `driver`, then set `DEMO_MODE=false` and redeploy.
5. Negative checks: a driver token gets 403 on `/api/control/overview`; the demo role header is ignored; the Account page no longer offers the demo role switch.
6. Record the evidence in `TASK.md`.

## Payments and real money

The wallet remains demo-only until a provider adapter is implemented and reviewed, webhook signatures are verified server-side, idempotency/reconciliation/refunds are tested, and capture is bounded by the authorization hold. Never store raw card numbers or CVVs.

## Release checklist
- [ ] Correct branch and commit recorded
- [ ] Typecheck, tests, and production build pass
- [ ] Docker image builds and container health check passes
- [ ] Direct SPA route refresh, API, SSE, and OCPP paths tested
- [ ] Exact environment variables and CORS origins checked
- [ ] No secrets in Vite bundles, logs, or repository
- [ ] Demo/live flags and simulator isolation verified
- [ ] Persistence, backups, monitoring, and rollback verified for production
- [ ] UI screenshots/E2E inspected at required viewports
- [ ] Explicit approval received before production deployment
