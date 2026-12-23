# First physical charger pilot: acceptance checklist and runbook (Cloudflare OCPP 1.6J)

Nothing in this file has been physically verified yet. No real charger has connected to the Cloudflare endpoint.
Status labels: Implemented / Unit-tested / Integration-tested / Live-tested / Physically verified / Production-approved / Blocked.

## OCPP 1.6J support on the Cloudflare endpoint

| Direction | Action | Status |
|---|---|---|
| Charger → CSMS | BootNotification, Heartbeat, StatusNotification | Live-tested (`/test`, CF-TEST-001) |
| Charger → CSMS | Authorize, StartTransaction, MeterValues, StopTransaction | Integration-tested (SQL and workerd); Live-tested via the `/sim` simulator only if the maintainer's DEMO run succeeded (pending) |
| Charger → CSMS | DataTransfer | answers `UnknownVendorId` |
| Charger → CSMS | DiagnosticsStatusNotification, FirmwareStatusNotification | acknowledged, not stored |
| Charger → CSMS | anything else | CALLERROR `NotImplemented` (never a fake success) |
| CSMS → Charger | RemoteStartTransaction | Integration-tested; durable correlation; 90 s wait for StartTransaction, then the session fails and the hold is voided |
| CSMS → Charger | RemoteStopTransaction | Integration-tested; 30 s expiry; queued for up to 24 h if the charger is offline and sent on its next frame |
| CSMS → Charger | Reset, UnlockConnector, GetConfiguration, ChangeConfiguration | Integration-tested (`commands16.ts`, durable `remote_commands` rows, Control, admin-only for Reset/Unlock/ChangeConfiguration; real-stack E2E) |
| CSMS → Charger | ChangeAvailability (Operative / Inoperative) | Integration-tested (0021 Control, 0022 owners for their own chargers; Accepted / Scheduled / Rejected) |
| CSMS → Charger | ReserveNow, CancelReservation | Integration-tested (0015; DO alarm expiry) |
| CSMS → Charger | TriggerMessage, ClearCache, SendLocalList, firmware, diagnostics | Not implemented on Cloudflare |
| Any | Security Profile 2/3 (TLS client certs), SmartCharging | Not implemented |
| — | OCPP 2.0.1 on Cloudflare | Not started (planned after 1.6 is physically verified; the Node CSMS supports 2.0.1) |

## Hardware acceptance checklist

Do these with one charger, the owner on site, and the DEMO payment provider. Record each result under AX-OCPP-002 in TASK.md.

1. [ ] The charger supports OCPP 1.6J over **WSS** with Basic auth (Security Profile 1), and its firmware version is recorded.
2. [ ] The station is created and **approved**, and the charger is registered with identity `<ID>`. The generated password is entered on the charger.
3. [ ] The charger's central-system URL is set to `wss://achargex-ocpp.achargex.workers.dev/ocpp/<ID>` (test endpoint) or the approved production URL.
4. [ ] Connects with HTTP 101 and subprotocol `ocpp1.6`. A wrong password is refused with 401 (try once on purpose).
5. [ ] BootNotification Accepted. Heartbeat at 60 s. `chargers.connected = true` and `last_heartbeat_at` is moving.
6. [ ] StatusNotification for every connector; the connector rows show `Available`.
7. [ ] Unplug the network cable for 4 minutes: the charger goes offline (stale alarm, close 4003) and its connectors show Offline. Reconnect: it boots and its status is restored.
8. [ ] App start (DEMO, small limit such as PHP 20): RemoteStart is Accepted, StartTransaction gets an integer id, and the session is `charging`.
9. [ ] MeterValues arrive (`Energy.Active.Import.Register`, Wh) and the app's energy and cost move. Compare with the charger display.
10. [ ] Stop from the app: RemoteStop Accepted, StopTransaction received, receipt shows the energy, the cost (energy × tariff) and the label "DEMO RECEIPT".
11. [ ] Limit stop: a second session stops itself at the limit (one RemoteStop, no overshoot beyond one meter interval).
12. [ ] Stop at the car or charger (unplug or local stop): StopTransaction settles the session the same way.
13. [ ] Power-cycle the charger during a session: on reconnect the transaction is either resumed or stopped and settled; no session is stuck in `charging`.
14. [ ] Start with the charger offline: the app shows "Charger is offline" and no hold is left.
15. [ ] Deploy a new Worker version during an idle connection: the charger reconnects by itself within its retry interval.
16. [ ] Watch the Worker logs (observability) for errors, and check Cloudflare usage for the day.

## Preflight (read-only, run before the visit)

1. `supabase/tests/pilot_preflight.sql` in the Supabase SQL editor of the target project: every FAIL must be cleared.
2. `npx tsx scripts/verify-worker-routes.mts https://achargex-ocpp.achargex.workers.dev https://migration-cloudflare.achargex.pages.dev`: all PASS.
3. `GET https://achargex-ocpp.achargex.workers.dev/health` → `supabaseConfigured: true`, `registry: lookup_token`.

Live test project, 2026-12-19 ~09:00 UTC:

