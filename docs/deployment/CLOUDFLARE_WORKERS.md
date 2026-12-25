# Cloudflare: Pages frontend and OCPP Worker (migration branch)

Status (2026-12-18): the Worker `achargex-ocpp` (charger authentication, HMAC-SHA256 credentials,
`/test` console, lookup-token registry access) is deployed as a **test endpoint** at
`https://achargex-ocpp.achargex.workers.dev`: no route, no custom domain, preview links off.
Chargers connect at `wss://achargex-ocpp.achargex.workers.dev/ocpp/<identity>`. The registry is read
through the lookup token (section 3); no service-role key is stored in Cloudflare. The Pages preview of the web app is at
`https://migration-cloudflare.achargex.pages.dev`. GitHub Pages remains the live frontend.

Account: `ede2f3bdf403a1a3e87fdc5b5e667079`. Production deploys, routes, custom
domains and DNS changes need explicit maintainer approval.

## 1. Cloudflare Pages (static frontend)

Project **`achargex`** (`achargex.pages.dev`) is **Git-connected** to `Wachenanggo/AChargeX-`
(created 2026-12-17, after the maintainer connected GitHub from the Cloudflare dashboard).
Cloudflare builds every push itself; no GitHub Actions workflow or API token is needed.

| Setting | Value |
|---|---|
| Production branch | `main` (checked 2026-12-23; branch migration is AX-DEP-005) |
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

Implemented in `src/charger-auth.ts` and `src/index.ts`; tested in `test/auth.test.ts`. Deployed to the test endpoint.

Each upgrade to `/ocpp/<identity>` (outside dev mode):

| Step | Result on failure |
|---|---|
| `SIM-` identities are never accepted here (simulators stay on the Node service) | 403 |
| Registry configured: `SUPABASE_URL` plus either the service key or publishable key + `OCPP_LOOKUP_TOKEN` | 503 |
| One PostgREST call: `chargers` row + `charger_credentials.password_hash` (embedded select, or the `ocpp_worker_charger_lookup` RPC) | 503 if Supabase errors or times out (5 s) |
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

### Browser charger simulator (`/sim`)

`https://achargex-ocpp.achargex.workers.dev/sim` turns a browser tab into OCPP 1.6J charger firmware,
for testing without hardware. It is labelled **SIMULATOR** on the page. Browsers cannot set an
`Authorization` header on a WebSocket, so the page connects to `/sim/ws` and sends
`{identity, password}` as its first message. The bridge then makes the **same** upgrade a physical
charger makes (Basic auth → registry → password → throttle → charger DO) and relays frames unchanged.
It has no shortcut and can only do what a real charger with that password could do.

- **Firmware it simulates:** BootNotification, heartbeats, StatusNotification (connectors 0 and 1),
  plug in and unplug, Authorize → StartTransaction (a refused start is ended at once with reason
  DeAuthorized), MeterValues every 10 s (energy register in Wh, power, SoC; time speed ×1/×10/×60),
  StopTransaction, and a fault toggle (GroundFailure). It answers RemoteStart, RemoteStop, Reset,
  UnlockConnector, Get/ChangeConfiguration, TriggerMessage, ChangeAvailability and ClearCache; any
  other command gets a NotImplemented CALLERROR. The meter register persists in `localStorage`.
- **Guardrails:** `CF-TEST-*` identities only (anything else gets 403 before any registry call);
  same-origin `Origin` only (CSWSH guard); 64 KiB frames; login within 10 s; CSP
  `connect-src 'self' wss://<host>`; `no-store`. Same switch as `/test`: `OCPP_TEST_CONSOLE`.
  `SIM-` identities stay refused by the Worker because the registry marks them simulated.
