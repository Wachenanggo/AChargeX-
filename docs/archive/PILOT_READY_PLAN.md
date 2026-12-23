> **ARCHIVED 2026-12-23. Historical evidence, not current status or instructions.** Replaced by [PILOT_ACCEPTANCE.md](../deployment/PILOT_ACCEPTANCE.md).

# AChargeX — historical supervised-pilot plan (superseded)

> **Superseded on 2026-12-19.** This document records an earlier Oracle/Northflank + Node CSMS deployment proposal. The active direction is the free-first Cloudflare Pages + Workers/Durable Objects + Supabase migration on `migration/cloudflare`, with the Node CSMS retained as fallback. Do not follow the Oracle/Northflank steps below as the current deployment plan. Use `docs/deployment/CLOUDFLARE_WORKERS.md`, `docs/deployment/FREE_FIRST_DEPLOYMENT.md`, `docs/cloudflare-ocpp-migration.md` and `TASK.md` for current status. Production routing, live payment activation and DNS changes still require explicit approval.


**Host choice:** the code work below is the same on any always-on host, because it uses the same Docker image. I'll write deploy steps for both:
- **Northflank** free Developer Sandbox: builds from GitHub, has automatic HTTPS, supports WebSockets and lists a Singapore region. It's easier from an iPad. Whether the free tier includes Singapore, and its CPU/RAM limits, is still unconfirmed.
- **Oracle Always Free:** more power, but you have to run the server yourself.

You try sign-up and pick the one that works. Render and Vercel free tiers sleep when idle, so they're not suitable for chargers.

## Context
The user asked to "finish the app like ready to go" and chose **Oracle Always Free** as the server host and a **supervised pilot** scope. The app already works end to end with simulators: it passed a full charging test with the third-party simulator, Supabase is live with 18 RLS tables, and sign-up and sign-in work on Pages. What is missing is the production-hardening and release-gate evidence in `docs/deployment/FREE_FIRST_DEPLOYMENT.md` §8, plus a server the Pages site can reach. Real payments stay **off** until a PayMongo merchant account is approved. During the pilot, charging is free or uses the owner-only demo wallet.

Current state checked in `apps/ocpp/src/main.ts`:
- `DEMO_MODE` already defaults to false when Supabase is configured.
- `SIMULATOR` and `ALLOW_UNREGISTERED_CHARGERS` follow `DEMO_MODE`.
- **`CORS_ORIGIN` defaults to `'*'`.** This is the main gap.
- `deploy/oracle/.env.example` only has `OCPP_DOMAIN`.

## Work I do (code, tests, docs) on `claude/nice-meitner-26a3s1`

1. **Production config guard (AX-SEC-001)**
   - In `main.ts`, move config parsing into a pure `loadConfig(env)` in `apps/ocpp/src/config.ts` so it can be tested.
   - When not in demo mode, fail at startup if any of these hold:
     - `CORS_ORIGIN` is missing or `*`.
     - `PUBLIC_APP_URL` is missing.
     - `SIMULATOR=true` without `SIM_SECRET`.
     - `ALLOW_DEMO_PAYMENT_ON_REAL=true` without an explicit `PILOT_DEMO_WALLET=true`.
   - Support a comma-separated list of exact CORS origins (Pages origin plus the app domain). Check this against the existing CORS handling in `apps/ocpp/src/api.ts` and `app.ts`, and reuse it.
   - Add unit tests in `apps/ocpp/test/` covering each refusal and the happy path.
2. **Oracle deploy bundle**
   - Fill out `deploy/oracle/.env.example` with every production variable and safe defaults. Secrets stay as placeholders and are never committed.
   - Confirm the Caddyfile proxies HTTPS, SSE (no buffering) and WSS `/ocpp/*` to the container, and that no internal ports are published in `docker-compose`.
   - Add a `deploy/oracle/README` step list written for an iPad user: Oracle web console, Cloud Shell, DuckDNS, `docker compose up -d`.
3. **ARM64 build gate**
   - Run `docker buildx build --platform linux/arm64` locally if QEMU or buildx works here.
   - Add a GitHub Actions job on the `ubuntu-24.04-arm` runner that builds the image and runs `npm test`. This gives real ARM evidence without needing the VM.
4. **Live Supabase RLS negative tests** (via MCP `execute_sql`, test rows removed afterwards)
   - As driver A, using `set local role authenticated` and `request.jwt.claims`:
     - Cannot read driver B's sessions or payments.
     - Cannot update their own `role`.
     - Cannot insert into `charger_credentials` or `webhook_events`.
   - An owner cannot see another owner's stations or chargers.
   - Record the queries and results in `supabase/tests/` and TASK.md.
5. **Remaining AX-OPS-001 tests**
   - Test QR generate and revoke end to end: a revoked token no longer resolves.
   - Assert that audit events are written for approve, commission and remote commands, extending the existing CSMS tests.
6. **Pages ↔ server wiring**
   - Document setting the `VITE_API_URL` repo variable to `https://<domain>` and the CORS origin `https://wachenanggo.github.io`.
   - Make sure "Preview mode" switches off once the API is reachable. The existing check in `apps/web/src/go/data.tsx` should do this; verify it.
7. **Go-live checklist**
   - Write `docs/deployment/PILOT_GO_LIVE.md`. Each §8 gate gets one of: done with evidence, needs user action, or blocked (payments, hardware).
   - Update TASK.md (AX-SEC-001/002, AX-DEP-002, AX-OPS-001) with evidence only.
8. Run the quality gates (`npm test`, `typecheck`, `build`, e2e, screen audit), then commit and push. I'll open a PR only if asked.

Also add `docs/deployment/NORTHFLANK.md`, a step list for the iPad:
- Create a service from GitHub that uses the root Dockerfile, with port 8080 set to public HTTP.
- List the env vars to set, with secrets entered as Northflank secrets.
- Add a health check on `/api/health`.

## User steps (things I can't do from here)
1. **Northflank, try this first:** sign up, connect GitHub, create the service following the doc, choose Singapore if offered, and enter `SUPABASE_SERVICE_ROLE_KEY` in its secrets yourself. Never paste the key in chat.
   **Or Oracle:**
   - Create an Ampere A1 Ubuntu 24.04 VM with only ports 80 and 443 open.
   - Point a DuckDNS name at it.
   - Copy `.env.example` to `.env` and enter the key there.
   - Run `docker compose up -d`.
2. Send me the public URL. I'll run the remote smoke tests: health, SSE, WSS with a simulator, and CORS.
5. Set the GitHub variable `VITE_API_URL` and rerun the Pages workflow.
6. Charger: buy only after the seller confirms a custom server URL plus ID and password (questions already given).

## Out of scope / blocked
- Live payments (PayMongo approval needed).
- Backup-restore drill on Supabase Free: documented as a manual export only.
- Real charger hardware test.

## Verification
- `npm test` passes, including the new config-guard and QR/audit tests.
- `npm run typecheck` and `npm run build` pass. The ARM workflow job is green.
- Local container run with production env:
  - Starting with `CORS_ORIGIN=*` refuses to start.
  - Starting with the correct env serves `/api/health`.
  - An unknown charger is rejected.
  - A registered simulator charges on 1.6 and 2.0.1.
- The Supabase RLS negative queries return 0 rows or permission errors, and the test rows are cleaned up.
- After the user's VM is up: remote smoke tests against `https://<domain>`, and the Pages site shows live mode.
