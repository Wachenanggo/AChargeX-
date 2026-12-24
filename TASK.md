# AChargeX Tasks

**Purpose:** the only backlog. Status rules are in [SDLC.md](SDLC.md) section 5, the record format is in the
[task template](docs/requirements/TASK_TEMPLATE.md), and readiness is in [PROJECT_STATUS.md](PROJECT_STATUS.md).
Records of finished tasks are in the archive: [2026-12-23](docs/archive/TASK_HISTORY_2026-12-23.md) and [before](docs/archive/TASK_HISTORY_2026-12-19.md).
A task without a named owner belongs to the next session, or to the maintainer when it is `BLOCKED` on them.

**Next task:** the highest-priority `READY` row. On 2026-12-23 there is none: every open task waits for the maintainer, hardware or a decision.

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
| AX-OCPP-005 | Prepare for Gold Cable chargers | P2 | OCPP | IN_REVIEW | Maintainer: approve the merge and the Worker deploy |
| AX-GO-005 | Open-data stations on the Find map and list | P2 | UI | DONE | Merged in PR #20, `84352be`; on the test site since 2026-12-24 |
| AX-GO-003 | DOE external station layer | P2 | DATA | BLOCKED | DOE data file and written reuse permission |
| AX-OPS-005 | Turn on email notifications | P2 | DEPLOY | BLOCKED | Sender domain, provider key, approval |
| AX-GO-006 | New AChargeX logo and app icon | P2 | UI | IN_REVIEW | Maintainer: approve the merge |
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

### AX-OCPP-005 — Prepare for Gold Cable chargers

- **Status:** IN_REVIEW
- **Module:** Worker and Node charger login; Network, charger setup
- **Priority:** P2
- **Risk:** OCPP, SECURITY, UI
- **Owner:** Claude Code session
- **Business requirement:** Maintainer request, 2026-12-24, with the manufacturer's guide (11 pages)
- **User story:** As a station owner, I want to know what to enter on my Gold Cable charger, so that it connects the first time.
- **Dependencies:** The real test is AX-OCPP-002
- **Technical design:** `/ocpp/<ID>/<ID>` is read as `/ocpp/<ID>`, because some chargers add their ID to the URL. The setup screens show the charger's own field names. Settings: [Gold Cable charger](docs/deployment/GOLD_CABLE_CHARGER.md)
- **Acceptance criteria:**
  - [x] Both forms of the address connect with the right password; a wrong password gets 401 and two different IDs get 404
  - [x] Identity, URL and password fit the limits in the guide
  - [x] The setup screens name the fields and say that no such charger has been tested
- **Test cases:** `auth.test.ts` (Worker), `csms.test.ts` (Node), Network checks in `web-cloudflare-mode.ts`
- **Security impact:** Reviewed by the same session. The password check, lockout and TLS rule are unchanged; the repeated ID must be identical
- **Database migration impact:** None
- **Deployment impact:** Worker deploy, with approval. The web part goes live with the merge
- **Rollback:** Revert the PR; Worker rollback to version `f1791cdc`
- **Evidence:** 2026-12-24, local tests. No Gold Cable charger has connected

### AX-GO-005 — Open-data stations on the Find map and list

- **Status:** DONE
- **Merged:** 2026-12-24, PR #20, `84352be`. On the test site
- **Module:** Go, Find
- **Priority:** P2
- **Risk:** UI
- **Owner:** Claude Code session
- **Business requirement:** Maintainer request, 2026-12-24
- **User story:** As a driver, I want to see other charging stations on the same map, so that I can plan a trip where AChargeX has none.
- **Dependencies:** None. The official DOE list stays in AX-GO-003
- **Technical design:** A generated data file in the web app, 33 stations. Rules and licences: [external stations](docs/research/EXTERNAL_STATIONS.md)
- **Acceptance criteria:**
  - [x] Same map and same list as our stations, sorted by distance
  - [x] White pin, "Not on AChargeX", source and year; no price, status or start
  - [x] Filters on facts the source does not give hide them