- **DEMO test charge (full charge end to end):** with the simulator connected, **Start DEMO test
  charge** (limit PHP 20/50/100) asks the bridge to call `public.ocpp_worker_test_session`
  (migration `0004`). That function creates a `starting` session with a **demo** payment hold
  (`provider='demo'`, `is_demo=true`, no money moves) and returns a fresh idTag (`AXT…`). The
  charger's Durable Object then sends `RemoteStartTransaction`, and the simulated firmware answers
  and sends `StartTransaction`. From there the normal 0003 paths run: meter values, the limit,
  RemoteStop, StopTransaction, and the demo capture. A rejected or unanswered RemoteStart, or a
  StartTransaction that never arrives within 90 s, calls `public.ocpp_worker_start_failed` (session
  `failed`, hold voided, alert).
  - Allowed only for `CF-TEST-*` chargers that are not simulated, at a `draft` station, and only
    while `ocpp_private.test_settings` holds an account. The maintainer chose their own account
    (2026-12-18). Turn it off with `delete from ocpp_private.test_settings;`.
  - Real driver sessions are still created by the web API on Node. Remote start from the web API
    through the Worker is not done yet.
- **Tests:** `test/sim.test.ts` covers the page, the switch, upgrade and Origin checks, non-test
  identity, wrong password and a relayed Boot/Heartbeat. The page's firmware logic was also run in
  Chromium against a mock CSMS: 18 checks (boot, plug, invalid tag, start, rising meter, RemoteStop
  reason Remote, RemoteStart, GetConfiguration, NotImplemented, fault, and the DEMO button), with
  no page errors. `test/registry/transactions.test.ts` covers the DEMO path: create → RemoteStart →
  StartTransaction, Rejected, unanswered, a StartTransaction that never comes, busy, invalid limit,
  and offline.

### Testing the deployed endpoint

