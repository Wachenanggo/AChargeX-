# AChargeX free subdomain setup

**Goal:** launch with provider-owned free hostnames first; buy a custom domain only after the pilot is validated.

## Intended URL layout

| Product | Free hostname / route | Purpose |
|---|---|---|
| Go | `https://achargex.pages.dev/` | Driver web app / installable PWA |
| Network | `https://achargex.pages.dev/network` | Station-owner portal |
| Control | `https://achargex.pages.dev/control` | Operator CSMS |
| OCPP + customer API | `https://achargex-ocpp.achargex.workers.dev` | Worker test endpoint today; future public API hostname only after release approval |

Keep Go, Network and Control as routes in the same frontend deployment. This avoids three separate Pages projects and keeps authentication/navigation consistent. The Worker hostname is a separate service because OCPP WebSockets and API requests terminate there.

## Actual status (checked against repository configuration on 2026-12-19)

- Cloudflare Pages project `achargex` exists and is Git-connected. Its production deployments are **disabled**.
- The branch preview is `https://migration-cloudflare.achargex.pages.dev`.
- GitHub Pages is the current public preview: `https://wachenanggo.github.io/AChargeX-/`.
- The Cloudflare Worker `achargex-ocpp` has a `workers.dev` test hostname. It is not a production endpoint.
- No custom domain or DNS record is being created by this repository change.

## Activation steps in Cloudflare dashboard

1. Open Workers & Pages → Pages → `achargex` → Settings → Builds & deployments.
2. The production branch is `main` (checked 2026-12-23). `main` does not contain the Cloudflare work yet, so finish the branch migration (AX-DEP-005) before activation.
3. Keep production deployments disabled until the release gates below pass and the maintainer explicitly approves activation.
4. Set the production build command to `npm ci --no-audit --no-fund && npm run build -w @achargex/web`, root directory to repository root, output directory to `apps/web/dist`, and Node version to 22.
5. Add only public frontend build variables when required: `VITE_API_URL`, `VITE_CHARGING_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. Never add service-role keys, payment secrets, webhook secrets, or charger credentials as `VITE_*` variables.
6. Verify the resulting `https://achargex.pages.dev` deployment, deep-link refresh for `/network` and `/control`, sign-in, API calls, and CORS before sharing it publicly.

## API / OCPP boundary

On the test Worker `CUSTOMER_API`, `OWNER_API` and `CONTROL_API` are all `true` (evidence: [live state](LIVE_STATE_VERIFICATION.md)). The production environment in `wrangler.jsonc` keeps `OWNER_API` and `CONTROL_API` `false` until its database is migrated and verified. The web app uses the Worker only when its `VITE_*` flags are set at build time.

The Worker CORS allowlist in `apps/ocpp-worker/wrangler.jsonc` includes the current Pages preview and the intended `https://achargex.pages.dev` origin. This source change does not redeploy the Worker; the deployed allowlist changes only after a separately approved Worker deployment. Remove localhost and preview origins from the production allowlist before production use.

Physical chargers should continue using the currently provisioned authenticated OCPP endpoint only in an explicitly approved pilot. Do not switch chargers to a new host or custom route as part of this documentation change.

## Release gates before public activation

These are specific to the hostname. The governing gates are in [docs/releases](../releases/README.md).

- [ ] Latest branch CI is green.
- [ ] Pages production branch and build settings are verified.
- [ ] Production deployment activation is explicitly approved.
- [ ] Frontend build variables point to the intended backend; no secret appears in browser assets.
- [ ] Worker CORS contains only exact trusted production origins.
- [ ] `OCPP_TEST_CONSOLE=false`; test and simulator routes are not publicly exposed.
- [ ] Owner/Control migrations and feature flags have been approved and tested.
- [ ] Supabase auth, RLS, backups and operational monitoring are verified.
- [ ] Payment provider is approved and webhook/idempotency/refund flows are tested.
- [ ] Physical OCPP charger pilot passes before production migration.

## Later custom-domain upgrade

When budget allows, register a domain controlled by AChargeX and map:

- `go.<your-domain>` → Go (or keep the root domain for Go)
- `network.<your-domain>` → Network
- `control.<your-domain>` → Control
- `api.<your-domain>` → Worker/API

A custom domain is optional for the initial preview. A free provider subdomain is not domain ownership and may be subject to provider terms or availability.
