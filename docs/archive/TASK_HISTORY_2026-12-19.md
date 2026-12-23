> **ARCHIVED 2026-12-23. Historical evidence, not current status or instructions.** Current work: [TASK.md](../../TASK.md). The text below is unchanged from commit `44012e6`; its statuses, branch names and paths are those of that time.

# AChargeX Active Work Queue

> Status snapshot created from the repository and AChargeX Claude Code Master Plan on 2026-11-30. This file is a living queue, not a claim that listed features are production-ready.

## Active task

### AX-CF-001 — Cloudflare migration: Pages frontend + OCPP 1.6J on Durable Objects
- **Status:** Core Cloudflare OCPP 1.6J and customer API are implemented and deployed to the test endpoint; owner/operator APIs are implemented and integration-tested but their Worker flags remain off pending live migrations and release approval. Pages preview is available; production deployments, routes, custom domain and DNS remain off.
- **Priority:** P1
- **Scope:** Cloudflare Pages project (preview builds only); `apps/ocpp-worker` with one Durable Object per charger identity; OCPP 1.6J connect/boot/heartbeat/status; Supabase credentials as Worker secrets only. GitHub Pages stays live and the Node OCPP service stays the fallback.
- **Acceptance criteria:**
  - [x] Branch `migration/cloudflare` created from `claude/nice-meitner-26a3s1` (a085685).
  - [x] Wrangler config + Worker + `ChargerDO` (Hibernation API, state in DO storage, socket epoch).
  - [x] 1.6J BootNotification/Heartbeat/StatusNotification persisted; other actions answer NotImplemented.
  - [x] Fail closed: unauthenticated chargers refused outside dev mode; dev mode refused in production.
  - [x] Worker tests run in workerd (`npm run test:worker`) and in CI.
  - [x] Cloudflare Pages project `achargex` Git-connected to the repo; production branch `main`, production deployments off, previews on for all branches.
  - [x] First preview build on Cloudflare succeeded (77cfd65, environment preview): https://migration-cloudflare.achargex.pages.dev. Page rendering not yet checked by eye.
  - [x] Worker `achargex-ocpp` uploaded 2026-12-17 with no route, domain, workers.dev or previews (verified with the Cloudflare API).
  - [x] Worker secret `SUPABASE_URL` set.
  - [x] Registry access without the service key (2026-12-18): migration `0002_ocpp_worker_lookup.sql` applied (token-gated `ocpp_worker_charger_lookup`, RLS unchanged); Worker secrets `SUPABASE_PUBLISHABLE_KEY` and `OCPP_LOOKUP_TOKEN` (generated inside Cloudflare, only its SHA-256 stored in Supabase). SQL check as `anon`: wrong/null token refused. Worker tests 34/34.
  - [ ] Worker secret `SUPABASE_SERVICE_ROLE_KEY`: optional now (lookup-token mode is in use).
  - [x] Charger authentication (Security Profile 1) against Supabase `charger_credentials`, fail closed, failed-login throttle in the charger DO. Not deployed.
  - [x] Credential hash switched in both servers from scrypt (about 31 ms CPU, over the 10 ms Free-plan limit) to HMAC-SHA256 with a random salt (about 0.006 ms), shared in `packages/shared/src/charger-credential.ts`. Live DB had 0 credentials. Tests: Node 65/65, including 6 new password tests and the existing Basic-auth WebSocket e2e; Worker 24/24; one fixture verified by both.
  - [x] Registry lookup verified against live Supabase (2026-12-18 05:19:58 UTC): maintainer ran `/test` as `CF-TEST-001` on https://achargex-ocpp.achargex.workers.dev. PASSED: HTTP 101 (subprotocol ocpp1.6), BootNotification Accepted (interval 60), Heartbeat currentTime, StatusNotification `{}`.
  - [x] Supabase status mirror + 1.6 Authorize/Start/Meter/Stop (2026-12-18): migration `0003_ocpp_worker_events.sql` applied (repo file matches the deployed function, md5 checked); SQL test as `anon` of every path, rolled back; Worker 34 + 12 tests; RemoteStop at the spending limit with durable correlation and alarm expiry; stale-connection alarm. Deployed to the test endpoint.
  - [ ] Live check: `/test` now ends with an Authorize that must come back `Invalid` from Supabase; verify `chargers`/`connectors` rows for CF-TEST-001 afterwards.
  - [x] Browser charger simulator `/sim` + `/sim/ws` bridge (2026-12-18): logs in through the normal charger path, CF-TEST-* only, same-origin only, behind `OCPP_TEST_CONSOLE`. Worker 40 + 12 tests; Chromium E2E of the page against a mock CSMS, 18 checks passed, no page errors. Deployed to the test endpoint 2026-12-18 05:45:20Z (bundle sha256 cc8a3d3b…112f8b, hash-checked; secrets kept).
  - [x] DEMO test charge from `/sim` (2026-12-18): migration `0004_ocpp_worker_test_sessions.sql` applied (`ocpp_worker_test_session`, `ocpp_worker_start_failed`, private `test_settings` with RLS). The DO sends RemoteStartTransaction with durable correlation and a 90 s wait for StartTransaction. Rolled-back SQL test as `anon` passed every path (disabled, wrong token, non-test identity, bad limit, create, busy, authorize, start, meter to the PHP 50 limit, stop, demo capture 50.00, start_failed and its repeat, void); nothing left behind. Enabled for the maintainer's account at their request. Worker 40 + 17 tests (mutation of the start-failed path caught by 4). Chromium E2E 21 checks. Deployed to the test endpoint 2026-12-18 06:00:15Z (bundle sha256 c1c41e7d…ed6df1a8, hash-checked; secrets kept).
  - [ ] Live check: maintainer runs one DEMO test charge on `/sim`; verify the session, the demo capture and the connector rows in SQL.
  - [x] Customer charging API on the Worker (2026-12-18): stations, config, sessions (start/status/stop/history), payments; migrations 0005 and 0006 applied; rolled-back SQL tests passed (15 + 5 checks); workerd 40 + 31 tests; browser E2E in Cloudflare mode 32/32 at 320/390/768/1024/1440 px (no overflow, no Node calls). **Integration-tested.** Deployed to the test endpoint 06:45:30Z (sha256 6522b9f6…5dc7). Live browser call: pending (owner sets the Pages preview variable `VITE_CHARGING_API_URL`).
  - [x] Offline RemoteStop is queued in the DO (24 h) and sent on the next frame (test covers it).
  - [x] Real bug found by E2E and fixed: DEMO-paid session on a non-simulated charger had no DEMO receipt label (`isDemoPayment`).
  - [x] Security: `profiles` write grants reduced (migration 0007, applied; verified). Review: `docs/security/CLOUDFLARE_SECURITY_REVIEW.md`.
  - [x] Owner onboarding/QR and operator commands on the Worker implemented and integration-tested (M7 slices C/D); production flags remain off pending live migrations 0008/0009 and release approval.
  - [ ] OCPP 2.0.1 on the Worker; keep Node CSMS as the 2.0.1 path until a physical 1.6J pilot passes.
  - [x] Owner/Operator migration contract added: `docs/cloudflare-owner-operator-api.md` (route parity, SQL trust rules, transaction requirements, authorization matrix, test cases and release gates). This is a specification only; route implementation remains open.
  - [ ] Physical charger pilot: `docs/deployment/PILOT_ACCEPTANCE.md` (Blocked: no hardware yet).