```bash
# Liveness: {"ok":true,...,"supabaseConfigured":true,"registry":"lookup_token"}
curl https://achargex-ocpp.achargex.workers.dev/health

# Charger handshake (OCPP 1.6J). Expected: 404 for an unregistered identity, 401 for a wrong password, 101 for a registered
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
| Connector | `co-cf-test-001-1`, OCPP connector 1, Type2 AC 7.4 kW, no tariff (so no session can start on it) |
| Credential | HMAC-SHA256 hash in `charger_credentials`. The password was given to the maintainer once and is not in the repository. |

Never approve this station. Remove it after testing (cascades to the charger and credential):

```sql
delete from public.stations where id = 'st-cf-test-001';
```

### Supabase status mirror and transactions (2026-12-18)

Implemented in `src/registry.ts`, `src/transactions16.ts` and `src/charger-do.ts`; database side in
`supabase/migrations/0003_ocpp_worker_events.sql`. Deployed to the test endpoint.

All writes go through one token-gated function, `public.ocpp_worker_call(token, identity, kind, data)`,
`SECURITY DEFINER`, executable by `anon`/`service_role` only with the Worker token. Simulated chargers are refused.

| OCPP 1.6 message | Database effect (one transaction) | Reply if Supabase is down |
|---|---|---|
| connect / BootNotification / Heartbeat | `chargers.connected`, `last_heartbeat_at`, vendor/model/firmware | normal reply (mirror is best-effort, logged) |
| StatusNotification | `connectors.status` (connector 0 only for Unavailable/Faulted); Faulted → critical alert | normal reply |
| socket close / no frame for 3 heartbeat intervals (DO alarm, close code 4003) | charger offline, its connectors `Offline`; alert if sessions were active | n/a |
| Authorize | `Accepted` only for an idTag of a `starting`/`charging` session on this charger | CALLERROR InternalError |
| StartTransaction | matches the `starting` session (same charger, idTag and connector), assigns an integer transaction id from a sequence, state `charging`; a retry with the same meterStart returns the same id; anything else → `Invalid` + warning alert | CALLERROR InternalError |
| MeterValues | energy = register − meter_start, cost = energy × the session's own tariff; row in `meter_values`; at the limit, state `stopping` once and the Worker sends RemoteStopTransaction | CALLERROR InternalError |
| StopTransaction | final energy/cost (capped at the limit); demo payment captured (or voided at 0) as in the Node adapter; real providers raise a critical alert instead of pretending to settle; repeat stops are no-ops | CALLERROR InternalError |

RemoteStopTransaction is correlated durably: the pending call is stored in the DO before sending, the
reply is matched after hibernation, and the DO alarm expires it after 30 s. Rejected, errored or timed-out
stops put the session back to `charging` with an error and a warning alert (`stop_failed`).

Sessions are started by the customer API below (`cf_session_create` → RemoteStartTransaction).

### Customer charging API (2026-12-18, deployed to the test endpoint)

`src/customer-api.ts`, behind `CUSTOMER_API=true`; database side `0005_cf_customer_sessions.sql` and `0006_cf_catalog.sql`.
The user's Supabase JWT is forwarded to PostgREST, so RLS and `auth.uid()` decide access. State changes also need the Worker token.

| Route | Auth | Notes |
|---|---|---|
| `GET /api/config` | none | DEMO provider only; `demoOnLive`; `backend:"cloudflare"` |
| `GET /api/stations`, `/api/stations/:id` | optional JWT | approved stations; connectors `Offline` when the charger is not connected; the maintainer's account also sees the CF-TEST station (DEMO, test only) |
| `GET /api/sessions`, `/api/sessions/:id` | JWT | own sessions (operators: per RLS) with `isDemoPayment` |
| `POST /api/sessions` | JWT + `Idempotency-Key` | body `{connectorId, limitPhp, provider}`; price comes from the tariff; replay returns the same session without a second RemoteStart; charger offline → session `failed`, hold voided |
| `POST /api/sessions/:id/stop` | JWT | `starting` → cancelled + voided; `charging` → RemoteStop (queued up to 24 h if the charger is offline) |
| `GET /api/payments` | JWT | own payments |

Errors are `{error, code}`: 400 invalid, 401 unauthenticated, 403 forbidden / forbidden_origin, 404 not found,
409 conflict (busy, offline, DEMO refused), 429 rate limited, 503 db_unavailable. CORS allows only `ALLOWED_ORIGINS`.

Web: set `VITE_CHARGING_API_URL` (Pages preview variable or GitHub variable) to the Worker origin. Customer reads and
start/stop then go to the Worker, and everything else (owner, operator, admin, QR) stays on `VITE_API_URL` (Node).
Unset it to roll back.

Evidence: 14 workerd API tests; browser E2E in Cloudflare mode with a mocked Worker and an unreachable Node API, 32/32
(`scripts/e2e/web-cloudflare-mode.ts`); rolled-back SQL tests for 0005/0006. Deployed 2026-12-18 06:45:30Z, bundle
sha256 `6522b9f6…5dc7`, hash-checked; secrets kept. Not yet called live from a browser (the build sandbox cannot reach workers.dev).

Evidence: SQL test as role `anon` covering every kind (wrong token, simulated charger, status, unknown idTag,
wrong connector, start + retry, meter, limit → stopping once, stop_failed, stop with demo capture, repeat stop,
disconnect), run inside a transaction that was rolled back (no rows left). Worker tests: 34 + 12 (registry suite,
`vitest.registry.config.ts`), including a mutation check that a swallowed registry error fails the tests.

### Payments: gateway backbone and sandbox (M7, 2026-12-18; local and CI only)

Migration `0012_cf_payments.sql` and `src/payments/`. The design and the adapter contract are in
`docs/payments/GATEWAY_ADAPTERS.md`. **0012 is live on the test project since 2026-12-19. No gateway is enabled
anywhere live, and the deployed test Worker was not redeployed.**

| Route / setting | Notes |
|---|---|
| `POST /api/sessions` with `provider` gcash/maya/card/qrph | needs an enabled gateway row; session `authorizing`, payment `pending`, response has `checkoutUrl`; body may carry `returnUrl` (an allowed origin, `{sessionId}` placeholder). No RemoteStart until the paid webhook |
| `POST /api/payments/webhook/:gateway` | needs `CUSTOMER_API`; 64 KiB cap, no CORS; 401 (nothing written) for a bad signature; 503 when the database fails, so the gateway retries |
| `GET/POST /pay/sandbox/:ref` | DEMO checkout page; only when `ENVIRONMENT=development` and `PAYMENT_SANDBOX_SECRET` ≥ 32 chars. `checkConfig` refuses that secret in production |
| `POST /api/control/payments/:id/refund` | admin only (`cf_admin_refund`): amount ₱0.01–₱1,500, reason ≥ 3 chars, idempotency key |
| `PAYMENT_JOBS` (var, default `"false"`) | `"true"` lets `scheduled()` sweep expired checkouts, settle and send refunds |
| `triggers.crons: ["*/5 * * * *"]` | in `wrangler.jsonc`. A deploy registers the cron; with `PAYMENT_JOBS=false` each run returns at once (no database call). Redeploying the test Worker needs maintainer approval, so this is not active there |

Evidence: SQL `payments_test.sql` 117/117; workerd tests (`payments.test.ts` 11, `registry/payments.test.ts` 16);
`scripts/e2e/control-integration.sh` on real Postgres + PostgREST + `wrangler dev` (API flow, 74/74 in total) and
`WEB_E2E=1` browser flow 16/16 (pay → charge → stop → settled → receipt). The browser run found that the checkout
page's CSP `form-action 'self'` blocked the 303 back to the app. It is fixed (the validated app origin is allowed)
and covered by a workerd test.

### Test harnesses: SAP simulator and tzi-OCTT (2026-12-18, local and CI only)

- **SAP simulator** (Apache-2.0, pinned `92ab426`): `scripts/sim-sap.sh <ws-url> <count> <1.6|2.0.1>` builds it into
  git-ignored `tools/sap-simulator/` and runs `count` stations named `CF-TEST-SAP-NN` (Worker) or `SIM-SAP-NN`
  (`SAP_ID_PREFIX=SIM`, Node). Basic-auth password from `SAP_CHARGER_PASSWORD`, never committed.
- **CI job** `sap-simulator-worker`: registry stub (`scripts/sap/registry-stub.mjs`, loopback only) → `wrangler dev`
  (development, dev mode) → one SAP station → `scripts/sap/check-run.mjs` checks connect → boot → status → authorize
  → start → meter → stop and that the meter readings fit between meterStart and meterStop. The Worker accepts an
  `http://127.0.0.1` registry URL **only** with `ENVIRONMENT=development` and `OCPP_DEV_MODE=true` (`registryUrlAllowed`).
