# AChargeX — Find. Charge. Manage.

AChargeX is an EV charging platform for the Philippines. It is one web codebase installable as a PWA or packageable for Android/iOS with Capacitor, plus an OCPP backend for charger connections.

| Product | Purpose |
|---|---|
| **AChargeX Go** | Driver app: station discovery, QR, charging, garage, wallet and receipts |
| **AChargeX Network** | Owner/operator portal: station onboarding, connectors, tariffs and QR labels |
| **AChargeX Control** | CSMS: charger fleet, OCPP, sessions, remote operations, approvals and audit |
| **OCPP service** | OCPP 2.0.1 and 1.6J with isolated simulator |

## Live links

| Version | Link | What works |
|---|---|---|
| **Current public preview** (GitHub Pages) | https://wachenanggo.github.io/AChargeX-/ | Browse stations and screens. Charging is off unless a backend is configured. |
| **Cloudflare Pages preview** | https://migration-cloudflare.achargex.pages.dev | Branch preview; not the production hostname. |
| **OCPP Worker test endpoint** | https://achargex-ocpp.achargex.workers.dev/health | Test endpoint only; not a production CSMS. |
| **Full app** (Codespace, your own copy) | Create it from the repo page: **Code → Codespaces** | Everything above, private to your account. See [DEPLOY.md](DEPLOY.md). |

## Run locally

```bash
npm ci
npm run dev
```

Open http://localhost:5173. Without provider credentials the app runs in clearly labelled demo mode.

## Quality checks

```bash
npm run typecheck
npm test
npm run build
node scripts/screens.mjs http://localhost:4173 screenshots
node scripts/e2e.mjs http://localhost:4173 screenshots/e2e
sudo bash supabase/tests/rls_check.sh
docker build -t achargex:local .
```

## Free web addresses

The Cloudflare Pages project reserves `achargex.pages.dev`, but automatic production deployments are currently disabled. The branch preview above is the usable Cloudflare preview; do not advertise `achargex.pages.dev` as live until a maintainer enables and verifies production deployment. The OCPP Worker currently uses its `workers.dev` test hostname. See [free subdomain setup](docs/deployment/FREE_SUBDOMAIN_SETUP.md) for the intended Go, Network, Control and API URL layout and activation gates.

## Deployment

- **GitHub Pages:** the website, auto-published on every push (preview mode, or connected to a backend via `VITE_API_URL`).
- **GitHub Codespaces:** the whole app (website + API + OCPP + simulator) in one click from the repo page.
- **Render:** simplest all-in-one demo/preview (web + API + OCPP) using root `Dockerfile` and `render.yaml`.
- **Vercel / Netlify / Cloudflare Pages:** static frontend from repository root; API/OCPP remain on a separate persistent backend.
- **VM:** existing `deploy/oracle` option for an always-on backend, subject to production hardening.

See [DEPLOY.md](DEPLOY.md) for exact project settings, environment boundaries and release checks.

- **Free-first 1–10 charger pilot:** [deployment runbook](docs/deployment/FREE_FIRST_DEPLOYMENT.md), [security plan](docs/security/SECURITY_PLAN.md), and [hosting ADR](docs/decisions/ADR-002-free-first-pilot-hosting.md). These are plans, not claims of a completed deployment.

## Engineering workflow

Read [CLAUDE.md](CLAUDE.md), [SDLC.md](SDLC.md), [TASK.md](TASK.md), [ROADMAP.md](ROADMAP.md) and [ARCHITECTURE.md](ARCHITECTURE.md) before starting a milestone. Project-specific skills live under `.claude/skills/`.

## Safety

Demo data must be labelled. Simulator and physical charger traffic must remain isolated. Charger state, meter values, payment state and permissions are server-authoritative. Scanning a QR code never starts a charge. Real payments and production charger operations require their own verified integrations and explicit release approval.
