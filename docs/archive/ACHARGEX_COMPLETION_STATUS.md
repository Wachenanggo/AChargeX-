> **ARCHIVED 2026-12-23. Historical evidence, not current status or instructions.** Milestone evidence M0–M10 up to 2026-12-19. Current readiness: [PROJECT_STATUS.md](../../PROJECT_STATUS.md).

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
| tzi-OCTT 1.6 run, Node and Worker | Run locally | M1: Node 41/76, Worker 40/76 (dev mode). M8 re-run, Worker on the real local stack: **62/76** (RFID and create-token tests pass; the rest are n/a TLS profiles, TC_073 by design, TC_085 dev mode); `docs/ocpp-conformance.md` |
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

## M3 Owner portal (Network) on the Worker

| Feature | Status | Evidence |
|---|---|---|
| Owner registration, admin approval → owner role | Tested (SQL), not deployed | `0008`, `owner_api_test.sql`; Worker routes `/api/owner/*`, `/api/admin/owner-applications` |
| Station onboarding (transactional, idempotent, verifier-only credentials) | Tested (SQL + Worker + browser E2E), not deployed | `0008`; `test/registry/owner-api.test.ts`; E2E owner phase |
| Listing transitions, suspension decommissions, review records | Tested (SQL) | `owner_api_test.sql` |
| Charger credentials: generated in the Worker, shown once, rotation closes the socket | Tested | `owner-api.test.ts` (verify against the stored verifier; close code 4004) |
| QR labels: hashed token, shown once, reprint, revoke, public read-only resolution | Tested (SQL + Worker + E2E) | as above |
| Owner sessions (no driver identity), revenue/energy/availability summary | Tested (SQL) | `owner_api_test.sql` |
| Commissioning needs a BootNotification on the open socket | Tested | `owner-api.test.ts` with a real DO |
| Owner isolation | Tested (SQL, 8 wrong-owner paths → not found) | `owner_api_test.sql` |
| Network web app on the Worker behind `VITE_OWNER_API_ON_WORKER` | Integration-tested (mocked Worker) | E2E 49/49; screenshots 390/1440 by eye |
| Migration 0008 on live Supabase; `OWNER_API` on the test Worker | Live, schema-verified (2026-12-19) | applied by another session 05:02 UTC; fingerprint equal to repo; `OWNER_API=true` on Worker v12; `docs/deployment/LIVE_STATE_VERIFICATION.md` |

## M4 Operator console (Control) on the Worker

| Feature | Status | Evidence |
|---|---|---|
| Durable command rows; pending until the charger answers; timeout/offline/dispatch_failed distinct | Tested (SQL + Worker + real-stack E2E) | `0009`, `control_test.sql`, `operator-api.test.ts`, `control-integration.sh` |
| Remote stop settled from the session, never from the request | Tested (SQL) | `control_test.sql` |
| Operator vs admin (reset/unlock/setConfig admin-only; payments, audit, reconciliation admin-only) | Tested (SQL + real-stack E2E) | as above |
| Fleet, sessions (no id tags), payments (no provider refs), alerts with acknowledgement, audit | Tested (SQL), Worker routes tested with mocked Supabase | `control_test.sql`, `operator-api.test.ts` |
| Reconciliation report (5 mismatch kinds) | Tested (SQL) | `control_test.sql` |
| Station approval and suspension by staff | Tested (SQL + real-stack E2E) | `0008` transitions; `control-integration.sh` |
| Onboarding → approval → Find, reset confirmed by the charger | Tested end to end on local services (not deployed, no hardware) | `control-integration.sh` 41/41, CI job |
| Control web app on the Worker behind `VITE_CONTROL_API_ON_WORKER` | Integration-tested (mocked Worker) | E2E 56/56; screenshots 1440 by eye |
| Live updates for the console on the Cloudflare backend | Tested in the browser against a scripted Realtime socket; not against the real Realtime service | M5, ADR-003 |
| OCPP frame log, unregistered chargers on the Worker | Not available on this backend; the UI says so | |
| Migration 0009 on live Supabase; `CONTROL_API` on the test Worker | Live, schema-verified (2026-12-19) | as above; no staff account exists live yet |

