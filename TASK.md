# AChargeX Tasks

**Purpose:** the only backlog. Status rules are in [SDLC.md](SDLC.md) section 5, the record format is in the
[task template](docs/requirements/TASK_TEMPLATE.md), and readiness is in [PROJECT_STATUS.md](PROJECT_STATUS.md).
Records of finished tasks are in the archive: [2026-12-24](docs/archive/TASK_HISTORY_2026-12-24.md), [2026-12-23](docs/archive/TASK_HISTORY_2026-12-23.md) and [before](docs/archive/TASK_HISTORY_2026-12-19.md).
A task without a named owner belongs to the next session, or to the maintainer when it is `BLOCKED` on them.

**Next task:** the highest-priority `READY` row. On 2026-12-25 there is none: every open task waits for the maintainer, hardware or a decision.

## Index

| ID | Title | Priority | Risk | Status | Depends on, or blocked by |
|---|---|---|---|---|---|
| AX-OPS-003 | SDLC and governance cleanup | P1 | DOCS | DONE | Merged in PR #4, `4609ea0` |
| AX-SEC-004 | Fix high and critical dependency advisories | P0 | SECURITY | DONE | Merged in PR #5, `096d845`; on the test systems since 2026-12-23 |
| AX-PAY-004 | PayMongo adapter, delayed refunds and missed-webhook recovery | P0 | PAYMENT | DONE | Merged in PR #6, `c0ae68d`; on the test systems since 2026-12-23 |
| AX-PAY-005 | Commission, owner ledger and manual payouts | P1 | PAYMENT | DONE | Merged in PR #7, `434a310`; on the test systems since 2026-12-23 |
| AX-PAY-006 | Return payments that arrive after a failure | P0 | PAYMENT | DONE | Merged in PR #11, `3a4d7bb`; on the test systems since 2026-12-23 |
| AX-OPS-008 | Repository and SDLC reconciliation | P1 | DOCS | DONE | Merged in PR #16, `1818283` |
| AX-PAY-007 | Recover payments, refunds and starts that get stuck | P0 | PAYMENT | DONE | Merged in PR #15, `6870b88`; on the test systems since 2026-12-23 |
| AX-QA-002 | Accessibility and tablet interaction check | P1 | UI | DONE | Merged in PR #9, `0b411b0`; on the test systems since 2026-12-23 |
| AX-GO-004 | Change the car and its plate number; set a new password | P1 | UI | DONE | Merged in PR #19, `97908cf`; on the test systems since 2026-12-23 |
| AX-QA-003 | Screen-reader check by a person | P1 | UI | BLOCKED | A person with a phone or computer that has a screen reader |
| AX-DEP-004 | Decide test Worker environment and redeploy | P0 | DEPLOY | DONE | Deployed 2026-12-23 in `test` mode, 71/71 routes |
| AX-DB-001 | Apply migrations 0025–0030 to the live test project | P0 | DATA | DONE | Applied 2026-12-23, schema equals the repository |
| AX-DEP-007 | Connect the website to the backend | P0 | DEPLOY | BLOCKED | Connected 2026-12-23. Sign-in with a real account waits for AX-OPS-002 |
| AX-OPS-002 | Create first live admin and approved owner | P0 | SECURITY | BLOCKED | Maintainer: sign up, approve role promotion |
| AX-SEC-003 | Turn on leaked-password protection | P1 | SECURITY | BLOCKED | Maintainer: Supabase Auth setting |
| AX-DEP-005 | Branch migration and protection | P1 | DEPLOY | BLOCKED | Maintainer decisions listed in the record |
| AX-QA-001 | Signed-in live run and real Realtime check | P0 | SECURITY | BLOCKED | AX-OPS-002 |
| AX-SEC-002 | Role and RLS negative tests on the live project | P0 | SECURITY | BLOCKED | AX-OPS-002 |
| AX-OCPP-002 | Physical OCPP 1.6J charger pilot | P0 | OCPP | BLOCKED | Hardware, AX-OPS-002, AX-QA-001 |
| AX-PAY-001 | Real payment gateway | P0 | PAYMENT | BLOCKED | Maintainer: choose provider, merchant account, credentials |
| AX-OCPP-005 | Prepare for Gold Cable chargers | P2 | OCPP | DONE | Merged in PR #21, `12b9b5d`; on the test systems since 2026-12-24. Real test: AX-OCPP-002 |
| AX-GO-005 | Open-data stations on the Find map and list | P2 | UI | DONE | Merged in PR #20, `84352be`; on the test site since 2026-12-24 |
| AX-GO-007 | Directory of stations not on AChargeX: import, map, reports, Control | P1 | DATA | IN_REVIEW | Merged in PR #24, `50bee0e`. Maintainer: reconnect the accounts, approve migration 0032 and the Worker deploy |
| AX-GO-008 | Trip planner, driving view, charging cost log, saved stations | P2 | UI | DONE | Merged in PR #25, `903e711`; on the test site since 2026-12-25 |
| AX-GO-009 | Monthly station update inside the app | P2 | DATA | IN_REVIEW | Merged in PR #25, `903e711`. Maintainer: approve migration 0033, the key and the Worker deploy |
| AX-CTL-002 | Control tools: start a charge, diagnostic file, alert emails, roles | P1 | SECURITY | IN_REVIEW | Maintainer: merge the PR, then approve migration 0034 and the Worker deploy |
| AX-GO-003 | DOE external station layer | P2 | DATA | BLOCKED | DOE data file and written reuse permission |
| AX-OPS-005 | Turn on email notifications | P2 | DEPLOY | BLOCKED | Sender domain, provider key, approval |
| AX-GO-006 | New AChargeX logo and app icon | P2 | UI | DONE | Merged in PR #22, `7eb6701`; on the test site since 2026-12-24 |
| AX-OPS-006 | Legal, tax and privacy review | P1 | DOCS | BLOCKED | Philippine lawyer and accountant |
| AX-SEC-001 | Production configuration and origin review | P0 | SECURITY | BACKLOG | — |
| AX-SEC-005 | Dependency and code scanning in CI | P1 | SECURITY | DONE | Merged in PR #10, `71db052` |
| AX-OPS-007 | Backup and restore tools, rehearsed locally | P0 | DEPLOY | DONE | Merged in PR #12, `813dd8f` |
| AX-OPS-004 | Live backup, monitoring, on-call, rollback rehearsal | P0 | DEPLOY | BLOCKED | Maintainer: person, storage place, approval |
| AX-DB-002 | Separate production database, with hardened grants | P0 | DATA | BACKLOG | Maintainer: project and cost |
| AX-DEP-006 | Production Worker and Pages release | P0 | DEPLOY | BACKLOG | AX-DB-002, AX-DEP-005, AX-SEC-001, AX-OPS-004 |
| AX-GO-001 | Compare Go screens with the visual references | P2 | UI | DONE | Merged in PR #14, `1a6c3df`; on the test systems since 2026-12-23 |
| AX-GO-002 | Choose production map tile and place-search provider | P1 | UI | BACKLOG | Maintainer: provider and cost |
| AX-NET-001 | Structured opening-hours editor | P3 | UI | DONE | Merged in PR #14, `1a6c3df`; on the test systems since 2026-12-23 |
| AX-CTL-001 | OCPP message log and unregistered chargers on the Worker | P2 | OCPP | DONE | Merged in PR #13, `4d1f4b7`; on the test systems since 2026-12-23 |
| AX-OCPP-003 | OCPP 2.0.1 on the Worker | P2 | OCPP | BACKLOG | AX-OCPP-002 |
| AX-OCPP-004 | External test-suite run for OCPP 2.0.1 on Node | P2 | OCPP | BACKLOG | AX-OCPP-003: test the 2.0.1 code that will be released. Also needs 2.0.1 test triggers, which do not exist |
| AX-QA-004 | Load and Cloudflare quota measurement | P1 | OCPP | BACKLOG | — |
| AX-PAY-002 | Stored-value wallet | P3 | PAYMENT | DEFERRED | Legal decision: [wallet scope](docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md) |
| AX-PAY-003 | Loyalty points | P3 | PAYMENT | DEFERRED | Would add a second discount path beside vouchers |
| AX-DEP-001 | Render demo service and live smoke test | P3 | DEPLOY | DEFERRED | Cloudflare is the target (ADR-005) |
| AX-DEP-002 | Vercel frontend preview | P3 | DEPLOY | DEFERRED | Cloudflare is the target (ADR-005) |
| AX-DEP-003 | Always-on Node backend | P3 | DEPLOY | DEFERRED | Fallback only (ADR-005); operations work moved to AX-OPS-004 |

