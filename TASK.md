# AChargeX Tasks

**Purpose:** the only backlog. Status rules are in [SDLC.md](SDLC.md) section 5, the record format is in the
[task template](docs/requirements/TASK_TEMPLATE.md), and readiness is in [PROJECT_STATUS.md](PROJECT_STATUS.md).
Evidence before 2026-12-23 is in the [task history](docs/archive/TASK_HISTORY_2026-12-19.md).

**Next task:** the highest-priority `READY` row.

## Index

| ID | Title | Priority | Risk | Status | Depends on, or blocked by |
|---|---|---|---|---|---|
| AX-OPS-003 | SDLC and governance cleanup | P1 | DOCS | IN_REVIEW | Maintainer review of the PR |
| AX-SEC-004 | Fix high and critical dependency advisories | P0 | SECURITY | IN_REVIEW | Maintainer review of the PR |
| AX-PAY-004 | PayMongo adapter, delayed refunds and missed-webhook recovery | P0 | PAYMENT | IN_REVIEW | Maintainer review of the PR |
| AX-PAY-005 | Commission, owner ledger and manual payouts | P1 | PAYMENT | IN_REVIEW | Maintainer review of the PR |
| AX-PAY-006 | Return payments that arrive after a failure | P0 | PAYMENT | IN_REVIEW | Maintainer review of the PR |
| AX-PAY-007 | Recover payments, refunds and starts that get stuck | P0 | PAYMENT | IN_REVIEW | Maintainer review of the PR |
| AX-QA-002 | Accessibility and tablet interaction check | P1 | UI | IN_REVIEW | Maintainer review of the PR |
| AX-QA-003 | Screen-reader check by a person | P1 | UI | BLOCKED | A person with a phone or computer that has a screen reader |
| AX-DEP-004 | Decide test Worker environment and redeploy | P0 | DEPLOY | BLOCKED | Maintainer: choose `test` or `production` mode, approve deploy |
| AX-DB-001 | Apply migrations 0025–0030 to the live test project | P0 | DATA | BLOCKED | Maintainer approval |
| AX-OPS-002 | Create first live admin and approved owner | P0 | SECURITY | BLOCKED | Maintainer: sign up, approve role promotion |
| AX-SEC-003 | Turn on leaked-password protection | P1 | SECURITY | BLOCKED | Maintainer: Supabase Auth setting |
| AX-DEP-005 | Branch migration and protection | P1 | DEPLOY | BLOCKED | Maintainer decisions listed in the record |
| AX-QA-001 | Signed-in live run and real Realtime check | P0 | SECURITY | BLOCKED | AX-OPS-002, AX-DEP-004 |
| AX-SEC-002 | Role and RLS negative tests on the live project | P0 | SECURITY | BLOCKED | AX-OPS-002 |
| AX-OCPP-002 | Physical OCPP 1.6J charger pilot | P0 | OCPP | BLOCKED | Hardware, AX-OPS-002, AX-QA-001 |
| AX-PAY-001 | Real payment gateway | P0 | PAYMENT | BLOCKED | AX-PAY-004; maintainer: choose provider, merchant account, credentials |
| AX-GO-003 | DOE external station layer | P2 | DATA | BLOCKED | DOE data file and written reuse permission |
| AX-OPS-005 | Turn on email notifications | P2 | DEPLOY | BLOCKED | Sender domain, provider key, approval |
| AX-OPS-006 | Legal, tax and privacy review | P1 | DOCS | BLOCKED | Philippine lawyer and accountant |
| AX-SEC-001 | Production configuration and origin review | P0 | SECURITY | BACKLOG | AX-DEP-004 |
| AX-SEC-005 | Dependency and code scanning in CI | P1 | SECURITY | IN_REVIEW | Maintainer review of the PR |
| AX-OPS-007 | Backup and restore tools, rehearsed locally | P0 | DEPLOY | IN_REVIEW | Maintainer review of the PR |
| AX-OPS-004 | Live backup, monitoring, on-call, rollback rehearsal | P0 | DEPLOY | BLOCKED | AX-OPS-007; maintainer: person, storage place, approval |
| AX-DB-002 | Separate production database, with hardened grants | P0 | DATA | BACKLOG | Maintainer: project and cost |
| AX-DEP-006 | Production Worker and Pages release | P0 | DEPLOY | BACKLOG | AX-DB-002, AX-DEP-005, AX-SEC-001, AX-OPS-004 |
| AX-GO-001 | Compare Go screens with the visual references | P2 | UI | IN_REVIEW | Maintainer review of the PR |
| AX-GO-002 | Choose production map tile and place-search provider | P1 | UI | BACKLOG | Maintainer: provider and cost |
| AX-NET-001 | Structured opening-hours editor | P3 | UI | IN_REVIEW | Maintainer review of the PR |
| AX-CTL-001 | OCPP message log and unregistered chargers on the Worker | P2 | OCPP | IN_REVIEW | Maintainer review of the PR |
| AX-OCPP-003 | OCPP 2.0.1 on the Worker | P2 | OCPP | BACKLOG | AX-OCPP-002 |
| AX-OCPP-004 | External test-suite run for OCPP 2.0.1 on Node | P2 | OCPP | BACKLOG | AX-OCPP-003: test the 2.0.1 code that will be released. Also needs 2.0.1 test triggers, which do not exist |
| AX-QA-004 | Load and Cloudflare quota measurement | P1 | OCPP | BACKLOG | AX-DEP-004 |
| AX-PAY-002 | Stored-value wallet | P3 | PAYMENT | DEFERRED | Legal decision: [wallet scope](docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md) |
| AX-PAY-003 | Loyalty points | P3 | PAYMENT | DEFERRED | Would add a second discount path beside vouchers |
| AX-DEP-001 | Render demo service and live smoke test | P3 | DEPLOY | DEFERRED | Cloudflare is the target (ADR-005) |
| AX-DEP-002 | Vercel frontend preview | P3 | DEPLOY | DEFERRED | Cloudflare is the target (ADR-005) |
| AX-DEP-003 | Always-on Node backend | P3 | DEPLOY | DEFERRED | Fallback only (ADR-005); operations work moved to AX-OPS-004 |