- **Evidence (2026-12-17, local):** baseline before changes: typecheck OK, `npm test` 59/59, `npm run build` OK. After changes: typecheck OK (all workspaces), `npm test` 59/59, `npm run test:worker` 12/12, `npm run build` OK, `wrangler deploy --dry-run` bundles 11.1 KiB with the DO binding. No existing dependency version changed in the lockfile.
- **Current branch verification (2026-12-19):** commit `96dfaa5e24a0de231697aa6c551600f6802537f0`, CI run [50419795608](https://github.com/Wachenanggo/AChargeX-/actions/runs/50419795608): **all 6 jobs green**. Covers typecheck, Node/Worker tests, build, local Postgres migrations + RLS, SAP simulator OCPP 1.6J lifecycle, real-stack browser E2E + sandbox payment, Docker build and responsive screenshot audit. The visual artifact contains 119 screenshots (17 routes × 7 viewports: 320, 360, 390, 430, 768, 1024, 1440); `report.json` records 0 horizontal overflow and 0 browser errors. Representative Go, Network and Control screens at 390, 768, 1024 and 1440 were inspected; no obvious layout defects found. Artifact: `achargex-responsive-visual-audit`. The source route/integration inventory is `docs/architecture/ROUTE_AND_INTEGRATION_AUDIT.md`. The follow-up documentation commit records this evidence; its own CI run is tracked separately. This is CI/demo verification, not a production deployment or physical charger test.
- **Charge checkout follow-up (superseded by the M0 entry above):** commit `22b96f6` adds the battery-based estimate UI in `apps/web/src/go/pages/ChargeSetup.tsx`; it is included in the successful CI run above. No dedicated planner-specific test or viewport screenshot evidence was found in the inspected change. The displayed 90% efficiency is an estimate assumption, not measured vehicle performance. The feature label remains pending an owner naming decision; do not reuse another vendor's name.
- **M0 baseline (2026-12-18, local, head `67d90e9`):** `npm ci` OK; `npm run typecheck` OK; `npm test` 65/65; `npm run test:worker` 40/40 + 31/31; `npm run build` OK. CI run 50346298052 for `67d90e9`: success.
- **M0 charge checkout follow-up (2026-12-18):** the battery-based estimate (`22b96f6`) is renamed **"Battery budget estimate"** (original, descriptive AChargeX wording; the previous label is gone from the code). Its maths and the custom-amount rule (`0a53617`) moved to `packages/shared/src/tariff.ts` (`estimateBatteryBudget`, `normalizeChargeLimit`, `ESTIMATE_CHARGING_EFFICIENCY`). The same ₱1–₱1,500 rule (rounded to centavos) now applies in the Node CSMS (before: any value > 0, so ₱0.50 was accepted) and the Worker (before: any finite number reached SQL, which already refused it). Tests: `packages/shared/src/charge-limit.test.ts` (6), Node sub-peso refusal in `csms.test.ts`, Worker refusal of 0.5 and 1500.01 before any database call. Counts: `npm test` 71/71, Worker 40/40 + 31/31. Screenshots (local, not committed; `screenshots/` is gitignored): `screens.mjs` route `charge-estimate`, which opens the panel and applies the estimate, at 320/360/390/430/768/1024/1440: 0 overflow, 0 console errors; 320, 390, 768 and 1440 inspected by eye. The 90% efficiency is an assumption, labelled in the UI.
- **M0 CI (2026-12-18):** `a3a7e02`, run 50348351139: success.
- **M1 test harnesses (2026-12-18, local):**
  - SAP simulator pinned at `92ab426` (Apache-2.0) via `scripts/sim-sap.sh`. One `CF-TEST-SAP-01` station against `wrangler dev` with the loopback registry stub: tx 5000, 3 meter readings, 51 Wh (0 → 51), lifecycle and totals checked by `scripts/sap/check-run.mjs`. New CI job `sap-simulator-worker`.
  - Test-only tzi-OCTT trigger API on the Worker (`src/test-triggers.ts`; 10 tests + 1 off-by-default test) and Node (`src/octt.ts`; 8 tests). It is off by default, refused in production, token in path (≥ 32), and limited to `CF-TEST-OCTT-*` / `SIM-OCTT-*`.
  - The Worker accepts an http loopback registry only in development + dev mode (`registryUrlAllowed`, 1 test).
  - tzi-OCTT `944c478` (MIT), 1.6 suite: **Node 41/76, Worker (dev mode) 40/76**. 19 failures are RFID policy (M8), 3 are refused triggers, 1 is a real bug (TC_088 subprotocol, M2), and 12 are not applicable. Details: `docs/ocpp-conformance.md`. Not certification.
  - Counts after M1: `npm test` 79/79; Worker 42 + 31 + 10.
  - Docs: `docs/research/OPEN_SOURCE_EV_PLATFORM_AUDIT.md`, `docs/deployment/ACHARGEX_COMPLETION_STATUS.md`.
- **M1 CI:** `daa86c4`, run 50351145275: the new SAP job failed on a checker bug (a 51.33 Wh sample vs the integer meterStop 51); the other jobs passed. Fixed in `d76f710`, run 50351863381: all 3 jobs succeeded.
- **M2 (2026-12-18):** TC_088 fixed in both servers (`d76f710`; tzi-OCTT TC_088 now passes on Node and Worker). Running the Worker under `wrangler dev` also caught a numeric export from the Worker entry module, which workerd refuses; fixed. Operator commands on the charger DO with durable correlation (`src/commands16.ts`, `test/commands.test.ts` 9 tests). Worker counts: 52 + 31 + 10.
- **M2 CI:** `4c4b9cf` (run 50352250350) failed typecheck in `test/commands.test.ts` (RPC types `unknown` as `never`); fixed in `4c5dca9`. Its run (50352639914) then hit a 5 s timeout in the first workerd test on the runner, which never reproduced locally (6 single runs + 3 parallel full runs). Worker test timeout raised to 15 s, assertions unchanged (`629a742`, run 50353448500: all jobs green).
- **M3 owner portal on the Worker (2026-12-18):**
  - Slice A, migration `0008_cf_owner_network.sql`: owner application + admin approval (sets the role to owner), transactional onboarding (1–20 chargers, 1–8 connectors, ₱1–₱200, PH bounds, idempotent per user + key), verifier-only credentials, update, listing transition matrix (suspension decommissions), rotation, admin commissioning (needs the connected flag + a boot), hashed QR labels (token shown once, reprint = forceNew, fail-closed public resolution), owner sessions without driver identity, revenue summary (captured non-demo money only). Everything needs the Worker token + the caller's JWT, wrong-owner access reads as not found, all mutations are audited. `supabase/tests/sql_check.sh`: all migrations + seed on local Postgres 16, run rolled back, **100/100** as anon, driver, owner A, owner B, admin, super_admin. New CI job runs it and the RLS checks (`cf564f8`, run 50353987137: green). **Not applied to the live project** (needs the maintainer's go-ahead).
  - Slice B, `apps/ocpp-worker/src/owner-api.ts` behind `OWNER_API` (false in `wrangler.jsonc`): passwords generated in the Worker, only verifiers sent; rotation closes the old socket (4004); commissioning requires a BootNotification on the open socket (`ChargerDO.connectionInfo`). 18 Worker tests (`test/registry/owner-api.test.ts`); registry suite 49/49 (`027765c`, run 50354801689: green).
  - Slice D, web: `VITE_OWNER_API_ON_WORKER=true` routes owner calls to the Worker; one idempotency key per onboarding form; QR UI for hashed tokens. Browser E2E owner phase (mocked Worker, Node unreachable): **49/49** in `scripts/e2e/web-cloudflare-mode.ts`; screenshots at 390 and 1440 inspected by eye (local only). Commit `bad055c`.
  - Not done in M3: live updates for owners on the Worker (M5), owner payment detail beyond the session list, opening-hours editor beyond free text.
