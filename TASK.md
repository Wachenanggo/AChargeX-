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
| AX-SEC-004 | Fix high and critical dependency advisories | P0 | SECURITY | DONE | Merged in PR #5, `096d845`; not deployed |
| AX-PAY-004 | PayMongo adapter, delayed refunds and missed-webhook recovery | P0 | PAYMENT | DONE | Merged in PR #6, `c0ae68d`; not deployed |
| AX-PAY-005 | Commission, owner ledger and manual payouts | P1 | PAYMENT | DONE | Merged in PR #7, `434a310`; not deployed |
| AX-PAY-006 | Return payments that arrive after a failure | P0 | PAYMENT | DONE | Merged in PR #11, `3a4d7bb`; not deployed |
| AX-OPS-008 | Repository and SDLC reconciliation | P1 | DOCS | IN_REVIEW | AX-PAY-007 (stacked PR); maintainer review |
| AX-PAY-007 | Recover payments, refunds and starts that get stuck | P0 | PAYMENT | IN_REVIEW | Maintainer review of the PR |
| AX-QA-002 | Accessibility and tablet interaction check | P1 | UI | DONE | Merged in PR #9, `0b411b0`; not deployed |
| AX-QA-003 | Screen-reader check by a person | P1 | UI | BLOCKED | A person with a phone or computer that has a screen reader |
| AX-DEP-004 | Decide test Worker environment and redeploy | P0 | DEPLOY | BLOCKED | Maintainer: choose `test` or `production` mode, approve deploy |
| AX-DB-001 | Apply migrations 0025–0030 to the live test project | P0 | DATA | BLOCKED | Maintainer approval |
| AX-DEP-007 | Connect the website to the backend | P0 | DEPLOY | BLOCKED | AX-DB-001, AX-DEP-004; maintainer approval |
| AX-OPS-002 | Create first live admin and approved owner | P0 | SECURITY | BLOCKED | Maintainer: sign up, approve role promotion |
| AX-SEC-003 | Turn on leaked-password protection | P1 | SECURITY | BLOCKED | Maintainer: Supabase Auth setting |
| AX-DEP-005 | Branch migration and protection | P1 | DEPLOY | BLOCKED | Maintainer decisions listed in the record |
| AX-QA-001 | Signed-in live run and real Realtime check | P0 | SECURITY | BLOCKED | AX-OPS-002, AX-DEP-004 |
| AX-SEC-002 | Role and RLS negative tests on the live project | P0 | SECURITY | BLOCKED | AX-OPS-002 |
| AX-OCPP-002 | Physical OCPP 1.6J charger pilot | P0 | OCPP | BLOCKED | Hardware, AX-OPS-002, AX-QA-001 |
| AX-PAY-001 | Real payment gateway | P0 | PAYMENT | BLOCKED | Maintainer: choose provider, merchant account, credentials |
| AX-GO-003 | DOE external station layer | P2 | DATA | BLOCKED | DOE data file and written reuse permission |
| AX-OPS-005 | Turn on email notifications | P2 | DEPLOY | BLOCKED | Sender domain, provider key, approval |
| AX-OPS-006 | Legal, tax and privacy review | P1 | DOCS | BLOCKED | Philippine lawyer and accountant |
| AX-SEC-001 | Production configuration and origin review | P0 | SECURITY | BACKLOG | AX-DEP-004 |
| AX-SEC-005 | Dependency and code scanning in CI | P1 | SECURITY | DONE | Merged in PR #10, `71db052` |
| AX-OPS-007 | Backup and restore tools, rehearsed locally | P0 | DEPLOY | DONE | Merged in PR #12, `813dd8f` |
| AX-OPS-004 | Live backup, monitoring, on-call, rollback rehearsal | P0 | DEPLOY | BLOCKED | Maintainer: person, storage place, approval |
| AX-DB-002 | Separate production database, with hardened grants | P0 | DATA | BACKLOG | Maintainer: project and cost |
| AX-DEP-006 | Production Worker and Pages release | P0 | DEPLOY | BACKLOG | AX-DB-002, AX-DEP-005, AX-SEC-001, AX-OPS-004 |
| AX-GO-001 | Compare Go screens with the visual references | P2 | UI | DONE | Merged in PR #14, `1a6c3df`; not deployed |
| AX-GO-002 | Choose production map tile and place-search provider | P1 | UI | BACKLOG | Maintainer: provider and cost |
| AX-NET-001 | Structured opening-hours editor | P3 | UI | DONE | Merged in PR #14, `1a6c3df`; not deployed |
| AX-CTL-001 | OCPP message log and unregistered chargers on the Worker | P2 | OCPP | DONE | Merged in PR #13, `4d1f4b7`; not deployed |
| AX-OCPP-003 | OCPP 2.0.1 on the Worker | P2 | OCPP | BACKLOG | AX-OCPP-002 |
| AX-OCPP-004 | External test-suite run for OCPP 2.0.1 on Node | P2 | OCPP | BACKLOG | AX-OCPP-003: test the 2.0.1 code that will be released. Also needs 2.0.1 test triggers, which do not exist |
| AX-QA-004 | Load and Cloudflare quota measurement | P1 | OCPP | BACKLOG | AX-DEP-004 |
| AX-PAY-002 | Stored-value wallet | P3 | PAYMENT | DEFERRED | Legal decision: [wallet scope](docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md) |
| AX-PAY-003 | Loyalty points | P3 | PAYMENT | DEFERRED | Would add a second discount path beside vouchers |
| AX-DEP-001 | Render demo service and live smoke test | P3 | DEPLOY | DEFERRED | Cloudflare is the target (ADR-005) |
| AX-DEP-002 | Vercel frontend preview | P3 | DEPLOY | DEFERRED | Cloudflare is the target (ADR-005) |
| AX-DEP-003 | Always-on Node backend | P3 | DEPLOY | DEFERRED | Fallback only (ADR-005); operations work moved to AX-OPS-004 |