## Active and ready records

### AX-OPS-003 — SDLC and governance cleanup

- **Status:** IN_REVIEW
- **Module:** All (documentation only)
- **Priority:** P1
- **Risk:** DOCS
- **Owner:** Claude Code; reviewer: maintainer
- **Business requirement:** Work must continue across sessions without guessing (requested 2026-12-23).
- **User story:** As the maintainer, I want one process, one backlog and one status, so that every session continues correctly.
- **Dependencies:** None
- **Technical design:** Consolidate documents, archive replaced ones, add a document check to CI. No application code.
- **Acceptance criteria:**
  - [x] Audit recorded before structural changes ([audit](docs/audits/2026-12-23-documentation-audit.md))
  - [x] One status, one backlog, one lifecycle; replaced documents archived
  - [x] Testing, release, security and approval gates defined
  - [x] Links, task IDs and statuses checked automatically
  - [x] No application source changed
  - [ ] CI green on the PR's final commit
  - [ ] Maintainer review
- **Test cases:** `node scripts/check-docs.mjs`; full CI
- **Security impact:** None: no access or configuration changed
- **Database migration impact:** None
- **Deployment impact:** None. Cloudflare builds its usual branch preview
- **Rollback:** Revert the PR
- **Evidence:** [final report](docs/audits/2026-12-23-sdlc-final-report.md)

### AX-SEC-004 — Fix high and critical dependency advisories

- **Status:** IN_REVIEW
- **Module:** Go, Network, Control, OCPP servers, tooling
- **Priority:** P0
- **Risk:** SECURITY
- **Owner:** Unassigned
- **Business requirement:** R-SEC-1, R-OPS-1: servers that face chargers and browsers must not run versions with known serious flaws.
- **User story:** As the maintainer, I want known vulnerabilities fixed, so that a pilot does not start with them.
- **Dependencies:** None
- **Technical design:** On 2026-12-23 `npm audit` listed 25 advisories (5 critical, 10 high). Three affect runtime dependencies,
  including high ones in `ws` (`apps/ocpp`) and `react-router` (`apps/web`). Update those first, within the major version if a fix exists.
  Then update the test tools (`vitest`, `@cloudflare/vitest-pool-workers`), which may need breaking upgrades. Do not use `--force` blindly.