- **tzi-OCTT trigger API** (`src/test-triggers.ts`): `POST /__octt/<token>/api/octt/1.6/<CF-TEST-OCTT-*>/<action>`.
  Off unless `OCPP_TEST_TRIGGERS=true`; the Worker refuses to serve at all if that is set with `ENVIRONMENT=production`;
  needs `OCPP_TEST_TRIGGER_TOKEN` (≥ 32 characters, a secret); 404 for a wrong token. **Not enabled on the deployed
  test Worker**; running it there needs maintainer approval. Results: `docs/ocpp-conformance.md`.

## 3. Secrets: how the Worker reads the charger registry

All of these are Worker **secrets**: never in code, `wrangler.jsonc` `vars`, `VITE_*`, Pages
variables, logs or chat. `/health` reports only `supabaseConfigured` and the mode name.

The Worker supports two modes (`registryMode` in `src/env.ts`; the service key wins if both are set):

| Mode | Secrets | Reads through |
|---|---|---|
| `lookup_token` (**in use**) | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `OCPP_LOOKUP_TOKEN` | `POST /rest/v1/rpc/ocpp_worker_charger_lookup` |
| `service_key` | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | `GET /rest/v1/chargers?select=…,charger_credentials(password_hash)` |

`lookup_token` exists because the service-role key could not be entered (2026-12-18). It keeps the
service key out of Cloudflare entirely:

- `supabase/migrations/0002_ocpp_worker_lookup.sql` adds schema `ocpp_private` (no grants to
  `anon`/`authenticated`), table `ocpp_private.worker_tokens` (SHA-256 of each token only) and the
  `SECURITY DEFINER` function `public.ocpp_worker_charger_lookup(p_identity, p_token)`. Only `anon`
  may execute it, and it raises 42501 unless SHA-256(`p_token`) matches a stored hash. It returns one
  charger's identity, `is_simulated` and password hash, nothing else. Existing tables and RLS are unchanged.
- The token (32 random bytes, base64url, 43 chars) was generated **inside the Cloudflare API session**
  and written straight to the Worker secret; only its SHA-256 left that session and was inserted as
  `worker_tokens.name = 'cloudflare-ocpp'`. Nobody has seen the token.
- Verified in SQL as role `anon`: a wrong or null token is refused; `anon` has no usage on
  `ocpp_private`; `charger_credentials` still has 0 policies.

