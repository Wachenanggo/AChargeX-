# AChargeX Project Status

**Purpose:** the only statement of how ready AChargeX is. Tasks are in [TASK.md](TASK.md).
Evidence levels (IMPLEMENTED, TESTED, VERIFIED, ACCEPTED) are defined in [SDLC.md](SDLC.md) section 5.

**Last updated:** 2026-12-25

## Summary

| | |
|---|---|
| **Release level** | 2, Preview ([levels](docs/releases/README.md)). **Not** ready for private beta, a charger pilot or production |
| **Integration branch** | `migration/cloudflare` at `ac468a0`; PRs #4 to #17 merged 2026-12-23 |
| **Deployed** | `ac468a0` on the **test** systems: Worker, database and website preview, 2026-12-23. Production: nothing |
| **Website for users** | Test site connected to the live test backend: `https://migration-cloudflare.achargex.pages.dev`. No approved station yet (AX-DEP-007) |
| **Released versions** | None |
| **Real payments** | Off; no gateway chosen |
| **Physical chargers** | None has ever connected |

**What stops the next level (staging, then private beta):** no admin or owner account exists on the live test project
(AX-OPS-002), nothing has been tested live while
signed in (AX-QA-001), and there is no separate staging database.

## Capabilities

Everything below is merged and deployed to the test systems, but live only the guest view and refused access were checked. Nothing is ACCEPTED.

| Capability | Evidence level | Limits |
|---|---|---|
| Go: find, charge, receipt, garage, account | TESTED | Never run signed in on the live backend |
| Go: RFID cards, reservations, vouchers | TESTED | Same |
| Network: onboarding, chargers, QR, sessions, CSV | TESTED | Same; no live owner exists |
| Control: approvals, fleet, commands, alerts, audit, refunds | TESTED | Same; no live staff account |
| OCPP 1.6J on the Worker | TESTED; boot, heartbeat and status VERIFIED | Verified with the browser test console, not a real charger. Pre-check 62/76, not a certification |
| OCPP 2.0.1 | TESTED on Node only | Not on the Worker (AX-OCPP-003) |
| Live updates | TESTED | Real Realtime service not exercised (AX-QA-001) |
| Payments, refunds, reconciliation | TESTED with a sandbox gateway; PayMongo adapter TESTED against a fake | No real gateway has been called (AX-PAY-001). No independent review |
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
| GitHub Pages | Online, browse only, no backend address. Published from `claude/nice-meitner-26a3s1` at `a085685`, so it does **not** show the Cloudflare work | 2026-12-23 |
| Cloudflare Pages previews | On for every branch, with the test backend variables. The integration-branch address loads and answers; the Worker allows only that preview address | 2026-12-23 |
| Cloudflare Pages production, `achargex.pages.dev` | Off; never deployed, so the address shows no site | 2026-12-23 |
| Test Worker `achargex-ocpp` | Version `950ffd78` from `7eb6701`, `test` mode, test console on, jobs off; variables equal the repository | 2026-12-24 |
| Production Worker | Configured in the repository, not deployed | 2026-12-23 |
| Station directory (AX-GO-007) | Built and tested locally. Migration 0032 is not applied and the Worker is not deployed. 398 open-data stations are built into the test site since 2026-12-25. No DOE data | 2026-12-25 |
| Trip planner, cost log (AX-GO-008) | On the test site. Uses the public route server of FOSSGIS, which is for light use: choose another before a public launch (AX-GO-002) | 2026-12-25 |
| Monthly station update (AX-GO-009) | Built and tested locally, off. Migration 0033 not applied, no key on the Worker | 2026-12-25 |
| Control tools (AX-CTL-002) | Built and tested locally. Migration 0034 not applied, Worker not deployed. Emails also need a sending domain and provider (AX-OPS-005) | 2026-12-25 |
| Supabase test project | Schema equals repository migrations 0001–0031 on every kind. Gateways and payouts off. Database requests timed out five times earlier that day, then worked; cause unknown | 2026-12-23 |
| Render | No AChargeX service | 2026-12-23 |

Details: [live state verification](docs/deployment/LIVE_STATE_VERIFICATION.md).

## Open risks

| Risk | Task |
|---|---|
| Live test project accepts DEMO (free) payments on real chargers: `allow_demo_on_live = true`. Must be reverted before real money | AX-PAY-001 |
| Dependency advisories in development tools only (runtime ones fixed) | AX-SEC-004 |
| No independent review of payment, ledger and security code; it was written and tested by Claude sessions | AX-PAY-001 |
| No branch protection; the default branch is 130+ commits behind | AX-DEP-005 |
| Leaked-password protection is off | AX-SEC-003 |
| No live backup, monitoring or on-call person | AX-OPS-004 |
| No Philippine legal or tax review | AX-OPS-006 |

## Latest test results

All on 2026-12-23. The first column is `1a6c3df` (PRs #4 to #14). The second is PR #15, now merged; PR #16 changed documents only.

| Check | `1a6c3df` | PR #15 |
|---|---|---|
| CI and security checks on GitHub | All green | All green |
| Typecheck; build | OK | Passed in CI |
| `npm test`; Worker tests | 101/101; 97 + 127 + 10 | Passed in CI; 97 + 127 + 10 |
| SQL suites; RLS checks; backup rehearsal | 678 passed (4 more checks tested nothing, AX-PAY-007); 13/13; 13/13 | 699/699; 13/13; 13/13 |
| Browser E2E in Worker mode; real stack | 212/212; 130/130 | Passed in CI; 130/130 |
| Screens; accessibility | 119 without overflow or errors; 174 checks, 0 problems | Passed in CI |
| Runtime dependency advisories | 0 high or critical | Passed in CI |
| Live Worker route probe, not signed in | 64/64 on v12, 2026-12-19 | 71/71 on `950ffd78` (`7eb6701`), 2026-12-24 |
