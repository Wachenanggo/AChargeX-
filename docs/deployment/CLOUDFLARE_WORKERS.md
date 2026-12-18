# Cloudflare: Pages frontend and OCPP Worker (migration branch)

Status (2026-12-18): the Worker `achargex-ocpp` (with charger authentication and HMAC-SHA256
credentials, commit 4b0f71b) is deployed as a **test endpoint** at
`https://achargex-ocpp.achargex.workers.dev`: no route, no custom domain, preview links off.
Chargers connect at `wss://achargex-ocpp.achargex.workers.dev/ocpp/<identity>` and are refused (503)
until `SUPABASE_SERVICE_ROLE_KEY` is set. The Pages preview of the web app is at
`https://migration-cloudflare.achargex.pages.dev`. GitHub Pages remains the live frontend.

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
- A stray Worker named `achargex`, created by the dashboard's "Import a repository" Workers wizard
  (no routes, domains, builds or triggers), was deleted on 2026-12-17.

## 2. OCPP Worker: `apps/ocpp-worker`

```
Charger ──wss──▶ Worker (src/index.ts)                 one DO per identity
                  • /ocpp/<identity>, TLS, identity rule  ──▶ ChargerDO (src/charger-do.ts)
                  • subprotocol ocpp1.6 only                    • Hibernation WebSocket API
                  • config guard, auth (fail closed)            • state in DO storage, epoch per socket
                                                                • 1.6J: Boot, Heartbeat, StatusNotification
```

- `wrangler.jsonc` has **no route and no custom domain**, `workers_dev: true` (test endpoint, enabled
  2026-12-18) and `preview_urls: false`. Production routes and domains need maintainer approval.
- `OCPP_DEV_MODE=false` in the shipped config, so every charger must log in (see "Charger
  authentication" below).
- `OCPP_DEV_MODE=true` together with `ENVIRONMENT=production` (or any unknown
  environment) makes the Worker answer 503. This mirrors `apps/ocpp/src/config.ts`.

Commands (run from the repository root):

```bash
npm run test:worker                                   # runs in local workerd, no Cloudflare account needed
npm run typecheck -w @achargex/ocpp-worker
cd apps/ocpp-worker && npx wrangler deploy --dry-run  # bundles only; uploads nothing
cp .dev.vars.example .dev.vars && npx wrangler dev    # local; ws://localhost:8787/ocpp/CP-1
```

### Charger authentication (OCPP Security Profile 1)

Implemented in `src/charger-auth.ts` and `src/index.ts`; tested in `test/auth.test.ts`. Not deployed.

Each upgrade to `/ocpp/<identity>` (outside dev mode):

| Step | Result on failure |
|---|---|
| `SIM-` identities are never accepted here (simulators stay on the Node service) | 403 |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` secrets present | 503 |
| One PostgREST call: `chargers` row + embedded `charger_credentials.password_hash` | 503 if Supabase errors or times out (5 s) |
| Identity registered | 404 |
| `is_simulated = false` | 403 |
| A credential row exists (**stricter than Node**, which lets a registered charger without a password in) | 401 |
| Not locked by the failed-login throttle (checked before any hashing) | 429 + `Retry-After` |
| `Authorization: Basic`, username = identity, password matches the stored HMAC-SHA256 hash | 401, counted as a failure |

- **Hash format (changed 2026-12-17, both servers):** `hmac-sha256$<saltHex>$<macHex>`, i.e.
  HMAC-SHA256 with a random 16-byte salt as the key. It is defined once in
  `packages/shared/src/charger-credential.ts`. The Node service uses `node:crypto` (synchronous) and the
  Worker uses Web Crypto `HMAC verify` (constant-time). One fixture is verified by both test suites.
  This is sound **only because charger passwords are server-generated 120-bit random secrets**
  (`generateChargerPassword`). There is no API to set a chosen password; adding one requires switching
  back to a slow KDF first.
- **CPU:** about 0.006 ms per check on Node (median of 200), compared with about 31 ms for the old
  scrypt hash, so it fits the Workers Free plan's 10 ms limit. Not yet measured on Cloudflare itself.
- **Legacy scrypt hashes** (`salt:hash`) are refused by both servers with a "rotate the charger
  password" log line. The live database had 0 credentials when the format changed (checked 2026-12-17).
- **Throttle:** 10 failures within 5 minutes lock new logins for that identity for 5 minutes. The
  state lives in the charger's Durable Object. Open sockets are unaffected, and a successful login
  clears the counter. Unknown identities never create a Durable Object.
- **Secrets handling:** the key is sent only as `apikey`, plus `Authorization: Bearer` only for legacy
  JWT keys. The charger's password and `Authorization` header are not forwarded to the Durable Object,
  and neither the password, the hash nor the key is logged.
- **Not verified against live Supabase:** the PostgREST embed shape and the `sb_secret_` / legacy key
  headers were tested against a mock only. The live database has no chargers yet.


### Browser test console (phone or tablet)

`https://achargex-ocpp.achargex.workers.dev/test`: enter a `CF-TEST-…` identity and its password and
press **Run test**. The Worker runs a real session through the normal charger path (registry lookup,
throttle, password check, Durable Object), then sends BootNotification, Heartbeat and
StatusNotification, and shows every frame and reply. Guardrails: it runs only for `CF-TEST-`
identities (a run replaces that charger's live socket), and the password is used once and not stored
or echoed. Failed logins count toward the normal throttle. Controlled by `OCPP_TEST_CONSOLE`; set it
to `"false"` before any production use.

### Testing the deployed endpoint

```bash
# Liveness: {"ok":true,...,"supabaseConfigured":false} until the service-role key is set
curl https://achargex-ocpp.achargex.workers.dev/health

# Charger handshake (OCPP 1.6J). Expected: 503 until SUPABASE_SERVICE_ROLE_KEY is set,
# then 404 for an unregistered identity, 401 for a wrong password, 101 for a registered
# charger with its generated password.
npx wscat -s ocpp1.6 -c wss://achargex-ocpp.achargex.workers.dev/ocpp/<identity> \
  -H "Authorization: Basic $(printf '%s' '<identity>:<password>' | base64)"
# once connected, send: [2,"1","BootNotification",{"chargePointVendor":"Test","chargePointModel":"CP"}]
```

A charger and its credential are created by registering a station through the Node service's API
(`POST /api/stations`), which returns the generated password once. Both servers write and read the
same `charger_credentials` table.

### Test charger in the live database (2026-12-18)

| Row | Value |
|---|---|
| Station | `st-cf-test-001`, "TEST Cloudflare OCPP (do not approve)", `listing_status = draft`, no owner (hidden from drivers by RLS) |
| Charger | `ch-cf-test-001`, identity **`CF-TEST-001`**, `is_simulated = false`, `commissioned = false` |
| Credential | HMAC-SHA256 hash in `charger_credentials`. The password was given to the maintainer once and is not in the repository. |

Never approve this station. Remove it after testing (cascades to the charger and credential):

```sql
delete from public.stations where id = 'st-cf-test-001';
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
- The Supabase mirror (status, heartbeat), Authorize/Start/Meter/Stop, outbound commands with
  durable correlation, and OCPP 2.0.1 are later phases in the migration plan.
- Hibernation and eviction were not exercised by the tests. The tests check that state is
  persisted in DO storage, not a real eviction.
