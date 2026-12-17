# Cloudflare: Pages frontend and OCPP Worker (migration branch)

Status (2026-12-17): the Worker `achargex-ocpp` is **uploaded but unreachable**. It has no route,
no custom domain, its workers.dev address is disabled, and previews are disabled (checked with the
Cloudflare API). Nothing on Cloudflare serves AChargeX traffic. The Pages project `achargex` is Git-connected with production deployments off.
GitHub Pages is still the live frontend, and the Node OCPP service (`apps/ocpp`) is
still the reference and fallback CSMS. Plan and rules: `docs/cloudflare-ocpp-migration.md`.

Account: `ede2f3bdf403a1a3e87fdc5b5e667079`. Production deploys, routes, custom
domains and DNS changes need explicit maintainer approval.

## 1. Cloudflare Pages (static frontend)

Project **`achargex`** (`achargex.pages.dev`) is **Git-connected** to `Wachenanggo/AChargeX-`
(created 2026-12-17, after the maintainer connected GitHub from the Cloudflare dashboard).
Cloudflare builds every push itself; no GitHub Actions workflow or API token is needed.

| Setting | Value |
|---|---|
| Production branch | `main` (to be confirmed by the maintainer; GitHub's default branch is `claude/nice-meitner-26a3s1`) |
| Production deployments | **Off** (`production_deployments_enabled: false`) |
| Preview deployments | On for all branches: `https://<branch-alias>.achargex.pages.dev`, with PR comments |
| Build command | `npm ci && npm run build -w @achargex/web` |
| Output directory | `apps/web/dist` (root directory: repository root) |
| Environment | `NODE_VERSION=20` (production and preview) |

Notes:
- To turn production on later (maintainer approval): Settings → Builds → Branch control → enable
  automatic production deployments, or set `production_deployments_enabled: true` through the API.
- Do not set `BASE_PATH`. Pages serves from `/`; `BASE_PATH` exists only for GitHub Pages.
- With no `404.html` in the output, Pages serves `index.html` for unknown paths (SPA fallback).
- `VITE_API_URL`, `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are public build values. Set them as
  Pages environment variables if previews need a backend. **Never** put `SUPABASE_SERVICE_ROLE_KEY`
  in any `VITE_*` or Pages variable.
- A Worker named `achargex` (created 2026-12-17 17:01 by the dashboard's "Import a repository" Workers
  wizard, not by this migration) exists with no routes and workers.dev disabled. It is unrelated to Pages
  and can be deleted by the maintainer.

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

- Uploaded 2026-12-17 through the Cloudflare API (deployment `4de8a9fb`, version `c72a4e07`). To make
  the first upload possible, the account-level workers.dev subdomain `achargex.workers.dev` was created
  (Cloudflare requires one before any Worker upload). This Worker's own workers.dev address is disabled.
- Routes, custom domains, DNS, enabling workers.dev and real charger traffic need maintainer approval.
- Charger authentication, the Supabase mirror, Authorize/Start/Meter/Stop, outbound
  commands with durable correlation, and OCPP 2.0.1 are Phase 1b–3 in the migration plan.
- Hibernation and eviction were not exercised by the tests. The tests check that state is
  persisted in DO storage, not a real eviction.