## Active and ready records

### AX-GO-007 — Directory of stations not on AChargeX

- **Status:** IN_REVIEW
- **Module:** Go, Control, Worker, database, shared
- **Priority:** P1
- **Risk:** DATA (also UI and SECURITY: new tables, public read, new admin functions)
- **Owner:** Claude Code session; maintainer approves
- **Business requirement:** maintainer request of 2026-12-24: show Philippine charging stations nationwide from lawful sources, apart from chargers we run
- **User story:** As a driver, I want to find any charger near me and know how far to trust the information, so that I do not drive for nothing.
- **Dependencies:** None to merge. The DOE list itself stays in AX-GO-003
- **Technical design:** [method](docs/EVCS_DATA_ACQUISITION.md), [schema](docs/EVCS_DATABASE_SCHEMA.md), [API](docs/EVCS_API.md). Reuses the Find map and list, open data of AX-GO-005, role functions, audit log and Control components
- **Acceptance criteria:**
  - [x] The DOE site was inspected; findings and what stays unknown are written down
  - [x] One reader for CSV, JSON, GeoJSON and paged feeds; missing values stay empty
  - [x] Repeated imports make no copies; history, source and permission are kept
  - [x] No import, sync or display without recorded permission
  - [x] Go: filters, labels for the kinds of station, report and suggest
  - [x] Control: import, export, sync, copies, flags, reports, sources, log
  - [ ] Applied and checked on the test systems (needs approval)
