# Deploying AChargeX

**Purpose:** environments and deployment steps. What is running now is in [PROJECT_STATUS.md](PROJECT_STATUS.md), and
what must be true before a release is in [docs/releases](docs/releases/README.md).
Every deployment, live migration and live setting change needs the maintainer's explicit approval ([SDLC.md](SDLC.md) section 7).

| Environment | Runs | Deployed from | Runbook |
|---|---|---|---|
| Local | Web, Node CSMS, simulator | Working copy | `npm run dev` |
| GitHub Pages | Website only | Push to `claude/nice-meitner-26a3s1` or `main` | Below |
| Codespaces | Everything, private | Any branch | Below |
| Cloudflare Pages preview | Website only | Every branch, automatically | [Cloudflare](docs/deployment/CLOUDFLARE_WORKERS.md) |
| **Test Worker** | OCPP 1.6J and API | By hand, approved | [Cloudflare](docs/deployment/CLOUDFLARE_WORKERS.md), [live state](docs/deployment/LIVE_STATE_VERIFICATION.md) |
| Production Worker and Pages | Not deployed | Approved release only (AX-DEP-006) | [Cloudflare](docs/deployment/CLOUDFLARE_WORKERS.md), [hostnames](docs/deployment/FREE_SUBDOMAIN_SETUP.md) |
| Physical pilot | Test Worker + one charger | Approved, on site (AX-OCPP-002) | [Pilot acceptance](docs/deployment/PILOT_ACCEPTANCE.md) |

## Target: Cloudflare Pages + Worker + Supabase

Order for an approved deployment ([ADR-005](docs/decisions/ADR-005-cloudflare-target-platform.md)):

1. Complete the [release record](docs/releases/README.md) for the exact commit.
2. **Database:** apply migrations in order, using the checklist in [live state](docs/deployment/LIVE_STATE_VERIFICATION.md) section 4. The schema fingerprint must match.
3. **Worker:** compare live variables with `apps/ocpp-worker/wrangler.jsonc`, note the current version for rollback, then deploy.
4. **Web:** set the public build variables in Pages and rebuild. Without them the site is browse only (AX-DEP-007).
5. **Verify:** `/health`, `npx tsx scripts/verify-worker-routes.mts <worker-url>`, a signed-in run, and Worker logs.
6. **Roll back** if a check fails: earlier Worker version or feature flag off; earlier Pages deployment. Migrations are not rolled back automatically; turn flags off and apply a reviewed fix.

## Test from GitHub (no other accounts needed)

Static hosts can only serve the website. The API, OCPP chargers and simulator need a running Node server. GitHub covers both:

| Option | What runs | Setup | URL |
|---|---|---|---|
| **GitHub Pages** | Website only. "Preview mode": browse stations, details, Garage; charging disabled and labelled | Once: Settings → Pages → Source: **GitHub Actions**. Then a push to `claude/nice-meitner-26a3s1` or `main` publishes it (`.github/workflows/pages.yml`) | `https://wachenanggo.github.io/AChargeX-/` |
| **GitHub Codespaces** | Everything: website + API + OCPP + simulator (full charging, Network, Control) | Repo → **Code → Codespaces → Create codespace**. It builds and starts by itself (`.devcontainer/`, `scripts/codespace-start.sh`) | Opens automatically, `https://<codespace>-8080.app.github.dev` |

- **Pages + a backend:** set repository variable `VITE_API_URL` (Settings → Secrets and variables → Actions → Variables) to a running backend, e.g. your Render URL. Re-run the Pages workflow. The backend's `CORS_ORIGIN` must allow `https://wachenanggo.github.io` (`*` in the demo).
- **Codespaces:** the free tier for personal accounts is limited (monthly core-hours) and codespaces stop when idle. Port 8080 is private to your GitHub account by default; to share it, set the port's visibility to Public in the Ports panel. Stop the codespace when you're done.
- **Same build elsewhere:** Vercel (`vercel.json`) and Netlify (`netlify.toml`) use the same website build at `/`. Cloudflare Pages: build command `npm ci && npm run build -w @achargex/web`, output `apps/web/dist`. All of them take `VITE_API_URL` the same way. A sub-path host sets `BASE_PATH=/<path>/` at build time.

# Other hosting options

These are configured in the repository but are **not the target and not in use**. They run the Node CSMS or only the website.

## A. Render — demo / preview

No AChargeX service exists on Render (checked 2026-12-23; AX-DEP-001 is deferred).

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

## C. Portable single-host deployment — local VM or cloud VM

A managed alternative for the same image is described in [Northflank](docs/deployment/NORTHFLANK.md). The earlier Oracle
pilot runbook is [archived](docs/archive/FREE_FIRST_DEPLOYMENT.md).

The same root Docker image runs on an always-on Linux VM, mini PC, or VPS. Compose and Caddy provide the web/API/OCPP service and HTTPS/WSS termination. See [deploy/oracle/README.md](deploy/oracle/README.md). The historical folder name does not make the stack Oracle-specific.

Local hosting may require router port forwarding and a reachable public IP; CGNAT may require a verified tunnel or relay. Include power, UPS, internet, domain, and maintenance costs. A single host is not highly available.

## D. Supabase for the Node service

This section is for options A–C. The Worker does not use the service-role key. Use the existing `supabase/migrations` and RLS policies. Apply migrations through a reviewed staging process. `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are backend-only; `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are public frontend configuration. Do not switch `DEMO_MODE=false` until auth, persistence, role metadata, RLS, and negative authorization tests pass.

### Switch-over checklist (Render, free plan)
1. Create the Supabase project (Singapore region). Run `supabase/migrations/0001_init.sql` in the SQL Editor. Optional DEMO stations: run `supabase/seed.sql`.
2. In Render → achargex → Environment, set the four Supabase keys listed in `render.yaml`:
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (public)
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (secret, dashboard only)
3. Keep `DEMO_MODE=true` for the first deploy so the app stays usable, then confirm `GET /api/config` shows `supabaseConfigured: true`.
4. Sign up with a test account, confirm a `profiles` row with role `driver`, then set `DEMO_MODE=false` and redeploy.
5. Negative checks: a driver token gets 403 on `/api/control/overview`; the demo role header is ignored; the Account page no longer offers the demo role switch.
6. Record the evidence in `TASK.md`.

### Extra checks for the Node container
- [ ] Docker image builds and `/healthz` answers in the container
- [ ] Direct page refresh, API, SSE and OCPP paths tested
- [ ] No secrets in Vite bundles, logs or the repository

These add to the [release gates](docs/releases/README.md); they do not replace them. Real payments follow AX-PAY-001. Never store raw card numbers or CVVs.
