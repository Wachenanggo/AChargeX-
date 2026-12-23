# AChargeX — Find. Charge. Manage.

AChargeX is an EV charging platform for the Philippines. It is one web codebase installable as a PWA or packageable for Android/iOS with Capacitor, plus an OCPP backend for charger connections.

| Product | Purpose |
|---|---|
| **AChargeX Go** | Driver app: station discovery, QR, charging, garage, wallet and receipts |
| **AChargeX Network** | Owner/operator portal: station onboarding, connectors, tariffs and QR labels |
| **AChargeX Control** | CSMS: charger fleet, OCPP, sessions, remote operations, approvals and audit |
| **OCPP services** | Cloudflare Worker (1.6J, target) and Node server (1.6J and 2.0.1, with isolated simulator) |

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
npm run test:worker
npm run build
node scripts/check-docs.mjs
node scripts/screens.mjs http://localhost:4173 screenshots
node scripts/e2e.mjs http://localhost:4173 screenshots/e2e
sudo bash supabase/tests/rls_check.sh
docker build -t achargex:local .
```

## Free web addresses

The Cloudflare Pages project reserves `achargex.pages.dev`, but automatic production deployments are currently disabled. The branch preview above is the usable Cloudflare preview; do not advertise `achargex.pages.dev` as live until a maintainer enables and verifies production deployment. The OCPP Worker currently uses its `workers.dev` test hostname. See [free subdomain setup](docs/deployment/FREE_SUBDOMAIN_SETUP.md) for the intended Go, Network, Control and API URL layout and activation gates.

## Deployment

The target is Cloudflare Pages, a Cloudflare Worker and Supabase. No production release exists. See [DEPLOY.md](DEPLOY.md) for every environment and option.

## Project documents

| Question | Document |
|---|---|
| How ready is it? | [PROJECT_STATUS.md](PROJECT_STATUS.md) |
| What is being worked on? | [TASK.md](TASK.md) |
| Where is it going? | [ROADMAP.md](ROADMAP.md) |
| How do we work? | [SDLC.md](SDLC.md) |
| How is it built? | [ARCHITECTURE.md](ARCHITECTURE.md) |
| What changed? | [CHANGELOG.md](CHANGELOG.md) |
| Where did the last session stop? | [docs/SESSION_HANDOFF.md](docs/SESSION_HANDOFF.md) |

Claude Code starts from [CLAUDE.md](CLAUDE.md).

## Safety

Demo data must be labelled. Simulator and physical charger traffic must remain isolated. Charger state, meter values, payment state and permissions are server-authoritative. Scanning a QR code never starts a charge. Real payments and production charger operations require their own verified integrations and explicit release approval.