- **Acceptance criteria:**
  - [x] `npm audit --omit=dev --audit-level=high` reports none
  - [x] Remaining high or critical development advisories are fixed, or listed here with the reason they are not reachable
  - [x] All existing tests pass unchanged in meaning
- **Test cases:** typecheck; `npm test`; `npm run test:worker`; build; full CI, including routing in the browser E2E
- **Security impact:** Positive; note in the PR which advisories applied to AChargeX
- **Database migration impact:** None
- **Deployment impact:** Takes effect at the next approved deployment
- **Rollback:** Revert the lockfile change
- **Evidence:** 2026-12-23, local: `npm audit --omit=dev` finds 0. `ws` 8.23.4, `react-router-dom` 7.18.8, `vite` 6.4.6,
  `vitest` 3.2.7, `esbuild` 0.28. Typecheck and build pass; 96 app tests and 71 + 121 + 10 Worker tests pass with no test edited.
- **Remaining (17, development only):** none is in the web bundle, the Worker or the Node server.
  - `tar`, `plist`, `native-run`, `rimraf`, `glob`, `minimatch` come with `@capacitor/cli` 6 and run only when a developer builds the
    phone apps from this repository's own templates. The fix is Capacitor 9, a phone-app upgrade that needs a device build.
  - `miniflare`, `wrangler`, `sharp`, `zod`, `ws` 8.18, `vitest`, `tinypool`, `@vitest/mocker` come with the Worker test runner.
    They only see this repository's own tests on localhost. The fix (`@cloudflare/vitest-pool-workers` 0.23) needs vitest 4 and
    a rewrite of the Worker test mocks. The `wrangler pages deploy` advisory needs an attacker-chosen argument; Pages builds from Git here.
  - `workbox-build` runs at build time on this repository's own files.

### AX-PAY-006 — Return payments that arrive after a failure

- **Status:** IN_REVIEW
- **Module:** Payments, database
- **Priority:** P0
- **Risk:** PAYMENT
- **Owner:** Claude Code session
- **Business requirement:** R-PAY-1
- **User story:** As a driver whose payment went through after AChargeX gave up on it, I want my money back without asking.
- **Dependencies:** AX-PAY-004
- **Technical design:** The alert said "refund it manually", but `cf_admin_refund` only accepts captured payments, so staff could not. Now the payment is reopened and settled with 0, the path already used for a payment after a cancelled session. The state rule allows `failed → authorized` only for that. No Worker code changes.
- **Acceptance criteria:**
  - [x] The full amount is returned once, nothing starts, and the driver sees why
  - [x] A second event changes nothing
  - [x] A different amount or currency still goes to a person, with a message that names a step they can do
  - [x] A failed payment cannot be reopened to keep money
- **Test cases:** `payments_test.sql`; `scripts/e2e/control-integration.sh`
- **Security impact:** Only signed gateway events reach this function, as before
- **Database migration impact:** 0028, two functions replaced, no table or data change. Not live
- **Deployment impact:** Apply 0028 after 0027. The Worker needs no deploy for it
- **Rollback:** In the header of 0028
- **Evidence:** 2026-12-23, local: SQL suites 673 checks, 0 failed; RLS 13/13; real-stack E2E 129/129, including a payment failed and then paid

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

### AX-NET-001 — Structured opening-hours editor

- **Status:** IN_REVIEW
- **Module:** Network, Go, shared
- **Priority:** P3
- **Risk:** UI
- **Owner:** Claude Code session
- **Business requirement:** R-NET-1
- **User story:** As an owner, I want to choose opening hours and change them later, so that drivers know when they can charge.
- **Dependencies:** None
- **Technical design:** Hours stay short text on both backends, now in one standard form (`packages/shared/src/opening-hours.ts`). One editor serves the new-station form and the station page. Go shows "Open now" or "Closed now" when the text can be read.
- **Acceptance criteria:**
  - [x] 24 hours, daily, or weekdays and weekends apart, with closed days
  - [x] An owner can change hours after creation (not possible before)
  - [x] Open or closed is worked out in Philippine time, past midnight too; unknown text gives no claim
- **Test cases:** `opening-hours.test.ts`, `web-cloudflare-mode.ts`
- **Security impact:** None; the existing station-update permission applies
- **Database migration impact:** None
- **Deployment impact:** Web build only
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-23, local; numbers in the PR. Holidays are not covered