- **Test cases:** [test report](docs/EVCS_TEST_REPORT.md)
- **Security impact:** new tables have no direct rights; roles are checked in SQL; reports need sign-in and are limited to 10 a day; the feed address is https and set by administrators only
- **Database migration impact:** adds 0032; one existing function changes (`scrub_profile_extras`, account deletion)
- **Deployment impact:** migration first, then the Worker, then the website. An older website keeps working
- **Rollback:** header of migration 0032; the website falls back to its built-in stations
- **Evidence:** [test report](docs/EVCS_TEST_REPORT.md)

## Blocked records: what unblocks each one

These get the full template record when the blocker is removed.

### AX-GO-008 — Trip planner, driving view, charging cost log, saved stations

- **Status:** DONE
- **Module:** Go
- **Priority:** P2
- **Risk:** UI
- **Owner:** Claude Code session; maintainer approves
- **Business requirement:** maintainer requests of 2026-12-24 and 25: the useful features of another charging app, and trip planning as in ABRP
- **User story:** As a driver, I want to know if my battery lasts, where to charge on the way and what I spend, so that I can plan.
- **Dependencies:** AX-GO-007 (stations). Before a public launch, AX-GO-002: our own or a paid route server, set with `VITE_ROUTING_URL`
- **Technical design:** `trip.ts` picks stops on a road route from an OSRM server (`routing.ts`); `DriveMode.tsx` follows it on GPS; `charging-log.ts` and `saved.ts` keep data in the browser only. Reuses the station directory, the map, place search and the design system. No text, picture or design of another app was copied
- **Acceptance criteria:**
  - [x] Stops are real listed fast chargers with the right plug, reachable with the reserve; DEMO and customers-only places are left out
  - [x] Every battery, time and cost figure from the app is called an estimate
  - [x] DEMO sessions are not counted as spending; the timer says it does not control a charger
  - [x] A place is sent to the route server only after Plan trip, and the page and privacy notice say so
  - [ ] A drive with a real phone (follow-up, by the maintainer)
