# AChargeX — Project Completion State

> Persistent tracker. Detailed evidence per milestone lives in `TASK.md` (AX-CF-001) and
> `docs/deployment/ACHARGEX_COMPLETION_STATUS.md`. Statuses: NOT STARTED, IN PROGRESS,
> IMPLEMENTED, TESTED, VERIFIED, BLOCKED, DEFERRED. VERIFIED = checked on a real service.

- **Branch:** `migration/cloudflare`
- **Latest commit:** see `git log -1` (this file is updated with each handoff; last handoff in `SESSION_HANDOFF.md`)
- **Overall:** Development ready (A). Not private-beta, pilot or production ready.
- **Current phase:** 1 (security foundation hardening) alongside 7 (financial gate) and 11 (deployment config).

## Modules

| Module | Status | Notes |
|---|---|---|
| OCPP 1.6J on Worker/DO (boot, heartbeat, status, authorize, start/meter/stop, remote cmds, reservations) | TESTED | Live test endpoint passed boot/heartbeat/status (VERIFIED for those). tzi-OCTT 62/76 (not certification). |
| OCPP 2.0.1 | IMPLEMENTED (Node CSMS only) | Not on the Worker. |
| Go driver app (Cloudflare mode) | TESTED | Browser E2E 92+; real-stack E2E. Live browser call pending Pages variable. |
| Network owner portal (Worker API) | TESTED | `OWNER_API=false` live; migration 0008 not applied live. |
| Control CSMS (Worker API) | TESTED | `CONTROL_API=false` live; migration 0009 not applied live. |
| Live updates (Realtime) | TESTED | Not verified on real Realtime. |
| Payments (gateway-neutral, sandbox) | TESTED | No real gateway chosen; 0012 not live. |
| Stored-value wallet ledger | BLOCKED | Product/legal decision: `docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md`. Per-session prepaid checkout is the current model. |
| RFID cards, reservations, vouchers | TESTED | 0013–0016 not live. |
| Notifications (email/SMS/push) | IN PROGRESS | Backend TESTED: migration 0017 (outbox, preferences, in-app inbox, triggers for welcome/charging started/completed/failed, station approved/rejected, refund, maintenance alert), Worker delivery job (`src/notifications.ts`, providers `log` default + `resend`), flag `NOTIFICATION_JOBS=false`. Not built: web inbox/preferences UI, SMS/push providers, low-balance/top-up (no wallet). 0017 not applied live; no sender domain/key. |
| Privacy policy / terms / PH legal | NOT STARTED | Needs legal review; never claim compliance. |
| CI (typecheck, tests, SQL/RLS, E2E, Docker, visual audit) | VERIFIED | Green on GitHub Actions. |

## Security blockers

| # | Item | Status |
|---|---|---|
| 1 | Production OCPP test console | IMPLEMENTED — refused when ENVIRONMENT=production; `env.production` has it off. Test endpoint keeps it (ENVIRONMENT=test). |
| 2/3 | Production origins / no localhost | IMPLEMENTED — localhost removed; loopback/http refused outside preview/dev. Pages preview origin still on the test endpoint (intended). |
| 4 | Supabase leaked-password protection | BLOCKED — dashboard setting; needs maintainer approval (production security setting). |
| 5 | Test APIs off in production | TESTED — triggers/sandbox/dev mode refused by `checkConfig`. |
| 6 | No secrets in frontend bundle | TESTED earlier (see security review). |
| 7 | Server-side owner/Control authorization | TESTED — SQL 100/100 + 50/50, Worker tests. |

## Deployment

- Test Worker `achargex-ocpp.achargex.workers.dev`: deployed with an older bundle. Redeploy approved 2026-12-19 but BLOCKED: the saved Cloudflare API token is valid for the account but lacks Workers Scripts: Edit ("No access to the specified resource").
- Pages previews on; production deployments, routes, DNS off.
- Production Worker env defined, not deployed.

## Manual approvals required

Applying migrations 0008–0017 live; a Cloudflare token with Workers Scripts: Edit; email sender domain + Resend key (or another provider); turning on OWNER/CONTROL/PAYMENT flags; redeploying the test Worker (now ENVIRONMENT=test); production deploy/DNS; leaked-password protection; payment gateway credentials; DOE dataset permission; any physical charger.