- **M4 operator console on the Worker (2026-12-18):**
  - Migration `0009_cf_control.sql` (`a94c3c3`): durable `remote_commands` rows written before dispatch, result write-back from the charger DO (Worker token), stop commands settled from the session, staff reads (overview, stations, chargers, sessions without id tags, payments admin-only without provider refs, alerts, audit admin-only, reconciliation admin-only), alert acknowledgement, operators may read configuration and stop sessions, reset/unlock/setConfig are admin-only; every action audited. `control_test.sql` **50/50**, rolled back; CI run 50356230856 green. **Not applied to the live project.**
  - `apps/ocpp-worker/src/operator-api.ts` behind `CONTROL_API` (false in `wrangler.jsonc`), 11 Worker tests (`3127d48`, run 50356722257: green).
  - Web: `VITE_CONTROL_API_ON_WORKER=true` routes Control calls (and staff station review/commissioning) to the Worker; pending commands are polled until the server records the charger's answer; the charger page says the frame log is not recorded on this backend instead of showing an empty "live" log; Overview tolerates no unregistered list. Browser E2E Control phase: total **56/56**; pending and accepted screenshots at 1440 inspected by eye (local only).
  - **M4 end to end on real services** (`scripts/e2e/control-integration.sh`, new CI job): Postgres 16 with every migration, PostgREST 12.2.3 (pinned, SHA-256 checked), the Worker under `wrangler dev`, and a scripted OCPP 1.6J charger. Owner applies → admin approves → station created (server-generated identity and one-time password; idempotent replay without the password) → not in Find while draft → submitted → admin approves (owner and operator refused) → in Find → commissioning refused before connection → charger connects, boots, reports Available → commissioned → Find shows it connected and Available → reset is pending until the charger's CALLRESULT, then Accepted; Rejected stays Rejected; GetConfiguration stored from the reply; same command id sends nothing twice; reset to a disconnected charger is `offline`; audit lists every step. **41/41.** Stand-ins: stub `auth.users`/`auth.uid()` (no GoTrue), JWTs signed with a per-run secret, and dev mode (which skips charger Basic auth; that is covered by the Worker auth tests).
  - `rest()` in the Worker now uses the same URL rule as the registry (https, or loopback http only in development + dev mode).
  - Not done in M4: live push to the console on the Worker (M5; polling meanwhile), OCPP frame log on the Worker, unregistered-charger list.
