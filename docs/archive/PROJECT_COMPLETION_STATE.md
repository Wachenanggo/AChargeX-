> **ARCHIVED 2026-12-23. Historical evidence, not current status or instructions.** Replaced by [PROJECT_STATUS.md](../../PROJECT_STATUS.md).

# AChargeX — Project Completion State

> Persistent tracker. Detailed evidence per milestone lives in `TASK.md` (AX-CF-001) and
> `docs/deployment/ACHARGEX_COMPLETION_STATUS.md`. Statuses: NOT STARTED, IN PROGRESS,
> IMPLEMENTED, TESTED, VERIFIED, BLOCKED, DEFERRED. VERIFIED = checked on a real service.

- **Branch:** `migration/cloudflare`
- **Latest commit:** see `git log -1` (CI green on ac7bc9b, run 50467995600; handoff in `SESSION_HANDOFF.md`)
- **Overall:** Development ready (A). Not private-beta, pilot or production ready.
- **Current phase:** 1 (security foundation hardening) alongside 7 (financial gate) and 11 (deployment config).

## Modules

| Module | Status | Notes |
|---|---|---|
| OCPP 1.6J on Worker/DO (boot, heartbeat, status, authorize, start/meter/stop, remote cmds, reservations) | TESTED | Live test endpoint passed boot/heartbeat/status (VERIFIED for those). tzi-OCTT 62/76 (not certification). |
| OCPP 2.0.1 | IMPLEMENTED (Node CSMS only) | Not on the Worker. |
| Go driver app (Cloudflare mode) | TESTED | Browser E2E 92+; real-stack E2E. Live browser call pending Pages variable. |
| Network owner portal (Worker API) | TESTED, live backend ready | 0008 live and schema-verified; `OWNER_API=true` on test Worker v12. No owner account live yet. |
| Control CSMS (Worker API) | TESTED, live backend ready | 0009 live and schema-verified; `CONTROL_API=true` on v12. No staff account live yet. |
| Live updates (Realtime) | TESTED | 0010 live; not verified on real Realtime. |
| Payments (gateway-neutral, sandbox) | TESTED | No real gateway chosen; 0012 live (verified). Reconciliation: 14 kinds after 0025 (repo only, awaiting approval to apply live). `allow_demo_on_live=true` on the test project (free DEMO charging; revert before real money). |
| Stored-value wallet ledger | BLOCKED | Product/legal decision: `docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md`. Per-session prepaid checkout is the current model. |
| RFID cards, reservations, vouchers | TESTED | 0013–0016 live (verified). |
| Notifications (email/SMS/push) | TESTED (email path; `log` provider) | Inbox + email on/off in Account (browser E2E). Backend: migration 0017 (outbox, preferences, in-app inbox, triggers for welcome/charging started/completed/failed, station approved/rejected, refund, maintenance alert), Worker delivery job (`src/notifications.ts`, providers `log` default + `resend`), flag `NOTIFICATION_JOBS=false`. Not built: SMS/push providers, low-balance/top-up (no wallet). 0017 not applied live; no sender domain/key. |
| Privacy notice / terms | IMPLEMENTED (draft) | `/privacy`, `/terms` with a "not in force" banner; linked from sign-up and Account. Legal review required. |
| PH compliance checklist | IMPLEMENTED | `docs/legal/PH_COMPLIANCE_CHECKLIST.md` (DPA, BIR invoicing, BSP stored value, EVIDA/DOE, consumer). Nothing claimed. |
| Account deletion | TESTED | 0018: request/cancel (driver), admin completes in Control; personal data removed, financial records kept; blockers for active sessions/reservations/owned stations. |
| Profile (name, PH mobile) | TESTED | 0020 + shared `normalizePhMobile`; Account editor. |
| Meter validation alerts | TESTED | 0019: backwards, implausible jump, charger clock ahead → warning alert; billing unchanged. |
| ChangeAvailability (out of service) | TESTED | 0021 Control (operator/admin) + 0022 Network (owner, own chargers only); real-stack round trips incl. Scheduled and Rejected. |
| Owner CSV report | TESTED | Network → Session records → Download CSV (Manila time, formula-safe). |
| Notification delivery health | TESTED | 0023: Control panel with counts and recent failures (email domain only). |
| Operator troubleshooting guide | IMPLEMENTED | `docs/operations/TROUBLESHOOTING.md`. |
| Physical charger pilot preparation | IMPLEMENTED; preflight run live | `pilot_preflight.sql` live 2026-12-19: blocked on accounts (no admin, no approved owner) and the charger itself. Runbook `PILOT_ACCEPTANCE.md`. |
| Web ↔ Worker API contract (Go/Network/Control) | TESTED; live VERIFIED unauthenticated | 60 calls in `packages/shared/src/web-worker-calls.ts`; web scan + router tests; live v12 probe 64/64. Signed-in live run needs test accounts. |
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

## Live schema

- Live Supabase (`kxdoqropsbecmzjygwef`) has 0001–0023 plus the former live-only `harden_functions` (now repo 0024)
  and a test toggle `0024_live_test_free_demo`. Schema fingerprint equal to the repo on all 9 object kinds
  (2026-12-19): `docs/deployment/LIVE_STATE_VERIFICATION.md`.

## Deployment

- Test Worker `achargex-ocpp.achargex.workers.dev`: version 12 (2026-12-19 07:38 UTC, uploaded by API, current routes)
  with hand-set vars (ENVIRONMENT=production, OWNER/CONTROL on). The session proxy token is read-only for Workers;
  the Cloudflare MCP connector has Workers Scripts write. Exact permissions and the two deploy paths:
  `LIVE_STATE_VERIFICATION.md` §3. `wrangler.jsonc` now has OWNER/CONTROL on to match.
- Pages previews on; production deployments, routes, DNS off.
- Production Worker env defined, not deployed.

## Manual approvals required

Whether the test Worker runs ENVIRONMENT=test (console on) or production (as v12); a Cloudflare session token with Workers Scripts: Edit (or deploy via the MCP connector); creating/promoting live owner and admin test accounts; reverting `allow_demo_on_live` before real money; email sender domain + Resend key (or another provider); turning on OWNER/CONTROL/PAYMENT flags; redeploying the test Worker (now ENVIRONMENT=test); production deploy/DNS; leaked-password protection; payment gateway credentials; DOE dataset permission; any physical charger.