| Status | Check | Detail |
|---|---|---|
| PASS | schema (reconciliation, availability), Worker registry token | |
| **FAIL** | an admin account exists | only 1 profile, role `driver` |
| **FAIL** | an approved owner exists | 0 |
| **FAIL** | an approved station with a real charger | 0 (only `CF-TEST-001` on a draft station) |
| WARN | `allow_demo_on_live` | ON — pilot sessions are free |
| PASS | gateways (none; DEMO covers the pilot), stuck sessions 0, open critical alerts 0, outbox empty | |

To clear the FAILs (maintainer, in this order): sign up the first staff account in the app, then in the SQL editor
(the same two writes `public.set_user_role` makes; that function needs an existing super admin, so the first one is
set by hand, later roles through it):

```sql
update public.profiles set role = 'super_admin', updated_at = now() where id = (select id from auth.users where email = '<email>');
update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"super_admin"}' where email = '<email>';
insert into public.audit_logs (actor_id, actor_role, action, target, detail)
  select 'maintainer-sql', 'super_admin', 'role.set', id::text, 'super_admin (bootstrap)' from auth.users where email = '<email>';
```

Then sign out and in again (the role is read from the new session token). The owner signs up and applies in Network; the admin approves in
Control. The owner adds the station and charger (password shown once); the admin approves the station.

## Exact steps for the first pilot

1. **Owner approvals needed first:** physical charger on site; approval to point it at the test endpoint; the DEMO flag for a live charger (`allow_demo_on_live`) — **already on** on the live test project since 2026-12-19 (DEMO-labelled, no money moves; Control reconciliation lists these sessions as `demo_on_live_charger` once 0025 is applied).
2. Create the station and charger in the app (Network → add station). An admin approves it in Control. Copy the charger password, which is shown once.
3. On the charger's web or installer UI set the OCPP 1.6J URL (step 3 above), the identity and the password. Use 60 s heartbeat and 60 s meter interval, with measurand `Energy.Active.Import.Register`.
4. Set the Pages preview variable `VITE_CHARGING_API_URL=https://achargex-ocpp.achargex.workers.dev` (Cloudflare Pages → achargex → Settings → Environment variables → Preview) and rebuild the preview.
5. Run the checklist above on `https://migration-cloudflare.achargex.pages.dev`.
6. Check the database after each session:
   `select id, state, energy_wh, cost_php, discount_php, stop_reason from public.charging_sessions order by created_at desc limit 5;`
   `select id, provider, state, hold_amount, captured_amount, is_demo from public.payment_transactions order by created_at desc limit 5;`
   (The columns are `state`, `hold_amount` and `captured_amount`; an earlier version of this file named columns that do not exist.)
7. If anything goes wrong, use the rollback below. The Node CSMS remains available as the charger's alternative URL.

## Rollback

- **Charger:** set its central-system URL back to the Node CSMS (`wss://<node-host>/ocpp/<ID>`).
- **Web:** clear `VITE_CHARGING_API_URL` and rebuild. All customer calls then go to `VITE_API_URL` (Node) again.
- **Worker:** Cloudflare dashboard → Workers → achargex-ocpp → Deployments → roll back to the previous version. Alternatively set `CUSTOMER_API=false`: `/api` then returns 404.
- **Emergency stop of Worker DB access:** `delete from ocpp_private.worker_tokens where name = 'cloudflare-ocpp';`. The Worker then fails closed with 503.

## Before production (not done; needs approval)

- `OCPP_TEST_CONSOLE=false`. Remove `http://localhost:5173` and the preview origin from `ALLOWED_ORIGINS`.
- `delete from public.stations where id = 'st-cf-test-001';` and `delete from ocpp_private.test_settings;`
- Enable leaked-password protection in Supabase Auth.
- Real payment provider (AX-PAY-001): the gateway-neutral backbone (checkout, signed webhooks, idempotency, settlement, refunds, reconciliation) is built and tested with a sandbox gateway only (M7, `docs/payments/GATEWAY_ADAPTERS.md`). Still open: the owner's choice of gateway, its adapter and credentials and enabling the gateway (0012 is live on the test project). Until then real providers are refused, not faked.
- Custom domain and route (DNS change): owner approval.

## Cost and free-tier estimate (Cloudflare docs, 2026-12-18)

Free plan limits: Workers 100,000 requests/day; Durable Objects 100,000 requests/day and 13,000 GB-s/day.
Incoming WebSocket messages are billed 20:1. Hibernated idle sockets cost no duration. Alarms count as requests.

| Per charger per day | Count | Billed DO requests |
|---|---|---|
| Heartbeats (60 s) | 1,440 | 72 |
| MeterValues (60 s, 8 h charging) + status | ~500 | 25 |
| Stale-check alarms (~every 180 s) | ~480 | 480 |
| **Total** | | **~580** |

Customer app: the live-session screen polls every 5 s, which is about 720 Worker requests per hour per open screen.

| Chargers | DO requests/day | Worker requests/day (8 h of charging each, app open) | Fits free plan? |
|---|---|---|---|
| 1 | ~600 | ~6,000 | yes |
| 5 | ~3,000 | ~29,000 | yes |
| 10 | ~6,000 | ~58,000 | yes, but over half the Worker quota. Use the Workers Paid plan ($5/month) for a public pilot, or slow the polling |

These are estimates, not measurements. Measure real usage on the dashboard during the pilot. If a quota is reached, Cloudflare refuses requests and chargers drop, so stop onboarding before that happens.