- **M4 CI:** `ff58751` + `7f236bd`, run 50358581054: all 5 jobs green, including the new end-to-end job on the GitHub runner.
- **M5 live updates (2026-12-18):** ADR-003 (`docs/decisions/ADR-003-live-updates-on-cloudflare.md`): Supabase Realtime Postgres Changes as a change signal, not a Durable Object fan-out (no Worker CPU, no DO subscription state, isolation by the same RLS as direct reads). Migration `0010_cf_realtime.sql` publishes stations, chargers, connectors, charging_sessions, payment_transactions and alerts, and only if `supabase_realtime` exists; nothing private is published. `supabase/tests/realtime_test.sql` **5/5** (rolled back). Web, in Cloudflare mode: `live.ts` joins one Realtime channel instead of the Node event stream; pages reload through the Worker on a matching change (`useRefreshOn`, at most 1/s); polling stays as the fallback. The live session's energy, power and cost change only in the SQL meter and stop paths, and the page shows only the reloaded server values. Browser E2E against a scripted Realtime socket: the channel joins with the user's token, a change to another session does not reload, a change to this session reloads within 1 s (5 ms here) and shows the new meter value; total **61/61**. **Not verified against the real Realtime service** (no local server; live project needs 0010 first, §11).
  - Found while testing: `/api/vehicles` (garage) still goes to the Node service in Cloudflare mode. Handled in M6.
