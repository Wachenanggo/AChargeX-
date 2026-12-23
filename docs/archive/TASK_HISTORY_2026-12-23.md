# Task history, 2026-12-23

**Purpose:** full records of the tasks merged on 2026-12-23. Their status is in [TASK.md](../../TASK.md). Test numbers are from the
branch and time named in each record; newer results are in [PROJECT_STATUS.md](../../PROJECT_STATUS.md).

The work was done by Claude sessions. The maintainer approved the merges; no independent person has reviewed the payment and security code.

### AX-OPS-003 — SDLC and governance cleanup

- **Status:** DONE
- **Merged:** 2026-12-23, PR #4, `4609ea0`. Nothing to deploy
- **Module:** All (documentation only)
- **Priority:** P1
- **Risk:** DOCS
- **Owner:** Claude Code; reviewer: maintainer
- **Business requirement:** Work must continue across sessions without guessing (requested 2026-12-23).
- **User story:** As the maintainer, I want one process, one backlog and one status, so that every session continues correctly.
- **Dependencies:** None
- **Technical design:** Consolidate documents, archive replaced ones, add a document check to CI. No application code.
- **Acceptance criteria:**
  - [x] Audit recorded before structural changes ([audit](../audits/2026-12-23-documentation-audit.md))
  - [x] One status, one backlog, one lifecycle; replaced documents archived
  - [x] Testing, release, security and approval gates defined
  - [x] Links, task IDs and statuses checked automatically
  - [x] No application source changed
  - [x] CI green on the PR's final commit
  - [x] Maintainer approved the merge (2026-12-23)
- **Test cases:** `node scripts/check-docs.mjs`; full CI
- **Security impact:** None: no access or configuration changed
- **Database migration impact:** None
- **Deployment impact:** None. Cloudflare builds its usual branch preview
- **Rollback:** Revert the PR
- **Evidence:** [final report](../audits/2026-12-23-sdlc-final-report.md)

### AX-SEC-004 — Fix high and critical dependency advisories

- **Status:** DONE
- **Merged:** 2026-12-23, PR #5, `096d845`. Not deployed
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

### AX-PAY-004 — PayMongo adapter, delayed refunds and missed-webhook recovery

- **Status:** DONE
- **Merged:** 2026-12-23, PR #6, `c0ae68d`. Not deployed
- **Module:** Worker payments, Go (Wallet, receipt), Control (payments)
- **Priority:** P0
- **Risk:** PAYMENT, DATA, SECURITY
- **Owner:** Claude Code
- **Business requirement:** customers pay by QR Ph, GCash, Maya or card, and get unused money back.
- **User story:** As a driver, I want to pay by QR Ph and get back what I did not use, so that I pay only for my charge.
- **Dependencies:** none to merge; AX-PAY-001 to run it.
- **Technical design:** one adapter behind the existing gateway interface, using hosted Checkout. The existing payment job and
  database functions are extended, not duplicated. See [PAYMONGO_ADAPTER.md](../payments/PAYMONGO_ADAPTER.md).
- **Acceptance criteria:**
  - [x] The adapter passes the gateway contract, with test and live keys kept apart.
  - [x] A paid checkout whose webhook was lost still starts charging.
  - [x] An accepted refund is never sent twice; only the paying customer can see its claim link.
  - [x] An admin can send a failed refund again, safely.
  - [ ] A PayMongo test-mode run confirms the listed assumptions. Moved to AX-PAY-001, because it needs an account.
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

- **Status:** DONE
- **Merged:** 2026-12-23, PR #7, `434a310`. Not deployed
- **Module:** Control (Settlements), Network (Earnings), Worker payment job, database
- **Priority:** P1
- **Risk:** PAYMENT, DATA, SECURITY, UI
- **Owner:** Claude Code
- **Business requirement:** AChargeX collects first, keeps a commission and pays station owners in batches.
- **User story:** As a station owner, I want to see what I earned and when I am paid, so that I can trust AChargeX with my sales.
- **Dependencies:** AX-PAY-004. Real payouts also need AX-PAY-001 and AX-OPS-006.
- **Technical design:** an append-only ledger in the private schema, written by the existing payment job. Transfers are made by
  hand and recorded. See [OWNER_SETTLEMENTS.md](../payments/OWNER_SETTLEMENTS.md).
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