Rotate the token (Cloudflare API session): generate a new token, `PUT …/workers/scripts/achargex-ocpp/secrets`
with `OCPP_LOOKUP_TOKEN`, then

```sql
update ocpp_private.worker_tokens set token_sha256 = decode('<new sha256 hex>', 'hex'), created_at = now()
 where name = 'cloudflare-ocpp';
```

Revoke immediately: `delete from ocpp_private.worker_tokens where name = 'cloudflare-ocpp';`
(the Worker then fails closed with 503).

To use the service key instead: `npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY` (paste at the prompt).

## What is NOT done (by design, or blocked)

- Uploaded 2026-12-17 through the Cloudflare API (deployment `4de8a9fb`, version `c72a4e07`). To make
  the first upload possible, the account-level workers.dev subdomain `achargex.workers.dev` was created
  (Cloudflare requires one before any Worker upload). At that time its workers.dev address was disabled; it has been the test endpoint since 2026-12-18.
- Routes, custom domains, DNS and real charger traffic need maintainer approval.
- OCPP 2.0.1 is a later phase (AX-OCPP-003); it remains on the Node service. Operator commands, owner
  onboarding and QR labels are on the Worker since 2026-12-18/19.
- Pilot checklist, rollback and cost estimate: `docs/deployment/PILOT_ACCEPTANCE.md`.
  Security review: `docs/security/CLOUDFLARE_SECURITY_REVIEW.md`.
- Hibernation and eviction were not exercised by the tests. The tests check that state is
  persisted in DO storage, not a real eviction.

### Diagnostic files (migration 0034, not live)

Control → Chargers → a charger → Diagnostic file sends `GetDiagnostics`. The charger uploads with HTTPS PUT or POST to
`/ocpp-files/<identity>/<one-time token>/` on this Worker (no Basic auth; the token is the key: one file, one hour, 5 MB).
The file stays in the charger's Durable Object for 7 days, or until the next request. Code: `apps/ocpp-worker/src/diagnostics.ts`.
FTP is not supported: a charger that can only use FTP reports `UploadFailed`, and Control shows it.

### Notifications (migration 0017, live on the test project since 2026-12-19; delivery off)

The database queues notifications (`public.notifications`); the Worker's 5-minute cron sends them
when `NOTIFICATION_JOBS=true`. Code: `apps/ocpp-worker/src/notifications.ts`.

| Setting | Where | Value |
|---|---|---|
| `STATION_JOBS` | `wrangler.jsonc` var | `false`; with the secret `OPENCHARGEMAP_KEY`, see [monthly update](../EVCS_SYNC_OPERATIONS.md#monthly-update) |
| `NOTIFICATION_JOBS` | `wrangler.jsonc` var | `false`; turning it on is AX-OPS-005 |
| `EMAIL_PROVIDER` | var | `log` (default: logs domain + subject, sends nothing) or `resend` |
| `RESEND_API_KEY` | `wrangler secret put RESEND_API_KEY` | from resend.com, restricted to sending |
| `EMAIL_FROM` | `wrangler secret put EMAIL_FROM` (or var) | e.g. `AChargeX <no-reply@mail.your-domain.ph>`, on a domain verified in Resend (SPF/DKIM DNS records) |

Staff (migration 0034): each person chooses alerts by email under Control → Alerts: critical (default), all or none.
The same job then also raises an alert when a commissioned charger has been offline for 10 minutes. With the job off there is no such alert.

Activation (each step needs the maintainer): confirm 0017 is applied → deploy with `NOTIFICATION_JOBS=true`,
`EMAIL_PROVIDER=log` and watch `notification.log` lines in Workers logs → verify a sender domain →
set the two secrets and `EMAIL_PROVIDER=resend`. With `resend` but a missing key or sender, rows
stay queued and retry ("email provider not configured"); nothing is marked sent.

Troubleshooting: `select status, attempts, last_error from public.notifications order by created_at desc limit 20;`
`failed` with "no valid email address" or a 4xx means retrying will not help; `queued` with a
growing `attempts` means the provider or network is failing (backoff 5 min doubling, up to 12 h, 6 tries).
Supabase Auth sends sign-up confirmation and password-reset emails itself (configure SMTP in the Supabase dashboard).