- **M5 CI:** `cd7a19d`, run 50359630971: all 5 jobs green.
- **M6 driver app on the Cloudflare backend (2026-12-18):**
  - Garage: migration `0011_cf_vehicles.sql`, SECURITY INVOKER functions (RLS `vehicles_all` is the only rule) for list, add (10-vehicle limit, first one selected, per-driver advisory lock), update/select (exactly one selected) and delete (re-selects the oldest). Rules match the Node service. `vehicles_test.sql` **22/22** (two drivers, anon, limit, validation), rolled back. Worker routes `/api/vehicles` (GET/POST, PATCH/DELETE by id; 4 KiB bodies; DELETE added to CORS), 3 Worker tests. Real-stack E2E adds 5 garage checks: **46/46**.
  - Downloadable receipt: `apps/web/src/go/receipt.ts` builds a text receipt from the server's session and payment (DEMO first line, Manila time, full reference), shared with the on-screen receipt; `receipt.test.ts` 3 tests. "Print / PDF" stays.
  - Fixed while screenshotting: the receipt's button row overflowed at 320 px (108 px) and 390 px (38 px), and the meter line showed "→ Wh" when the charger reported no readings (now "Not reported").
  - Shared `readJsonBody` in `api-common.ts` replaces two copies in owner and operator routes.
  - Browser E2E: receipt download, garage add/remove on the Worker, and no-overflow at 320/390/768/1024/1440 for home, station, setup, find, sessions, receipt, wallet and garage: **92/92**; the driver app makes no Node call in Cloudflare mode. Screenshots inspected by eye: receipt 320 and 390, garage 1440 (local only).
  - Counts: `npm test` 82/82; Worker 52 + 63 + 10; SQL 50 + 100 + 5 + 22.
  - Not done in M6: live map tiles in this sandbox (OSM is blocked here; real browsers load them), QR scan resolution on the Worker without `OWNER_API`, payment methods (M7).
- **M7 payments, gateway-neutral (2026-12-18):**
  - Migration `0012_cf_payments.sql` (`30ac0fa`): `payment_gateways` (all disabled; `sandbox` seeded off), checkout columns, `authorizing` sessions with a 15 min checkout and **no RemoteStart until a signed paid webhook**; driver cancel while authorizing; webhook events deduplicated (paid/failed/expired, amount and currency mismatch → review, late pay after cancel/expiry → returned in full, pay after failure → flagged); sweep; settlement queue with backoff (max 10, then alert); capture ≤ hold → void; unused prepayment refunds for no-hold gateways; admin refunds (idempotent, bounded by captured − refunds); 6 new reconciliation kinds, nothing flagged while a settlement is < 1 h old. `payments_test.sql` **117/117**, rolled back.
  - Worker (`21106d2`, `27ec5fd`): `src/payments/` (interface, shared HMAC ±300 s constant-time, sandbox gateway only in development with a ≥ 32-char secret, refused in production), `POST /api/payments/webhook/:gateway` (64 KiB, no CORS, 401 writes nothing, 503 on DB failure), `/pay/sandbox/:ref` DEMO page, `scheduled()` jobs behind `PAYMENT_JOBS` (cron `*/5`), admin refund route. Contract tests for future adapters (`test/payments/contract.ts`). Worker 63 + 79 + 10.
  - Web (`27ec5fd`): redirect to checkout, "Waiting for payment" with Pay now / Cancel, receipts with settling, prepaid/unused and refunds, Control reconciliation kinds and a two-step admin refund. Mock browser E2E **100/100**.
  - Real stack (`control-integration.sh`): API flow **74/74** and, with `WEB_E2E=1`, Chromium pay → charge → stop → settled → receipt **16/16**. The browser run found that the checkout CSP (`form-action 'self'`) blocked the 303 back to the app; fixed, with a workerd test. Screenshots at 320/390/768/1440 checked by eye (local, not committed).
  - Docs: `docs/payments/GATEWAY_ADAPTERS.md` (what an adapter must implement), `CLOUDFLARE_WORKERS.md`, `PILOT_ACCEPTANCE.md` (AX-PAY-001).
  - **Not done / awaiting the owner:** real gateway choice and credentials; 0012 on live Supabase; enabling any gateway (sandbox included) live; redeploying the test Worker (would register the cron; a no-op while `PAYMENT_JOBS=false`).