### AX-GO-001 — Compare Go screens with the visual references

- **Status:** IN_REVIEW
- **Module:** Go
- **Priority:** P2
- **Risk:** UI
- **Owner:** Claude Code session
- **Business requirement:** R-GO-1
- **User story:** As the maintainer, I want the app to match the agreed look, so that its identity is kept.
- **Dependencies:** None
- **Technical design:** The seven references and the app, side by side at 390 px.
- **Acceptance criteria:**
  - [x] All seven screens compared; layout, colours, type and navigation match
  - [x] Differences fixed or explained here
- **Test cases:** `visual-audit.sh`
- **Security impact:** None
- **Database migration impact:** None
- **Deployment impact:** Web build only
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-23. Fixed: the distance was cut off in the station list. Kept on purpose: no GCash, Maya or card choices until a gateway exists; a fourth, custom limit; DEMO labels; compatibility shown as a result, not as buttons. Not built: saving a favourite station (bookmark in reference 04)

### AX-CTL-001 — OCPP message log and unregistered chargers on the Worker

- **Status:** IN_REVIEW
- **Module:** Control, Worker, database
- **Priority:** P2
- **Risk:** OCPP
- **Owner:** Claude Code session
- **Business requirement:** R-CTL-1
- **User story:** As an operator, I want to see what a charger said and which unknown chargers tried to connect, so that I can solve installation problems without the Cloudflare dashboard.
- **Dependencies:** None
- **Technical design:** The charger's Durable Object keeps its last 100 messages under one key, masked before storing (`frame-log.ts`); heartbeats are left out. A refused unknown identity is reported to `ocpp_worker_unregistered` (migration 0029); the overview lists the last 7 days. The pages already existed for the Node service.
- **Acceptance criteria:**
  - [x] Both directions are shown in order; card numbers, passwords, keys and unreadable text are never stored
  - [x] A failed log write or report never changes what the charger receives
  - [x] An unknown charger is still refused with 404, before and after migration 0029
  - [x] Strangers cannot fill the table: 50 identities at most, checked characters only
  - [x] The page does not call this log live
- **Test cases:** `frame-log.test.ts`, `ocpp16.test.ts`, `auth.test.ts`, `control_test.sql`, `control-integration.mjs`, `web-cloudflare-mode.ts`
- **Security impact:** Operators see masked messages. A stranger can put up to 50 false names on the overview
- **Database migration impact:** 0029: one private table, one Worker-only function, `cf_control_overview` gains a field
- **Deployment impact:** Works without 0029 (the list is then absent). One more storage write per message, except heartbeats
- **Rollback:** Revert the PR; the header of 0029 has the database steps
- **Evidence:** 2026-12-23, local; numbers in the PR

### AX-OPS-007 — Backup and restore tools, rehearsed locally

- **Status:** IN_REVIEW
- **Module:** Operations, database
- **Priority:** P0
- **Risk:** DEPLOY
- **Owner:** Claude Code session
- **Business requirement:** R-OPS-1
- **User story:** As the maintainer, I want to know that a backup can be restored, so that a mistake or outage does not lose accounts and payment records.
- **Dependencies:** None
- **Technical design:** `scripts/ops/db-backup.sh` and `db-restore.sh` use `pg_dump`, `psql` and `gpg`. Tables come from the migrations, rows from the backup. The rehearsal calls the same scripts, so the runbook's commands are the tested ones.
- **Acceptance criteria:**
  - [x] After a restore, every row and the schema equal the source
  - [x] The file is encrypted; a wrong passphrase restores nothing
  - [x] A database with users or payments is refused
  - [x] The rehearsal runs in CI; the runbook says what a backup does not cover
- **Test cases:** `supabase/tests/restore_rehearsal.sh`
- **Security impact:** Backups hold personal data: encrypted, readable only by their owner, never in Git
- **Database migration impact:** None
- **Deployment impact:** None
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-23, local: 13 checks, 0 failed; 38 tables and 144 rows equal

### AX-SEC-005 — Dependency and code scanning in CI