## M5–M10

| Milestone | Status | Notes |
|---|---|---|
| M5 Live updates (ADR) | Implemented, awaiting 0010 on live Supabase | ADR-003: Supabase Realtime as change signals → reload through the Worker. `0010_cf_realtime.sql` (`realtime_test.sql` 5/5); browser E2E with a scripted Realtime socket (61/61 total). Real Realtime service not exercised. |
| M6 Driver app completion | Done on the Cloudflare backend (not deployed) | Garage on the Worker (`0011`, SQL 22/22, real-stack E2E); downloadable DEMO-marked receipt; no driver call goes to Node in Cloudflare mode; no overflow at 320–1440 for 8 driver pages (browser E2E 92/92). 0011 live (verified 2026-12-19). |
| M7 Payments (gateway-neutral) | Done with a sandbox gateway (not deployed); real gateway awaiting the owner's choice and credentials | `0012_cf_payments.sql` (SQL 117/117); webhook → RemoteStart only after a signed payment; settlement/refund jobs; admin refund; 6 new reconciliation kinds; 0025 adds 3 more (money kept on a failed/cancelled session, refunds above capture, DEMO on a real charger) and checks capture on refunded payments (`reconciliation_gaps_test.sql` 14/14; not applied live). Real stack: API 74/74, browser pay → charge → stop → settled → receipt 16/16 (CI run 50411091789 for `27ec5fd`). `docs/payments/GATEWAY_ADAPTERS.md`. 0012 live (verified 2026-12-19); no gateway enabled live; test project accepts DEMO payments on real chargers (`allow_demo_on_live`). |
| M8 RFID cards, card blocking, reservations and vouchers | Implemented, tested, CI verified; migrations live (verified 2026-12-19) | Migrations 0013–0016; RFID/card admin/reservation/voucher SQL tests, Worker tests and real-stack E2E documented in `TASK.md`; 0013–0016 live on the test project. tzi-OCTT Worker real-stack re-run 62/76; remaining failures are TLS security profiles, password-setting refused by design, and dev-mode auth artifact. |
| M8 stored-value wallet | Not implemented; gated on product/legal approval | Existing Go Wallet is payment methods + per-session transaction history. See `docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md`; no stored balance/top-up ledger. |
| M8 DOE external-station layer | Blocked on authorized data file and reuse terms | Official registry/FOI research and ready-to-submit request in `docs/research/DOE_EVCS_DATASET.md` and `docs/research/DOE_FOI_REQUEST_TEMPLATE.md`; no scraping/import. |
| M8 loyalty points | Deferred | Avoids creating a second discount/money path alongside vouchers. |
| M9 OCPP 2.0.1 on the Worker | Not started | Node CSMS remains the OCPP 2.0.1 path. Worker migration follows a successful physical OCPP 1.6J pilot. |
| M10 Release readiness | Partially implemented; production gate blocked | CI run 50419795608 on `96dfaa5`: all 6 jobs green, including typecheck/tests/Worker tests/build, local Postgres migration + RLS tests, SAP simulator OCPP 1.6J lifecycle, real-stack browser E2E + sandbox payment flow, Docker build, and responsive UI audit. The audit captured 119 screenshots (17 routes × 7 viewports: 320, 360, 390, 430, 768, 1024, 1440 px); report shows **0 horizontal overflow and 0 browser errors**. Representative 390 px Go/Network/Control and 1440 px Go/Network/Control screens were visually inspected; no obvious layout defects found. Artifact: `achargex-responsive-visual-audit`. Real gateway, physical charger, real Realtime service, backups/monitoring and rollback evidence remain. |