- **Test cases:** `charging-log.test.ts`, `trip.test.ts`, browser E2E, accessibility and screenshot scripts
- **Security impact:** no new API, role or secret. Start, stops and destination go to a third party without name or account
- **Database migration impact:** None
- **Deployment impact:** website only
- **Rollback:** revert the pull request; data in browsers is ignored
- **Evidence:** pull request checks. A Manila to Baguio route from the real server was planned and followed with a simulated position on 2026-12-25. After the merge the same trip was planned on the test site

### AX-CTL-002 — Control tools: start a charge, diagnostic file, alert emails, roles

- **Status:** IN_REVIEW · **Module:** Control, Worker, database · **Priority:** P1 · **Risk:** SECURITY, OCPP, DATA · **Owner:** Claude session
- **Business requirement:** staff run chargers and staff access from the screen, without SQL and without visiting the site.
- **User story:** as an operator I start a waiting charge when a driver's card does not work; as an administrator I test a charger, read its log and hear about faults; as a super administrator I give and take staff roles.
- **Dependencies:** AX-OPS-005 for real emails (sending domain, provider key, `NOTIFICATION_JOBS`). AX-OPS-002 for the first administrator. Migrations 0032 and 0033 come first.
- **Technical design:** migration `0034_cf_control_tools.sql`; `apps/ocpp-worker/src/diagnostics.ts` (one-time upload address, file kept by the charger's Durable Object); new calls in `operator-api.ts`; `ChargerDetail.tsx` and `Ops.tsx` in Control.
  A start is settled by the session, not by the charger's first answer. A driver's charge can be started only when it already has its payment hold and waits for the card.
  A test charge is DEMO, in the administrator's own name, ₱1 to ₱200, and only where DEMO charges are allowed on real chargers or on `CF-TEST-*`.
- **Acceptance criteria:** no charge without a hold; pending until the charger starts; roles only by a super administrator, never their own, with a reason in the audit log; the upload address works once, for an hour, and appears in no log; the screen says when emails are not sent; no overflow from 320 to 1440 px.
- **Test cases:** `supabase/tests/control_tools_test.sql`, `apps/ocpp-worker/test/registry/control-tools.test.ts`, section 13 of `scripts/e2e/control-integration.mjs`, the Control part of `scripts/e2e/web-cloudflare-mode.ts`.
- **Security impact:** a new public upload route. It answers 404 unless the 128-bit token matches a request of the last hour, checked before the body is read; 5 MB limit; one file. Files are not scanned for viruses and are only downloaded, never shown. Role changes and downloads are audited. Independent review is still missing.
- **Database migration impact:** 0034, after 0033. Not applied anywhere.
- **Deployment impact:** migrations 0032 to 0034, then the Worker. Until then the new parts of Control show an error on the test site; the rest is unchanged.
- **Rollback:** deploy the previous Worker, revert the PR, then the SQL steps in the header of 0034.
- **Evidence:** 2026-12-25, local only: SQL 888, RLS 13, Worker 98 + 151 + 10, unit 145, real Worker with real database 173, browser 376; 0 failed.
- **Limits:** no real charger has sent a file. Chargers that send files only by FTP cannot do it here; Control then says that it failed. No phone push. The charger-offline alert needs `NOTIFICATION_JOBS`.

### AX-GO-009 — Monthly station update inside the app

- **Status:** IN_REVIEW
- **Module:** Worker, database, shared
- **Priority:** P2
- **Risk:** DATA
- **Owner:** Claude Code session; maintainer approves
- **Business requirement:** maintainer request of 2026-12-25: update the stations every month, done by the app
- **User story:** As a driver, I want the map to stay current, so that I do not drive to a closed charger.
- **Dependencies:** AX-GO-007 applied (migration 0032)
- **Technical design:** `station-jobs.ts` in the existing cron, off by default; 0033 decides when it is due and uses the same import as Control; the converter is shared with `scripts/openchargemap.mts`
- **Acceptance criteria:**
  - [x] Runs a month after the last good update; a failed one is tried again a day later
  - [x] A failed or incomplete list (under 80%) changes nothing and shows in Control
  - [x] Approved corrections stay; stations that are gone leave the map and keep their record
  - [ ] First run watched on the test Worker
- **Test cases:** `station-jobs.test.ts`, `supabase/tests/evcs_test.sql`
- **Security impact:** two functions behind the Worker token; the key is a Worker secret, sent only to api.openchargemap.io
- **Database migration impact:** 0033, after 0032. Not applied
- **Deployment impact:** `STATION_JOBS` stays `false` until the maintainer approves. Risk: reading the list took 11 to 27 ms of computing time here, which can be above the limit of the free Workers plan
- **Rollback:** `STATION_JOBS=false`; the SQL rollback is at the top of 0033
- **Evidence:** pull request checks

### AX-QA-003 — Screen-reader check by a person

- **Status:** BLOCKED
- **Needs:** a person with VoiceOver (iPhone or Mac), TalkBack (Android) or NVDA (Windows). Automated checks pass (AX-QA-002) but cannot judge what is announced.
- **Acceptance criteria:** find a station, start, stop and read the receipt in Go; read a station in Network; send a command in Control. Device, reader and problems are recorded.
- **Next action:** run `npm run dev`, or use an approved test website, and follow the list above.

### AX-OPS-004 — Live backup, monitoring, on-call, rollback rehearsal

- **Status:** BLOCKED
- **Prepared:** tested backup and restore scripts, and a [runbook](docs/operations/BACKUP_AND_RESTORE.md) with the signals to watch (AX-OPS-007).
- **Needs from the maintainer:** the person to call, a place outside Supabase to keep backups, approval to read live data for the first backup, and approval to deploy for the Worker rollback rehearsal.
- **Acceptance criteria:** one live backup restored into a new project, with the time noted; `/health` watched by an uptime service that reaches that person; one Worker rollback done on the test Worker.

### AX-DEP-007 — Connect the website to the backend

- **Status:** BLOCKED
- **Why:** reported by the maintainer on 2026-12-23 as "the site is not working". Checked the same day: the GitHub Pages site loads, but it is a
  browse-only build of 2026-12-17 without a backend address, so it says "Service: unreachable (preview mode)" and cannot charge.
  `achargex.pages.dev` has never had a production deployment. The current code is only on the Cloudflare branch preview, also without a backend address.
- **Done 2026-12-23:** preview variables set and `ac468a0` rebuilt. `https://migration-cloudflare.achargex.pages.dev` loads, a guest gets
  stations and settings from the Worker (both 200), and a wrong password is refused by Supabase. Production variables unchanged.
- **Needs from the maintainer:** a real sign-in (AX-OPS-002). In Supabase, Authentication, URL Configuration, allow
  `https://migration-cloudflare.achargex.pages.dev/**`; otherwise links in sign-up and password emails may open another address.
- **Acceptance criteria:** the preview shows an approved live station (none exists yet) and lets a test account sign in; DEMO labels stay.
- **Later:** the public address is a separate decision: GitHub Pages from `main` (AX-DEP-005) or Cloudflare production (AX-DEP-006).

### AX-OPS-002 — Create first live admin and approved owner

- **Status:** BLOCKED
- **Decision needed:** sign up the staff account, then approve the promotion SQL in [pilot acceptance](docs/deployment/PILOT_ACCEPTANCE.md).
- **Acceptance criteria:** the account checks in `pilot_preflight.sql` pass; the promotion is in the audit log.

### AX-DEP-005 — Branch migration and protection

- **Status:** BLOCKED
- **Decisions needed from the maintainer:**
  1. Merge `migration/cloudflare` into `main` through a PR. First choose which files from `main` survive: its deploy workflows target Docker hosts and conflict with ADR-005.
  2. Make `main` the default branch. Then retire `claude/nice-meitner-26a3s1` and remove it from `pages.yml`. GitHub Pages will then publish from `main`.
  3. Keep `develop` as a staging lane (ADR-004), or delete it. It is the same commit as `main`.
  4. Close PR #2 and delete `chore/controlled-deployment-architecture`. Its documents are already in this repository; its scanning files belong to AX-SEC-005.
  5. Delete the branches that are fully contained in the integration branch (this session gets HTTP 403): the 11 merged PR branches
     (#4 to #14), `feat/cloudflare-ocpp-durable-objects` and `chore/engineering-foundation-and-deployment`.
  6. Protect `main` and the integration branch: PR required, the checks listed in SDLC.md section 8 required, conversations resolved, no force-push, no deletion. With one maintainer, required approvals must stay at 0, because GitHub does not let authors approve their own PRs.
- **Acceptance criteria:** the branch table in SDLC.md matches GitHub; a direct push to `main` is refused; Pages still publishes.

### AX-OCPP-002 — Physical OCPP 1.6J charger pilot

- **Status:** BLOCKED
- **Needs:** a charger with OCPP 1.6J over WSS and Basic auth, someone on site, and approval to connect it.
- **Acceptance criteria:** all 16 items in [pilot acceptance](docs/deployment/PILOT_ACCEPTANCE.md) recorded; preflight has no FAIL.

### AX-PAY-001 — Real payment gateway

- **Status:** BLOCKED
- **Prepared:** [comparison and recommendation](docs/payments/PROVIDER_COMPARISON.md),
  [application pack](docs/payments/PROVIDER_APPLICATION_PACK.md), [draft emails](docs/payments/PROVIDER_EMAIL_DRAFTS.md) and the
  adapter (AX-PAY-004). Nothing has been sent or submitted.
- **Needs from the maintainer:** a registered business and bank account; the provider choice; the application and contract; the choice
  between exact payment and prepay-then-refund; legal answers (AX-OPS-006).
- **Next action:** fill in the brackets in the draft emails and send them.
- **Acceptance criteria:** adapter passes the [gateway contract](docs/payments/GATEWAY_ADAPTERS.md); provider sandbox run passes; **`allow_demo_on_live` is set back to `false`** before any real money; security gate S4 met.

## Legacy IDs

These IDs are closed and must not be reused. "Done" means the criteria were met under the process used before 2026-12-23.

| ID | Was | Outcome |
|---|---|---|
| AX-CF-001 | Cloudflare migration | Built. Open parts: AX-OPS-002, AX-QA-001, AX-OCPP-002, AX-OCPP-003 |
| AX-ENG-001 | Engineering controls, dual hosting | Done, merged in PR #1. The Vercel check moved to AX-DEP-002 |
| AX-DEMO-001 | Safe public demo | Done locally. The live check moved to AX-DEP-001 |
| AX-HOST-001 | Testing from GitHub | Done; GitHub Pages is live |
| AX-UI-001 | Route audit | Done |
| AX-UI-002 | Design system audit | Continues as AX-QA-002 |
| AX-RESP-001 | Tablet and desktop | Layout checked. Interaction moved to AX-QA-002 |
| AX-MAP-001 | Map and discovery | Built. Provider choice moved to AX-GO-002 |
| AX-FLOW-001 | Driver charging workflow | Done with simulators |
| AX-OPS-001 | Network and Control | Done with simulators. Physical commissioning is in AX-OCPP-002 |
| AX-OCPP-001 | Verify both OCPP versions | Split into AX-OCPP-002 (hardware) and AX-OCPP-004 (2.0.1 suite) |
| AX-REL-001 | Release readiness | Replaced by AX-DEP-006 and [release management](docs/releases/README.md) |