- **Status:** IN_REVIEW
- **Module:** Tooling
- **Priority:** P1
- **Risk:** SECURITY
- **Owner:** Claude Code session
- **Business requirement:** R-SEC-1
- **User story:** As the maintainer, I want new vulnerabilities reported on every pull request, so that they are fixed before release.
- **Dependencies:** AX-SEC-004
- **Technical design:** `.github/workflows/security.yml` and `.github/dependabot.yml`, adapted from PR #2. Runtime advisories block; development-tool advisories are listed only, because the 17 known ones cannot be fixed yet (AX-SEC-004). `CODEOWNERS` from PR #2 is left out: it has no effect before branch protection (AX-DEP-005).
- **Acceptance criteria:**
  - [x] A high or critical runtime advisory fails the check
  - [x] CodeQL runs on the pull request, and its findings are fixed or explained here
  - [x] Secret scanning state is recorded
- **Test cases:** the two jobs on the pull request
- **Security impact:** Positive
- **Database migration impact:** None
- **Deployment impact:** None. The weekly run and Dependabot start only when these files are on the default branch
- **Rollback:** Delete the two files
- **Evidence:** 2026-12-23: `npm audit --omit=dev --audit-level=high` finds 0. GitHub secret scanning and push protection are on; Dependabot security updates are off (maintainer setting).
  The first CodeQL run had 8 findings, all fixed: 7 workflow jobs without a permission limit (now `contents: read`), and a map-tile host check in the service worker that matched by ending (now exact).

### AX-QA-002 — Accessibility and tablet interaction check

- **Status:** IN_REVIEW
- **Module:** Go, Network, Control
- **Priority:** P1
- **Risk:** UI
- **Owner:** Claude Code session
- **Business requirement:** R-UX-1
- **User story:** As a driver or operator using a keyboard, screen reader or tablet, I want every action to work, so that I can charge or operate without help.
- **Dependencies:** None. The real screen-reader check is AX-QA-003.
- **Technical design:** Continue the [design system audit](docs/design/DESIGN_SYSTEM_AUDIT.md). Reuse `apps/web/src/ui/index.tsx`; fix shared components before pages.
- **Acceptance criteria:**
  - [x] Every main flow in the three products can be completed by keyboard, with visible focus
  - [x] Dialogs: background is inert; nested dialogs return focus correctly
  - [x] Text and status contrast measured; failures fixed
  - [x] Icon-only controls and page-local forms have names, errors and required states
  - [x] Main actions work at 768 and 1024 px, portrait and landscape
  - [x] Focus and keyboard tests exist for `Sheet` and `Segmented`
  - [x] A failed request is shown as a failure, never as an empty list or ₱0.00 (added: found during this task)
- **Test cases:** `scripts/a11y.mjs` (runs in CI through `scripts/visual-audit.sh`); axe scan at every screenshot in `scripts/e2e/web-cloudflare-mode.ts`; `scripts/visual-audit.sh`; existing E2E
- **Security impact:** None
- **Database migration impact:** None
- **Deployment impact:** Web build only
- **Rollback:** Revert the PR
- **Evidence:** 2026-12-23, local: `a11y.mjs` 174 checks, 0 problems (first run: 90 problems in 143 checks); browser E2E 208/208; 119 screenshots without overflow; `npm test` 96/96. Driver flow done by keyboard only (connector, limit, start, stop, receipt) at 390, 768 and 1024 px. Owner and operator pages: every control was reached by Tab with visible focus, but no complete owner or operator job was scripted by keyboard. No screen opens one dialog from another today, so the nested case is handled in `Sheet` but not tested.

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
- **Decision needed:** approval, after the PRs that contain them are merged. In order, and before the new Worker is deployed:
  0025 reporting function; 0026 delayed refunds; 0027 commission, ledger, payouts; 0028 late payments; 0029 unregistered chargers; 0030 payment recovery. Each header has its rollback. Take a backup first (AX-OPS-007).
- **Acceptance criteria:** applied; schema fingerprint equals the repository on all kinds; the project answers (two connection timeouts on 2026-12-23 need checking first).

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
  5. Delete two unused branches on GitHub (the 2026-12-23 session was refused with HTTP 403): `chore/engineering-foundation-and-deployment` now, and `feat/cloudflare-ocpp-durable-objects` after PR #4 merges, because that PR carries its commit.
  6. Protect `main` and the integration branch: PR required, all CI jobs required, conversations resolved, no force-push, no deletion. With one maintainer, required approvals must stay at 0, because GitHub does not let authors approve their own PRs.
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

