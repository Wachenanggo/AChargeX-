# Security review: Cloudflare OCPP Worker and customer API (2026-12-18)

Scope: `apps/ocpp-worker` (OCPP endpoint, charger DO, customer API, `/sim`, `/test`), Supabase migrations
0002–0007 on project `kxdoqropsbecmzjygwef`, and the web app's `VITE_CHARGING_API_URL` routing.
Reviewer: Claude Code, on branch `migration/cloudflare`. Every check listed was run. Nothing here was pen-tested by a third party.

## Trust model

| Caller | Proves identity with | Can do |
|---|---|---|
| Charger | WebSocket Basic auth (Security Profile 1), HMAC-SHA256 hash in `charger_credentials` | OCPP 1.6J for its own identity only (one DO per identity) |
| Customer browser | Supabase user JWT, forwarded unchanged to PostgREST, which verifies it | read own sessions/payments, start/stop own sessions |
| Worker | `OCPP_LOOKUP_TOKEN` (only its SHA-256 is stored in `ocpp_private.worker_tokens`) | call the token-gated `SECURITY DEFINER` functions |

- The service-role key is **not** used anywhere in Cloudflare or in the browser.
- The Worker decodes the JWT `sub` only to filter list queries; authorization always happens in Postgres (`auth.uid()` plus RLS).
- State-changing functions (`cf_session_create`, `cf_session_stop`) need **both** the user JWT and the Worker token. A browser cannot call them directly.
- Price, tariff, energy and totals never come from a request. They are read from the station tariff and meter values in the database.

## Findings

| # | Severity | Finding | Status |
|---|---|---|---|
| S1 | Medium (defence in depth) | `public.profiles`: role `anon` held INSERT/UPDATE/DELETE on every column, including `role`. `authenticated` held INSERT and table-wide UPDATE. RLS blocked actual abuse: the self-update policy and the `profiles_role_guard` trigger refused role changes. But a single policy mistake would have allowed privilege escalation. | **Fixed** by migration `0007_profiles_least_privilege.sql` (applied): anon has no write grants; authenticated may only `UPDATE (full_name)`. Verified (rolled back): signup trigger still creates the profile; anon update refused even with forged claims; a user can rename themself; a role self-update is refused. |
| S2 | Low | Leaked-password protection is disabled in Supabase Auth. | **Owner action**: Dashboard → Authentication → Policies → enable. |
| S3 | Info | Advisor WARNs "SECURITY DEFINER function executable by anon/authenticated" for `ocpp_worker_*`, `cf_session_*`, `cf_test_stations`, `cf_public_config`. | Accepted: each function checks the Worker token first (42501 otherwise) and has `search_path=''`. `cf_public_config` returns one boolean. |
| S4 | Info | RLS enabled with no policies on `ocpp_private.*`, `charger_credentials`, `webhook_events`. | Intended: these are reachable only through the definer functions. |
| S5 | Low | `ALLOWED_ORIGINS` on the test endpoint includes `http://localhost:5173`. | **Fixed (2026-12-19):** removed from `wrangler.jsonc`; the Worker also drops loopback and plain-http origins unless ENVIRONMENT is preview/development (`test/origins.test.ts`). The test console is refused when ENVIRONMENT is exactly `production`; the test endpoint now runs as ENVIRONMENT `test` (still strict for dev mode, triggers, sandbox). A separate `env.production` block exists in `wrangler.jsonc` with the console off; not deployed. |
| S6 | Low | `/sim` and `/test` are enabled on the test endpoint (`OCPP_TEST_CONSOLE=true`). They only accept `CF-TEST-*` identities and the same origin. | Set `OCPP_TEST_CONSOLE=false` before production. |

## Negative tests (all run; all passed)

SQL, run as the real roles with `set local role` and JWT claims, inside transactions that were rolled back:

- Bad, null or other token → 42501 on every Worker function.
- Anon cannot create sessions. A customer cannot read or stop another customer's session (P0002 → HTTP 404).
- Operator cannot start a session for someone else. Operator can stop or cancel.
- A driver cannot change their own role or call `set_user_role`.
- Direct INSERT into `charging_sessions` or `payment_transactions` is refused. UPDATE of a session by its owner affects 0 rows.
- DEMO payment is refused on a live charger unless `allow_demo_on_live`. Real providers that are not configured are refused.
- Out-of-range limit, offline charger and busy connector are refused. The starts-per-minute rate limit gives 54000 → HTTP 429.
- Idempotency: the same key returns the same session, and no second RemoteStart is sent.

Worker tests (workerd, `test/registry/api.test.ts` and others):

- Missing or expired JWT → 401.
- Foreign Origin on POST → 403 `forbidden_origin`. Preflight from a foreign origin → 403.
- Database errors are not leaked: only our own error codes pass their message through; anything else is a generic 502, and an unreachable database gives 503.
- Malformed body, bad connector id or bad limit → 400.
- Charger auth: unknown identity 404, wrong password 401, failed-login throttle, simulated identities isolated, dev mode refused in production.

Mutation checks: removing the Offline mapping, the stop-queue flush, or the start-failed path makes tests fail.

## Secrets inventory

| Secret | Where | Seen by a person? |
|---|---|---|
| `SUPABASE_URL` | Worker secret | yes (not sensitive) |
| `SUPABASE_PUBLISHABLE_KEY` | Worker secret | publishable by design |
| `OCPP_LOOKUP_TOKEN` | Worker secret, generated inside the Cloudflare API session | no; only its SHA-256 is in Supabase |
| Service-role key | not used | — |
| Charger passwords | shown once to the owner at creation; HMAC hash only in the database | owner only |

`VITE_CHARGING_API_URL` is a public URL, not a secret.