## Active and ready records

### AX-OPS-008 — Repository and SDLC reconciliation

- **Status:** IN_REVIEW
- **Module:** All (documentation only)
- **Priority:** P1
- **Risk:** DOCS
- **Owner:** Claude Code session; reviewer: maintainer
- **Business requirement:** One verified view of branches, pull requests, tasks and readiness (requested 2026-12-23).
- **User story:** As the maintainer, I want the documents to match GitHub, so that the next session does not repeat or lose work.
- **Dependencies:** AX-PAY-007 (its PR is the base of this one)
- **Technical design:** Update the existing documents; archive finished records; no second status file.
- **Acceptance criteria:**
  - [x] Every branch, open PR and issue is listed with its state
  - [x] Merged tasks are `DONE` with PR and merge commit
  - [x] Merged and deployed are recorded apart from the evidence levels
  - [x] Required checks are named exactly
  - [x] The merged payment, ledger, security, accessibility, deployment and restore work was run again; payment findings are in AX-PAY-007
  - [ ] CI green on the PR's final commit; maintainer review
- **Test cases:** `node scripts/check-docs.mjs`; full CI
- **Security impact:** None
- **Database migration impact:** None
- **Deployment impact:** None
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-23: branch inventory below; results in PROJECT_STATUS.md

**Branch inventory** (GitHub, 2026-12-23). "Contained" means it has no commit that the integration branch lacks.

| Branch | State | Action |
|---|---|---|
| `migration/cloudflare` | Integration branch, `1a6c3df` | Keep |
| 11 branches of PRs #4 to #14 | Merged, contained | Delete |
| `feat/cloudflare-ocpp-durable-objects` | Contained | Delete |
| `chore/engineering-foundation-and-deployment` | One commit whose change is already in the integration branch | Delete |
| `claude/nice-meitner-26a3s1` | Default branch and GitHub Pages source, `a085685`, contained | Keep until AX-DEP-005 |
| `main`, `develop` | The same commit, `e476f83`. Two commits that are not in the integration branch: Docker deploy workflows and related documents, in conflict with ADR-005 | Decide in AX-DEP-005 |
| `chore/controlled-deployment-architecture` | Draft PR #2, one more commit of the same kind | Close PR #2 (recommended), then delete |
| `fix/payment-recovery` | PR #15 | Review |

**Issue #3** (owner and operator API on Cloudflare): built and tested, merged. Its live and physical checks are AX-QA-001, AX-SEC-002 and AX-OCPP-002. The maintainer can close it or keep it open until those pass.

### AX-PAY-007 — Recover payments, refunds and starts that get stuck