### AX-PAY-004 — PayMongo adapter, delayed refunds and missed-webhook recovery

- **Status:** IN_REVIEW
- **Module:** Worker payments, Go (Wallet, receipt), Control (payments)
- **Priority:** P0
- **Risk:** PAYMENT, DATA, SECURITY
- **Owner:** Claude Code
- **Business requirement:** customers pay by QR Ph, GCash, Maya or card, and get unused money back.
- **User story:** As a driver, I want to pay by QR Ph and get back what I did not use, so that I pay only for my charge.
- **Dependencies:** none to merge; AX-PAY-001 to run it.
- **Technical design:** one adapter behind the existing gateway interface, using hosted Checkout. The existing payment job and
  database functions are extended, not duplicated. See [PAYMONGO_ADAPTER.md](docs/payments/PAYMONGO_ADAPTER.md).
- **Acceptance criteria:**
  - [x] The adapter passes the gateway contract, with test and live keys kept apart.
  - [x] A paid checkout whose webhook was lost still starts charging.
  - [x] An accepted refund is never sent twice; only the paying customer can see its claim link.
  - [x] An admin can send a failed refund again, safely.
  - [ ] A PayMongo test-mode run confirms the listed assumptions (needs an account: AX-PAY-001).
- **Test cases:** `test/payments/paymongo.test.ts` (contract, signature, refunds, configuration), `test/registry/payments.test.ts`
  (jobs through the Worker), `supabase/tests/gateway_async_test.sql` (states, gates, claim privacy).
- **Security impact:** secrets are Worker-only; a live key is refused outside production; claim links are never logged, emailed or
  shown to staff.
- **Database migration impact:** 0026, additive; no gateway is enabled. Apply it before deploying this Worker.
- **Deployment impact:** none until approved. Two new optional Worker secrets.
- **Rollback:** disable the gateway; redeploy the previous Worker. Details are in the migration header.
- **Evidence:** local, 2026-12-23: typecheck and build OK; `npm test` 96/96; Worker 91 + 126 + 10; SQL 607 checks, 0 failed;
  RLS 13/13; real-stack E2E 122/122 (sandbox gateway); browser E2E with a mocked Worker 131/131.
  All PayMongo answers were mocked.

### AX-PAY-005 — Commission, owner ledger and manual payouts

- **Status:** IN_REVIEW
- **Module:** Control (Settlements), Network (Earnings), Worker payment job, database
- **Priority:** P1
- **Risk:** PAYMENT, DATA, SECURITY, UI
- **Owner:** Claude Code
- **Business requirement:** AChargeX collects first, keeps a commission and pays station owners in batches.
- **User story:** As a station owner, I want to see what I earned and when I am paid, so that I can trust AChargeX with my sales.
- **Dependencies:** AX-PAY-004. Real payouts also need AX-PAY-001 and AX-OPS-006.
- **Technical design:** an append-only ledger in the private schema, written by the existing payment job. Transfers are made by
  hand and recorded. See [OWNER_SETTLEMENTS.md](docs/payments/OWNER_SETTLEMENTS.md).
- **Acceptance criteria:**
  - [x] Sale, commission, provider fee, voucher and refund are posted once, and add up.
  - [x] No commission is assumed; DEMO money can never be paid out.
  - [x] A second admin must approve; a payout needs a bank reference; a returned transfer is owed again.
  - [x] Owners see only their own money; operators cannot see or change settlements.
- **Test cases:** `supabase/tests/owner_ledger_test.sql`; `test/registry/payments.test.ts`; `scripts/e2e/control-integration.mjs`;
  `scripts/e2e/web-cloudflare-mode.ts`.
- **Security impact:** admin-only functions with audit entries; no account numbers stored; payouts off by default.
- **Database migration impact:** 0027, additive, after 0026.
- **Deployment impact:** apply 0026 and 0027 before deploying this Worker.
- **Rollback:** switch payouts off and redeploy the previous Worker. Keep the tables; they are financial records.
- **Evidence:** local, 2026-12-23: typecheck and build OK; `npm test` 96/96; Worker 91 + 127 + 10; SQL 670 checks, 0 failed;
  RLS 13/13; real-stack E2E 127/127; browser E2E with a mocked Worker 143/143.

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
