# Test strategy

**Purpose:** what is tested, how, and what counts as proof. Latest results are in [PROJECT_STATUS.md](../../PROJECT_STATUS.md).

## Rules

- Reuse the existing suites. Never delete, skip or weaken a test to get green; if an expectation is wrong, explain why in the PR.
- A bug fix comes with a test that fails without it.
- Tests use throwaway databases, local stubs and `SIM-*` / `CF-TEST-*` identities. They never use live customer data, real
  chargers or real gateways.
- Checks against a live system are read-only unless the maintainer approves otherwise.
- **Ownership:** the engineer who changes an area owns its tests. The maintainer owns physical, live-account and professional checks.
- **Evidence** is the command, result count, commit and date, or a CI run link. For screenshots, also which ones were looked at.
  "Should pass" and results from an older commit are not evidence.

## Coverage

| Area | How it is tested | CI job | Known gap |
|---|---|---|---|
| Go | `npm test`; `scripts/e2e.mjs`; `scripts/e2e/web-cloudflare-mode.ts` | test, control-integration | Browser scripts against demo and mocks are run by hand |
| Network | `owner_api_test.sql`, `owner_availability_test.sql`; Worker `owner-api.test.ts`; real-stack E2E | test, sql-migrations, control-integration | No live signed-in run (AX-QA-001) |
| Control | `control_test.sql`, `availability_test.sql`; Worker `operator-api.test.ts`, `commands.test.ts`; real-stack E2E | same | No live signed-in run (AX-QA-001) |
| OCPP 1.6J | `apps/ocpp/src/csms*.test.ts`; `apps/ocpp-worker/test`; SAP simulator; [tzi-OCTT pre-check](../ocpp-conformance.md) | test, sap-simulator-worker | No physical charger (AX-OCPP-002) |
| OCPP 2.0.1 | `apps/ocpp/src/csms.test.ts` (Node only) | test | No external suite (AX-OCPP-004); not on the Worker (AX-OCPP-003) |
| Database | `supabase/tests/sql_check.sh`; `schema_drift.sh` against live | sql-migrations | Drift check is run by hand |
| RLS | `supabase/tests/rls_check.sh` and role tests in every SQL suite | sql-migrations | Live negative tests (AX-SEC-002) |
| Authentication | `auth.test.ts` in both servers; `demo-lock.test.ts`; `origins.test.ts` | test | No GoTrue in the test stack |
| Authorization | SQL role and wrong-owner tests; `web-contract.test.ts` (401 without a session) | test, sql-migrations | As above |
| Payments | `payments_test.sql`, `vouchers_test.sql`; Worker payment tests and adapter contract; sandbox E2E | test, sql-migrations, control-integration | No real gateway (AX-PAY-001) |
| Reconciliation | `payments_test.sql`, `control_test.sql`, `reconciliation_gaps_test.sql` | sql-migrations | 0025 is not live (AX-DB-001) |
| Owner ledger and payouts | `owner_ledger_test.sql`; both E2E scripts | sql-migrations, control-integration | 0027 is not live |
| Notifications | `notifications_test.sql`; Worker and web `notifications.test.ts` | test, sql-migrations | No real email sent (AX-OPS-005) |
| Browser E2E | `scripts/e2e/control-integration.sh` with `WEB_E2E=1` | control-integration | Chromium only |
| Responsive UI | `scripts/visual-audit.sh`: 17 routes × 7 widths, overflow and console errors | visual-audit | Someone must still look at the screenshots |
| Accessibility | `scripts/a11y.mjs`: axe-core on 28 pages × 3 widths, the live session and receipt, keyboard use, charging by keyboard, dialogs, failed requests; axe also runs in `web-cloudflare-mode.ts` | visual-audit, control-integration | No person has tried a screen reader (AX-QA-003) |
| Backup and restore | `supabase/tests/restore_rehearsal.sh` | sql-migrations | Never run against Supabase (AX-OPS-004) |
| Docker | Image build | deployment-build | Container health is checked by hand |
| Deployment | `live-smoke.yml` (manual); `scripts/verify-worker-routes.mts`; `pilot_preflight.sql` | manual | Signed-in calls |
| Security | Tests above and the [review](../security/CLOUDFLARE_SECURITY_REVIEW.md); `security.yml`: runtime advisories and CodeQL | dependency-audit, codeql | No independent test |
| Load | None | none | AX-QA-004 |
| Physical charger | [Pilot checklist](../deployment/PILOT_ACCEPTANCE.md), on site | none | No hardware (AX-OCPP-002) |
| Documentation | `node scripts/check-docs.mjs` | test | |

## Commands

```bash
npm run typecheck
npm test                                   # shared rules, Node CSMS, web units
npm run test:worker                        # Cloudflare Worker in workerd
npm run build
sudo bash supabase/tests/sql_check.sh      # all migrations and SQL suites, local Postgres 16
sudo bash supabase/tests/rls_check.sh
node scripts/check-docs.mjs
```

Browser and real-stack scripts are described in [scripts/e2e](../../scripts/e2e/README.md).