- **Status:** IN_REVIEW
- **Module:** Payments, database, SQL tests
- **Priority:** P0
- **Risk:** PAYMENT, DATA
- **Owner:** Claude Code session
- **Business requirement:** R-PAY-1
- **User story:** As a driver, I want my money back when something stops halfway, so that I never have to notice it and ask.
- **Dependencies:** AX-PAY-004, AX-PAY-005, AX-PAY-006
- **Technical design:** Found by reading the merged payment code again on 2026-12-23. Four existing functions are redefined in 0030; the Worker code does not change.
- **Acceptance criteria:**
  - [x] A payment that AChargeX marked failed is still asked about at the gateway until it is known to be closed or paid
  - [x] A refund whose last attempt never got an answer fails with an alert, and an admin can send it again
  - [x] A paid session whose start was never confirmed fails after 5 minutes, frees the connector and returns the money
  - [x] A payout draft above the owner's balance cannot be approved; a transfer already made can still be recorded
  - [x] An SQL check with an empty answer counts as a failure
- **Test cases:** the "0030" checks in `gateway_async_test.sql`, `payments_test.sql` and `owner_ledger_test.sql`. Each failed before the migration
- **Security impact:** None: same callers and grants
- **Database migration impact:** 0030, four functions replaced, no table or data change. Not live
- **Deployment impact:** Apply 0030 after 0029. The recovery runs only while `PAYMENT_JOBS` is on, which gateways need anyway
- **Rollback:** In the header of 0030
- **Evidence:** 2026-12-23, local: SQL 699 checks, 0 failed; RLS 13/13; restore 13/13; Worker 97 + 127 + 10; real-stack E2E 130/130.
  Four older SQL checks had never tested anything, because an empty answer was counted as neither pass nor fail. They were test mistakes, not product faults, and now test what they say.
  The gateway answers are mocked; PayMongo has not been called

## Blocked records: what unblocks each one

These get the full template record when the blocker is removed.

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

### AX-DEP-004 — Decide test Worker environment and redeploy

- **Status:** BLOCKED
- **Decision needed:** the repository sets `ENVIRONMENT=test`, which turns the `/test` and `/sim` consoles on for `CF-TEST-*` chargers. The live v12 runs as `production`, console off. Say which one is wanted, then approve the deploy.
- **Acceptance criteria:** live variables equal the repository; `scripts/verify-worker-routes.mts` all PASS; rollback version noted.
- **Details:** [live state](docs/deployment/LIVE_STATE_VERIFICATION.md) sections 2 and 3.

### AX-DB-001 — Apply migrations 0025–0030 to the live test project

- **Status:** BLOCKED
- **Decision needed:** approval. 0025–0029 are merged; 0030 is in PR #15. In order, and before the new Worker is deployed:
  0025 reporting function; 0026 delayed refunds; 0027 commission, ledger, payouts; 0028 late payments; 0029 unregistered chargers; 0030 payment recovery. Each header has its rollback. Take a backup first (AX-OPS-007).
- **Acceptance criteria:** applied; schema fingerprint equals the repository on all kinds; the project answers (on 2026-12-23 Supabase reported it healthy and Auth answered, but all three database requests from this session timed out; check in the Supabase dashboard first).

### AX-DEP-007 — Connect the website to the backend

- **Status:** BLOCKED
- **Why:** reported by the maintainer on 2026-12-23 as "the site is not working". Checked the same day: the GitHub Pages site loads, but it is a
  browse-only build of 2026-12-17 without a backend address, so it says "Service: unreachable (preview mode)" and cannot charge.
  `achargex.pages.dev` has never had a production deployment. The current code is only on the Cloudflare branch preview, also without a backend address.
- **Needs from the maintainer:** AX-DB-001 and AX-DEP-004 first, because the new Worker needs the migrations. Then approval to set these *preview*
  variables on the Cloudflare Pages project and rebuild: `VITE_CHARGING_API_URL` (test Worker), `VITE_OWNER_API_ON_WORKER`,
  `VITE_CONTROL_API_ON_WORKER`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. All are public values.
- **Acceptance criteria:** the integration-branch preview shows live stations and lets a test account sign in; its address is in the Worker's allowed origins; DEMO labels stay.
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
| AX-CF-001 | Cloudflare migration | Built. Open parts: AX-DEP-004, AX-DB-001, AX-OPS-002, AX-QA-001, AX-OCPP-002, AX-OCPP-003 |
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