- **M7 CI:** `27ec5fd`, run 50411091789: all 5 jobs green, and the E2E job ran both payment flows (74/74, 16/16).
- **M8 slice A, RFID cards (2026-12-18, in progress):** migration `0013_cf_id_tags.sql` (`d451769`): cards linked to accounts; a card alone on a live charger is Invalid; "Tap my card" arms a session that already has its hold (DEMO today) and waits 5 min for Authorize/StartTransaction; Blocked/Expired answered; expiry sweep voids the hold; test cards start local DEMO sessions on CF-TEST chargers only (conformance). `id_tags_test.sql` **62/62** (mutation caught). Worker + web (`1c5b815`): card routes, card start mode, Account "Charging cards", setup "Start with", live "TAP YOUR CARD"; workerd 63 + 87 + 10; real stack API **89/89**, browser **24/24**. Not applied live.
- **M8 slice B, admin card block, reservations, vouchers (2026-12-19):** CI green for `1c5b815`, `a2f8247`, `8b42468`, `dd120ea`.
  - `0014_cf_id_tag_admin.sql` (`8b42468`): admin blocks a reported card (reason required, audit shows the last 4 only; a driver cannot lift it; lifting the hold never re-enables the card). `id_tag_admin_test` 14. Control "Charging cards" panel. Owner per-station card blocking is **deferred** (cards belong to drivers, not stations; admin hold covers lost/misused cards).
  - tzi-OCTT 1.6 on the real stack after RFID: **62/76** (`docs/ocpp-conformance.md`).
  - `0015_cf_reservations.sql` (`dd120ea`): ReserveNow/CancelReservation on the DO with the correlation + expiry record stored before sending, one alarm; connector shown Reserved only after the charger accepts; holder-only start (other drivers refused); fee only through the payment backbone (kept once the charger confirmed, released otherwise); default fee 0. `reservations_test` 54, workerd 10, real stack E2E 105.
  - `0016_cf_vouchers.sql` (`ed0106c`): fixed/percent (cap), start/expiry, max uses, one per user, checked at session create, discount derived at stop from the stored voucher, capture = min(cost − discount, hold); redemption freed if the session never charges. `vouchers_test` 29, workerd 102, real stack E2E **113/113**.
  - **Loyalty: deferred** (any points-for-discount scheme adds a second money path beside vouchers).
- **2026-12-19:** notifications (0017), account deletion (0018), meter alerts (0019), profile/PH mobile (0020), ChangeAvailability (0021), draft legal pages, owner CSV, troubleshooting guide. See `docs/PROJECT_COMPLETION_STATE.md`.
- **Next action:** stored-value wallet is gated by the product/legal decision in `docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md`; existing per-session prepaid checkout is the safe default. DOE source is now verified and a ready-to-submit permission request is in `docs/research/DOE_FOI_REQUEST_TEMPLATE.md`; owner must submit it and provide the DOE file/terms before import. Then proceed to M9/M10. See `docs/research/DOE_EVCS_DATASET.md`.
- **Runbook:** `docs/deployment/CLOUDFLARE_WORKERS.md`; plan: `docs/cloudflare-ocpp-migration.md`.

### AX-ENG-001 — Establish engineering controls, CI and dual-host deployment configuration
- **Status:** In review (this PR)
- **Priority:** P0
- **Scope:** SDLC, architecture/roadmap/task controls, anti-slop rules, GitHub templates, CI build coverage, Render and Vercel configuration.
- **Acceptance criteria:**
  - [x] Work is isolated on a new branch from the current integration branch.
  - [x] Existing project skills and product code are preserved.
  - [x] Engineering lifecycle, architecture snapshot, roadmap and task queue are documented.
  - [x] Pull request template and issue templates exist.
  - [x] Render deployment remains the single-service demo path.
  - [x] Vercel frontend-only configuration is explicit and keeps OCPP/API on a persistent backend.
  - [x] CI passes (both checks green on `74f31be` and `898b0d0`).
  - [x] Docker image builds and health smoke test pass (root Dockerfile built and run locally 2026-12-06; `/healthz` OK, staff lock enforced in the container).
  - [ ] Vercel preview build is verified with configured non-secret build variables.
  - [ ] Maintainer review completed.
- **Verification:** pending PR CI and preview checks. No production deployment performed.

