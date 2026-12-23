# AChargeX Project Status

**Purpose:** the only statement of how ready AChargeX is. Tasks are in [TASK.md](TASK.md).
Evidence levels (IMPLEMENTED, TESTED, VERIFIED, ACCEPTED) are defined in [SDLC.md](SDLC.md) section 5.

**Last updated:** 2026-12-23

## Summary

| | |
|---|---|
| **Release level** | 2, Preview ([levels](docs/releases/README.md)). **Not** ready for private beta, a charger pilot or production |
| **Integration branch** | `migration/cloudflare` |
| **Released versions** | None |
| **Real payments** | Off; no gateway chosen |
| **Physical chargers** | None has ever connected |

**What stops the next level (staging, then private beta):** no admin or owner account exists on the live test project
(AX-OPS-002), the test Worker's settings differ from the repository (AX-DEP-004), nothing has been tested live while
signed in (AX-QA-001), and there is no separate staging database. Work since 2026-12-19 is in unmerged pull requests
(#4 to #14), so this file describes the last branch of that stack.

## Capabilities

| Capability | Evidence level | Limits |
|---|---|---|
| Go: find, charge, receipt, garage, account | TESTED | Never run signed in on the live backend |
| Go: RFID cards, reservations, vouchers | TESTED | Same |
| Network: onboarding, chargers, QR, sessions, CSV | TESTED | Same; no live owner exists |
| Control: approvals, fleet, commands, alerts, audit, refunds | TESTED | Same; no live staff account |
| OCPP 1.6J on the Worker | TESTED; boot, heartbeat and status VERIFIED | Verified with the browser test console, not a real charger. Pre-check 62/76, not a certification |
| OCPP 2.0.1 | TESTED on Node only | Not on the Worker (AX-OCPP-003) |
| Live updates | TESTED | Real Realtime service not exercised (AX-QA-001) |
| Payments, refunds, reconciliation | TESTED with a sandbox gateway; PayMongo adapter TESTED against a fake | No real gateway has been called (AX-PAY-001) |
| Commission, owner ledger, payouts | TESTED | Payouts are off; no owner has terms; needs legal review (AX-OPS-006) |
| Stored-value wallet | Not built | Deferred (AX-PAY-002) |
| Notifications | TESTED | Delivery is off; no email has been sent (AX-OPS-005) |
| Account deletion, profile, meter alerts | TESTED | — |
| Privacy notice and terms | IMPLEMENTED (draft) | Not in force; no legal review (AX-OPS-006) |
| Responsive layout, 320–1440 px; accessibility | TESTED | No person has used a screen reader (AX-QA-003) |
| Backup and restore | TESTED on local databases | Never run on Supabase; no live backup exists (AX-OPS-004) |
| Monitoring, incident response | Process written only | No on-call person; nothing sends alerts (AX-OPS-004) |

## Environments

| Environment | State | Checked |
|---|---|---|
| GitHub Pages | Online, browse only. Published from `claude/nice-meitner-26a3s1` at `a085685`, so it does **not** show the Cloudflare work | 2026-12-23 |
| Cloudflare Pages previews | On for every branch; no backend variables set | 2026-12-23 |
| Cloudflare Pages production | Off | 2026-12-23 |
| Test Worker `achargex-ocpp` | v12, unchanged since 2026-12-19; variables differ from the repository | 2026-12-23 |
| Production Worker | Configured in the repository, not deployed | 2026-12-23 |
| Supabase test project | Schema equalled repository migrations 0001–0024 on 2026-12-19; 0025–0029 not applied. **Could not be reached on 2026-12-23** (two timeouts, cause unknown) | 2026-12-19 |
| Render | No AChargeX service | 2026-12-23 |

Details: [live state verification](docs/deployment/LIVE_STATE_VERIFICATION.md).

## Open risks

| Risk | Task |
|---|---|
| Live test project accepts DEMO (free) payments on real chargers: `allow_demo_on_live = true`. Must be reverted before real money | AX-PAY-001 |
| Dependency advisories in development tools only (runtime ones fixed, in review) | AX-SEC-004 |
| No branch protection; the default branch is 130+ commits behind | AX-DEP-005 |
| Leaked-password protection is off | AX-SEC-003 |
| No live backup, monitoring or on-call person | AX-OPS-004 |
| No Philippine legal or tax review | AX-OPS-006 |

## Latest test results

| Check | Result | Commit and date |
|---|---|---|
| Full CI on the pull requests | Green on #4 to #12; see GitHub for #13 and #14 | 2026-12-23 |
| Typecheck; `npm test`; Worker tests | OK; 101/101; 97 + 127 + 10 | `feat/opening-hours`; Worker on `feat/worker-frame-log`; 2026-12-23 |
| SQL suites; RLS checks; backup rehearsal | 0 failed; 13/13; 13/13 | `feat/worker-frame-log`, 2026-12-23 |
| Browser E2E: Worker mode; demo; real stack | 212/212; 12/12; 130/130 | `feat/opening-hours`; real stack on `feat/worker-frame-log`; 2026-12-23 |
| Screens; accessibility | 119 without overflow or errors; 174 checks, 0 problems | `feat/opening-hours`, 2026-12-23 |
| Live Worker route probe, not signed in | 64/64 | v12, 2026-12-19 |