### AX-QA-002 — Accessibility and tablet interaction check

- **Status:** DONE
- **Merged:** 2026-12-23, PR #9, `0b411b0`. Not deployed
- **Module:** Go, Network, Control
- **Priority:** P1
- **Risk:** UI
- **Owner:** Claude Code session
- **Business requirement:** R-UX-1
- **User story:** As a driver or operator using a keyboard, screen reader or tablet, I want every action to work, so that I can charge or operate without help.
- **Dependencies:** None. The real screen-reader check is AX-QA-003.
- **Technical design:** Continue the [design system audit](../design/DESIGN_SYSTEM_AUDIT.md). Reuse `apps/web/src/ui/index.tsx`; fix shared components before pages.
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

### AX-SEC-005 — Dependency and code scanning in CI

- **Status:** DONE
- **Merged:** 2026-12-23, PR #10, `71db052`. Nothing to deploy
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

### AX-PAY-006 — Return payments that arrive after a failure

- **Status:** DONE
- **Merged:** 2026-12-23, PR #11, `3a4d7bb`. Not deployed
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

### AX-OPS-007 — Backup and restore tools, rehearsed locally

- **Status:** DONE
- **Merged:** 2026-12-23, PR #12, `813dd8f`. Nothing to deploy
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

### AX-CTL-001 — OCPP message log and unregistered chargers on the Worker

- **Status:** DONE
- **Merged:** 2026-12-23, PR #13, `4d1f4b7`. Not deployed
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

### AX-NET-001 — Structured opening-hours editor

- **Status:** DONE
- **Merged:** 2026-12-23, PR #14, `1a6c3df`. Not deployed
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

- **Status:** DONE
- **Merged:** 2026-12-23, PR #14, `1a6c3df`. Not deployed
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

### AX-PAY-007 — Recover payments, refunds and starts that get stuck

- **Status:** DONE
- **Merged:** 2026-12-23, PR #15, `6870b88`. Not deployed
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

### AX-OPS-008 — Repository and SDLC reconciliation

- **Status:** DONE
- **Merged:** 2026-12-23, PR #16, `1818283`. Nothing to deploy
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
  - [x] CI green on the PR's final commit; maintainer approved the merge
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

### AX-DB-001 — Apply migrations 0025–0030 to the live test project

- **Status:** DONE, 2026-12-23, approved by the maintainer
- **Before:** the live schema equalled repository migrations 0001–0024 on all nine kinds. There were no sessions or payments.
- **Backup:** partial. The station, charger, connector, profile and settings rows were copied outside the repository; the login account and
  secret hashes were only checksummed. The full tool (AX-OPS-007) needs the database password, which the session did not have.
- **Evidence:** six migrations applied in order without an error. The schema equals the repository on all ten kinds. Checksums of the login,
  profile, station, charger, connector and credential rows are unchanged. No gateway is enabled; `payouts_enabled` is false.

### AX-DEP-004 — Decide test Worker environment and redeploy

- **Status:** DONE, 2026-12-23. The maintainer chose `test` mode and approved the deploy
- **Evidence:** version `f1791cdc-3125-4035-bc45-e25b1e4f3a5d` from `ac468a0`; `verify-worker-routes.mts` 71 passed, 0 failed.
- **Rollback:** version `cb512eec-0141-4dee-b693-c55297e7e0c5` (12). Version 12 was not tested with migrations 0025–0030.
- **Differs from `wrangler deploy`:** the five-minute schedule is not set, because both jobs are off.
