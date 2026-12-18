# AChargeX completion status

One row per feature from the completion plan (M0–M10). Status words: **Implemented** (code exists), **Tested**
(automated tests cover it), **CI verified** (green CI run on the commit), **Preview deployed**, **Awaiting
credentials**, **Awaiting hardware**, **Blocked**, **Deferred**, **Not started**. A row only lists what has evidence.
"Worker" means `apps/ocpp-worker` (Cloudflare); "Node" means the reference CSMS `apps/ocpp`.

Branch: `migration/cloudflare`. CI: `.github/workflows/ci.yml`.

## M0 Repository health

| Feature | Status | Evidence |
|---|---|---|
| Baseline gates (typecheck, Node tests, Worker tests, build) | CI verified | `67d90e9`, run 50346298052; baseline numbers in `TASK.md` |
| Custom charging amount (₱1–₱1,500, centavos) | Tested, CI verified | `a3a7e02`: `normalizeChargeLimit` in `packages/shared/src/tariff.ts`, `packages/shared/src/charge-limit.test.ts`, Node `csms.test.ts`, Worker `test/registry/api.test.ts`; run 50348351139 |
| "Battery budget estimate" (renamed from the earlier planner label) | Tested, CI verified | `a3a7e02`: `estimateBatteryBudget`; screenshots at 320–1440 px (local, `screens.mjs` route `charge-estimate`); run 50348351139 |

## M1 Test harnesses

| Feature | Status | Evidence |
|---|---|---|
| SAP simulator, pinned, own station template, `scripts/sim-sap.sh` | Implemented, run locally | 1 station against `wrangler dev`: tx with 3 meter readings, totals consistent (2026-12-18, local) |
| CI job: SAP station → `wrangler dev` → lifecycle and totals check | CI verified | first run failed on a checker rounding bug (run 50351145275); green on `d76f710`, run 50351863381 |
| Worker test-only trigger API (tzi-OCTT, 1.6) | Tested | `apps/ocpp-worker/src/test-triggers.ts`, `test/triggers/triggers.test.ts` (10), off-by-default test in `test/ocpp16.test.ts` |
| Node test-only trigger API and `SIM-OCTT-*` chargers | Tested | `apps/ocpp/src/octt.ts`, `apps/ocpp/src/octt.test.ts` (8) |
| tzi-OCTT 1.6 run, Node and Worker | Run locally | Node 41/76, Worker 40/76 (dev mode); `docs/ocpp-conformance.md` |
| tzi-OCTT 2.0.1 run | Not started | Needs 2.0.1 trigger endpoints (Node) and M9 (Worker) |
| Open-source audit | Implemented | `docs/research/OPEN_SOURCE_EV_PLATFORM_AUDIT.md` (no third-party code reused) |

## M2 OCPP 1.6J completeness on the Worker

| Feature | Status | Evidence |
|---|---|---|
| Boot, heartbeat, status, authorize, start/meter/stop | Tested, CI verified (earlier) | `test/ocpp16.test.ts`, `test/registry/transactions.test.ts` |
| RemoteStop with durable correlation, offline queue | Tested (earlier) | `test/registry/*` |
| Subprotocol negotiation (TC_088 finding) | Tested, CI verified | `d76f710`, run 50351863381; Worker `test/ocpp16.test.ts` + `test/auth.test.ts`, Node `csms.test.ts`; tzi-OCTT TC_088 passes on both |
| Reset / UnlockConnector / GetConfiguration / ChangeConfiguration with durable correlation (DO level) | Tested | `src/commands16.ts`, `test/commands.test.ts` (9): pending → Accepted/Rejected/NotSupported/error/timeout/offline, idempotent per id, failed on disconnect, late replies ignored. HTTP API, Supabase record and audit: M4 |
| RemoteStart / RemoteStop for sessions with durable correlation | Tested (earlier) | `test/registry/transactions.test.ts` |
| Idempotent Start/Stop, meter persistence, budget stop | Tested (earlier, SQL) | `supabase/migrations/0003` duplicate paths; `test/registry/transactions.test.ts` |
| CI: SAP station lifecycle against `wrangler dev` | CI verified | run 50351863381 job `sap-simulator-worker` |

## M3–M10

| Milestone | Status | Notes |
|---|---|---|
| M3 Owner portal (Network) on the Worker | Not started | Spec: `docs/cloudflare-owner-operator-api.md` |
| M4 Operator console (Control) on the Worker | Not started | |
| M5 Live updates (ADR) | Not started | |
| M6 Driver app completion | Partly done (earlier work) | Customer charging API on the Worker exists; receipts, wallet history etc. not audited yet |
| M7 Payments provider abstraction | Awaiting credentials | Provider choice is the maintainer's; demo adapter only |
| M8 RFID, reservations, vouchers, loyalty | Not started | RFID is the main tzi-OCTT failure group |
| M9 OCPP 2.0.1 on the Worker | Not started | |
| M10 Release readiness | Not started | Physical pilot: Awaiting hardware |