- **Test cases:** `external-stations.test.ts`; Find checks in `web-cloudflare-mode.ts`
- **Security impact:** None: public data, read only
- **Database migration impact:** None
- **Deployment impact:** Web app only
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-24, local: typecheck, unit tests and browser E2E with accessibility scans. No station was visited

### AX-GO-004 — Change the car and its plate number; set a new password

- **Status:** DONE
- **Merged:** 2026-12-23, PR #19, `97908cf`. Migration 0031 is on the live test project; the live function equals the file
- **Module:** Go, account; vehicle SQL function; Node vehicle route
- **Priority:** P1
- **Risk:** UI, DATA, SECURITY
- **Owner:** Claude Code session
- **Business requirement:** R-GO-4
- **User story:** As a driver, I want to change my car, its plate number and my password in Account, so that I need no help from staff.
- **Dependencies:** None
- **Technical design:** The Garage form is reused in Account. `PATCH /api/vehicles/:id` ignored make and model; migration 0031 and the Node route
  now accept them. The Worker passes the body through and does not change. `/new-password` is a new page; before, a reset link signed the user in but nothing could set a password.
- **Acceptance criteria:**
  - [x] Account shows the selected car and plate number, and opens the form to change them
  - [x] Make, model, body type, plate, battery and connectors can be changed; a car outside the list can be typed in
  - [x] A driver cannot change another driver's car
  - [x] A reset link leads to the new-password page, also when Supabase opens the site's front page instead
  - [x] From Account, the current password is needed; other devices are signed out after a change
  - [x] The sign-up page says that a known address gets no email, without saying whether this one is known; the email can be requested again
- **Test cases:** `vehicles_test.sql`; vehicle checks in `control-integration.mjs`; garage, account and sign-in phases of `web-cloudflare-mode.ts`; `demo-lock.test.ts`
- **Security impact:** Reviewed by the same session, not independently. The browser asks for the current password before a change; Supabase itself does
  not enforce that for a signed-in session unless its "Secure password change" setting is on. The plate number is personal data: only its driver can read it, and the draft privacy notice now lists it
- **Database migration impact:** 0031, one function replaced, no table or data change
- **Deployment impact:** Apply 0031 before merging, because the merge rebuilds the test site. Allow the site's address in Supabase Auth (AX-DEP-007)
- **Rollback:** Revert the PR; re-run `cf_vehicle_update` from 0011
- **Evidence:** 2026-12-23, local: typecheck; unit 102/102; Worker 97 + 127 + 10; SQL, RLS and restore suites pass; real-stack E2E 132/132; browser E2E 237/237 with
  accessibility scans; screens looked at. No real reset email was sent: Supabase Auth is faked in the browser tests

## Blocked records: what unblocks each one

These get the full template record when the blocker is removed.

### AX-GO-006 — New AChargeX logo and app icon

- **Status:** IN_REVIEW
- **Module:** Go, Network and Control headers; app icons
- **Priority:** P2
- **Risk:** UI
- **Owner:** Claude Code session
- **Business requirement:** Maintainer request with three pictures, 2026-12-24
- **User story:** As a driver, I want to see the same AChargeX logo in the app and on my home screen, so that I recognize it.
- **Dependencies:** None
- **Technical design:** The pictures are traced to vector shapes: the wordmark in `apps/web/src/ui/logo-paths.ts`, used by `Logo`; the icon in `apps/web/public/images/app-icon.svg`, from which `scripts/make-icons.mjs` makes the PNG files
- **Acceptance criteria:**
  - [x] Every header shows the wordmark, with white letters on dark screens
  - [x] Browser tab, home-screen and Android icons show the new mark without cutting it off
  - [x] No sideways scroll from 320 to 1440 px
- **Test cases:** Browser E2E with accessibility scans; screenshots looked at
- **Security impact:** None
- **Database migration impact:** None
- **Deployment impact:** Web only; goes live with the merge
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-24, local checks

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
