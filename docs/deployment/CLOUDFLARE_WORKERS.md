# Cloudflare: Pages frontend and OCPP Worker (migration branch)

Status (2026-12-17): the Worker `achargex-ocpp` is **uploaded but unreachable**. It has no route,
no custom domain, its workers.dev address is disabled, and previews are disabled (checked with the
Cloudflare API). Nothing on Cloudflare serves AChargeX traffic. The Pages project `achargex` exists with no deployments yet.
GitHub Pages is still the live frontend, and the Node OCPP service (`apps/ocpp`) is
still the reference and fallback CSMS. Plan and rules: `docs/cloudflare-ocpp-migration.md`.

Account: `ede2f3bdf403a1a3e87fdc5b5e667079`. Production deploys, routes, custom
domains and DNS changes need explicit maintainer approval.

## 1. Cloudflare Pages (static frontend)

Project **`achargex`** (`achargex.pages.dev`) was created on 2026-12-17 as a **Direct Upload** project.
The Git-connected setup failed repeatedly with API error `8000011`, because the Cloudflare Workers and
Pages GitHub App is not installed on the repository (only ChatGPT Codex Connector and Claude are).

| Setting | Value |
|---|---|
| Production branch | `main` (to be confirmed by the maintainer; GitHub's default branch is `claude/nice-meitner-26a3s1`) |
| Production deployments | **Off**: `.github/workflows/cloudflare-pages-preview.yml` never uploads from `main` |
| Preview deployments | On for every other branch: `https://<branch-alias>.achargex.pages.dev` |
| Build | `npm ci && npm run build -w @achargex/web` in GitHub Actions, output `apps/web/dist`, Node 20 |
| Deployments so far | None |

**One-time step for the maintainer:** create a Cloudflare API token (Custom token, permission
*Account · Cloudflare Pages · Edit*, limited to this account). Save it as the GitHub repository secret
`CLOUDFLARE_API_TOKEN`. Until then the workflow skips with a notice and CI stays green.

Notes:
- A Direct Upload project cannot later be switched to Git integration. To move to Cloudflare-side Git
  builds, install the GitHub App, delete this project (it has no custom domain), and recreate it as Git-connected.
- Do not set `BASE_PATH`. Pages serves from `/`; `BASE_PATH` exists only for GitHub Pages.
- With no `404.html` in the output, Pages serves `index.html` for unknown paths (SPA fallback).
- `VITE_API_URL`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are public build values (repository
  variables shared with GitHub Pages). **Never** put `SUPABASE_SERVICE_ROLE_KEY` in any `VITE_*` variable.

## 2. OCPP Worker: `apps/ocpp-worker`

```
Charger ──wss──▶ Worker (src/index.ts)                 one DO per identity
                  • /ocpp/<identity>, TLS, identity rule  ──▶ ChargerDO (src/charger-do.ts)
                  • subprotocol ocpp1.6 only                    • Hibernation WebSocket API
                  • config guard, auth (fail closed)            • state in DO storage, epoch per socket
                                                                • 1.6J: Boot, Heartbeat, StatusNotification
```

- `wrangler.jsonc` has **no route, no custom domain, `workers_dev: false`,
  `preview_urls: false`**. Even if it is deployed, nothing can reach it until a route is approved.
- `OCPP_DEV_MODE=false` in the shipped config. Charger authentication is not implemented
  yet, so outside dev mode **every charger gets 401**. This is deliberate: it fails closed.
- `OCPP_DEV_MODE=true` together with `ENVIRONMENT=production` (or any unknown
  environment) makes the Worker answer 503. This mirrors `apps/ocpp/src/config.ts`.

Commands (run from the repository root):

```bash
npm run test:worker                                   # runs in local workerd, no Cloudflare account needed
npm run typecheck -w @achargex/ocpp-worker
cd apps/ocpp-worker && npx wrangler deploy --dry-run  # bundles only; uploads nothing
cp .dev.vars.example .dev.vars && npx wrangler dev    # local; ws://localhost:8787/ocpp/CP-1
```

## 3. Secrets: Supabase URL and service-role key

These are Worker **secrets** only: never in code, `wrangler.jsonc` `vars`, `VITE_*`,
Pages variables, logs or chat. The Worker reads `env.SUPABASE_URL` and
`env.SUPABASE_SERVICE_ROLE_KEY`, and `/health` reports only whether both are set.

State on 2026-12-17: `SUPABASE_URL` is set as a secret (project `kxdoqropsbecmzjygwef`, the only
project in the org). `SUPABASE_SERVICE_ROLE_KEY` is **not set**; the maintainer enters it:

```bash
cd apps/ocpp-worker
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY   # paste at the prompt; never echo it
npx wrangler secret list                            # shows names only
```

The Worker code does not use Supabase yet (Phase 2: charger registry and auth, sessions).
RLS is unchanged.

## What is NOT done (by design, or blocked)

- Pages previews: waiting for the `CLOUDFLARE_API_TOKEN` repository secret (maintainer).
- Uploaded 2026-12-17 through the Cloudflare API (deployment `4de8a9fb`, version `c72a4e07`). To make
  the first upload possible, the account-level workers.dev subdomain `achargex.workers.dev` was created
  (Cloudflare requires one before any Worker upload). This Worker's own workers.dev address is disabled.
- Routes, custom domains, DNS, enabling workers.dev and real charger traffic need maintainer approval.
- Charger authentication, the Supabase mirror, Authorize/Start/Meter/Stop, outbound
  commands with durable correlation, and OCPP 2.0.1 are Phase 1b–3 in the migration plan.
- Hibernation and eviction were not exercised by the tests. The tests check that state is
  persisted in DO storage, not a real eviction.