### AX-DEMO-001 — Make the public demo safe to share and testable online
- **Status:** Done, live verification pending (needs the user's Render URL)
- **Priority:** P0
- **Scope:** lock staff demo roles behind `DEMO_STAFF_PASSCODE`; Account unlock UI; `render.yaml` generated passcode; Live smoke test workflow; e2e/screens scripts work against a shared live server.
- **Evidence (2026-12-06, local, production build):**
  - `npm test`: 41 passed. This includes 5 new lock tests: locked config, 403 without a token, driver open, wrong/right passcode, tampered/expired/rotated token.
  - API: admin header without a token → 403; wrong passcode → 401; with a token → 200.
  - `e2e.mjs`: all flows pass without a passcode (Control skipped, lock verified) and with a passcode (Control reset Accepted). It also passes with no lock (local dev).
  - `screens.mjs` with the passcode: 112 screenshots, 0 overflow, 0 console errors.
  - Account unlock form inspected at 390px, locked and unlocked.
  - Docker image: `/healthz` OK and lock enforced in the container.
- **Live attempt (2026-12-06):** run 47642838404 against the guessed `https://achargex.onrender.com` got an instant 404 from Render for 3 minutes, meaning no service at that address (Render adds a suffix to taken names). The workflow now fails clearly in that case instead of screenshotting Render's 404 page.
- **Open:** rerun **Live smoke test** with the real Render URL (blocked: needs the URL from the user's Render dashboard).

### AX-HOST-001 — Test from GitHub; portable static hosting
- **Status:** Done locally; GitHub Pages needs a one-time switch by the maintainer
- **Scope:** `BASE_PATH` sub-path support (Vite base, router basename, PWA scope, app URL); `pages.yml` deploy with SPA 404 fallback; Codespaces devcontainer + `scripts/codespace-start.sh`; `netlify.toml`; removed stale `apps/web/vercel.json`; `API_URL` override in e2e/screens for split hosting.
- **Evidence (2026-12-06):**
  - Pages build served under `/AChargeX-/` by a Pages emulator (404.html fallback), with no backend: onboarding → guest → Preview mode, station deep link renders, charging disabled, bottom-nav keeps the base, 0 broken assets.
  - Same sub-path build with `VITE_API_URL` to a separate API (CORS): full `e2e.mjs` passes, including charging, staff lock, Control reset and owner onboarding → approval.
  - Codespaces script with simulated env: derives `https://…app.github.dev` and `wss://…/ocpp`, serves the website, simulator connects.
  - Root build: 47 tests, 112 screenshots with 0 overflow/errors, e2e passes, Docker image `/healthz` OK.
- **Open:** maintainer enables Pages (Settings → Pages → Source: GitHub Actions); verify the first real deploy. A real Codespace can only be started by the user.

## Backlog — ordered by master plan

### AX-UI-001 — Milestone 1: repository and rendered-route audit
- **Status:** Done for source inventory and demo-rendered route baseline; production preview and live provider checks remain separate
- **Priority:** P0
- [x] Trace Go Home and Find routes from `apps/web/src/App.tsx` to rendered components.
- [x] Explain the responsive shell/breakpoint behavior and replace the obsolete Google-key diagnosis with the actual Leaflet + OpenStreetMap implementation and tile-failure behavior.
- [x] Inventory auth, map, station, session, payment, QR, OCPP, backend-selection flags and build commands.
- [x] Record verified gaps and release dependencies in `docs/architecture/ROUTE_AND_INTEGRATION_AUDIT.md`.
- [x] Add a repeatable CI visual-audit job that captures all Go, Network and Control routes at 7 target viewports and uploads the report/screenshots as an artifact (`scripts/visual-audit.sh`, `scripts/screens.mjs`, `.github/workflows/ci.yml`).
- [x] Review the generated screenshot artifact by eye: representative Go, Network and Control routes at 390, 768, 1024 and 1440 px; no obvious visual defects found. The full report has 0 overflow and 0 browser errors.
- **Done when:** route map, dependency map, current screenshot baseline, known gaps and exact files are recorded. Complete for the demo-rendered app; actual Cloudflare Pages preview still needs an owner-provided/accessible URL check.

### AX-UI-002 — Milestone 2: design system audit
- **Status:** Source inventory and initial visual review complete; shared Sheet/ConfirmDialog focus handling and Segmented keyboard navigation improved; page-level accessibility and component-consistency audit still pending
- **Priority:** P1
- [x] Inventory existing `ax-*` / `ctl-*` tokens, typography, layout rules and shared UI primitives in `docs/architecture/DESIGN_SYSTEM_AUDIT.md`.
- [x] Add screenshot artifact generation before visual changes (`achargex-responsive-visual-audit` CI artifact).
- [x] Review representative generated screenshots by eye across phone, tablet and desktop; no obvious visual defects found.
- [x] Initial overlay source audit: shared Sheet/ConfirmDialog now moves focus inside, traps Tab/Shift+Tab, restores focus on close and labels the dialog from its visible heading (commit `0bcf8d2`).
- [x] Shared Segmented control now supports roving tab focus and Arrow/Home/End keyboard selection (commit `bcf3eb7`).
- [ ] Verify overlays with keyboard and screen readers; assess background inertness and nested overlays. (Shared dialog accessible name now references its visible heading; manual verification remains.)
- [x] Initial shared form semantics: `Select` label/hint/error/invalid contract matches `Input`; sign-up required fields and password minimum enforced.
- [x] Control and Network data-table column headers explicitly declare `scope="col"`; connector status dots have accessible labels.
- [x] Extend form semantics to password-reset email (required, email autocomplete and input mode); shared Notice already exposes error/status roles.\n- [ ] Audit remaining form states, icon-only controls, repeated one-off styles and responsive table behavior; perform keyboard/screen-reader and contrast review.
- [ ] Add/migrate only the semantic tokens and shared primitives proven necessary by the audit.
- **Done when:** tokens/primitives are documented, accessible, and used consistently by actual product routes with screenshot evidence.

### AX-GO-001 — Milestone 3: driver mobile UI
- **Status:** Existing responsive UI and historical screenshots; new automated baseline pending CI and visual review
- **Priority:** P1
- Refactor actual Home, Find, Station Details, Charging, Sessions, Garage and Wallet routes.
- Keep the premium white/mint/electric-green driver direction; compact navigation and mobile-first structure.
- **Done when:** structural mobile redesign is visible, routes remain functional, no horizontal overflow, screenshots inspected.

### AX-RESP-001 — Milestone 4: tablet and desktop
- **Status:** Automated 768/1024/1440 coverage and representative iPad/tablet/desktop visual review complete; deeper interaction and accessibility review pending
- **Priority:** P1
- Verify iPad portrait/landscape and preserve desktop operational density.
- **Done when:** layout adapts by breakpoint instead of merely shrinking desktop.

### AX-MAP-001 — Milestone 5: map and discovery
- **Status:** Leaflet/OSM map and list modes visually verified in the demo screenshot audit; production geocoding/tile-provider decision and live tile verification pending
- **Priority:** P1
- Diagnose provider/key error; use configured provider or documented OSM-compatible fallback with attribution.
- Add/verify search, filters, map/list modes, station preview, manual location and freshness/source labels.
- Never fabricate live availability.
- **Done when:** map and fallback both work; list/search remain usable if tiles fail.

### AX-FLOW-001 — Milestone 6: driver charging workflow
- **Status:** Done (2026-12-06)
- **Evidence:**
  - Success path: `e2e.mjs` (UI) and `csms.test.ts` (OCPP 1.6 + 2.0.1).
  - Failure paths: `csms-failures.test.ts`, against a scripted real charger registered by an owner, using Basic auth, approved and commissioned: start rejected → failed + voided; accepted-but-never-started → timeout → failed + voided; cancel while starting → cancelled + voided; stop rejected → still charging with error, retry captures exactly 0.8 kWh × ₱25; idempotent retry → one session and one hold; disconnect mid-session → critical alert + Offline.
  - Revoked QR: `e2e.mjs` and `csms.test.ts`. 47 tests pass.
- **Priority:** P1
- Verify QR → station → connector → limit → payment/authorization → session → stop → final receipt.
- Preserve bounded spending and server-authoritative session/payment transitions.
- **Done when:** successful, failed, cancelled, timeout and revoked-QR paths have tests.

### AX-OPS-001 — Milestone 7: Network and Control
- **Status:** Core flows implemented and integration-tested; final live migration/production verification pending (2026-12-19)
- **Evidence:**
  - `e2e.mjs` UI flow: owner wizard → connection card (OCPP URL + identity) → submit for review → admin approves in Control → station visible to drivers.
  - Role enforcement: owner can't self-approve; operator can't reset; staff lock.
  - Charger-confirmed command results: Control reset, and getConfig in tests.
- **Open:** complete connected physical charger commissioning; apply migrations 0008/0009 to the intended live project only after approval. Browser/API integration suite already covers owner onboarding, approvals, QR and operator command flows.
- **Priority:** P1
- Verify owner onboarding, station review states, QR label lifecycle, OCPP monitoring, session management, remote commands and administration.
- **Done when:** ownership/role enforcement, audit events and charger-confirmed command results are tested.

### AX-REL-001 — Milestone 8: QA and release readiness
- **Status:** Partially complete; all current CI gates green, external production gates remain blocked
- **Priority:** P1
- Browser tests, viewport screenshots, authorization tests, build, deployment and rollback documentation.
- **Done when:** release gates pass and operational limits are explicit.

## Platform follow-ups

| ID | Priority | Task | Status |
|---|---:|---|---|
| AX-SEC-001 | P0 | Review demo/live flags, wildcard CORS, simulator access and production defaults | Partly implemented: Cloudflare security review and fail-closed Worker auth exist; final production-origin/flag review and removal of test console remain before production |
| AX-SEC-002 | P0 | Verify Supabase RLS and server-side role/ownership checks | Partly done (2026-12-18: negative role/ownership tests as real roles passed; `profiles` grants fixed in 0007). 2026-12-11: schema applied to project `kxdoqropsbecmzjygwef`; 18 tables with RLS on; security advisor reviewed; `handle_new_user` no longer callable by public roles; `enforce_payment_transition` search_path fixed. Remaining: server-side role tests against the live project; intentional linter notes (`charger_credentials`, `webhook_events` have no policies by design) |
| AX-PAY-001 | P0 | Keep real payments disabled until provider webhook verification, idempotency and reconciliation are implemented | Gateway-neutral backend and sandbox contract/E2E tests implemented; real provider selection, adapter credentials, live migration 0012 and enablement remain blocked on owner/provider approval |
| AX-OCPP-001 | P0 | Verify OCPP 1.6J and 2.0.1 on real hardware or documented test harness | Not started |
| AX-DEP-001 | P1 | Render demo preview deployment and smoke test | Not started (no Render service yet) |
| AX-DEP-002 | P1 | Vercel frontend preview connected to persistent backend | Not started |
| AX-DEP-003 | P1 | Always-on backend readiness, secrets, logs, backup and rollback | Not started |

## Status vocabulary

- **Not started:** no implementation or verification evidence.
- **In progress:** work has started; acceptance criteria remain.
- **Blocked:** missing credential, provider, hardware, decision or external dependency.
- **In review:** implementation submitted; review/checks pending.
- **Done:** all acceptance criteria verified and recorded.
- **Deferred:** explicitly postponed with a reason.
