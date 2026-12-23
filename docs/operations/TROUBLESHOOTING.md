# AChargeX operator troubleshooting guide

For AChargeX staff using **Control** and, when needed, the Supabase SQL editor (read-only queries
unless a step says otherwise). Table and function names match `supabase/migrations/`. Worker logs:
Cloudflare dashboard → Workers → `achargex-ocpp` → Logs (observability is on).

Golden rules: never edit `payment_transactions`, `refunds` or `charging_sessions` money columns by
hand; use the admin refund in Control. Never assume a remote command worked until its status is
`Accepted`. Physical safety issues go to the site owner and emergency services first.

## 1. Charger offline

Symptom: Find shows the charger offline; Control → Chargers shows it disconnected; an alert may exist.

```sql
select ocpp_identity, connected, last_heartbeat_at, commissioned from public.chargers where ocpp_identity = 'CP-ID';
select at, severity, message from public.alerts where charger_identity = 'CP-ID' order by at desc limit 10;
```
- `last_heartbeat_at` old and `connected = false`: the charger lost its WebSocket. The charger DO
  marks it stale after missed heartbeats (interval 60 s). Ask the owner to check power, network and
  the configured URL (`wss://<worker>/ocpp/CP-ID`).
- Worker logs show HTTP 401 for the identity: wrong password → rotate it in Network (one-time display)
  and enter it on the charger. Repeated failures are throttled in the charger DO.
- 404 "unknown charger": the identity is not registered or has a typo (identities are case-sensitive).
  Control → Overview → **Unregistered chargers** lists what was tried in the last 7 days. Anyone can put a name there, so treat it as a hint.
- Connected but misbehaving: Control → the charger → **OCPP message log** shows its last 100 messages without heartbeats.
- Subprotocol refused: the charger must offer `ocpp1.6` (OCPP 2.0.1 runs on the Node CSMS only).

## 2. Failed authorization

```sql
select id, state, error, id_tag, created_at from public.charging_sessions where user_id = '<user>' order by created_at desc limit 5;
select tag, status, admin_blocked_at, admin_block_reason from public.id_tags where tag = '<TAG>';
```
- App start: a session must have a paid hold before RemoteStart (`authorizing` → paid webhook →
  `authorized`). Stuck in `authorizing` = payment not confirmed; see §7.
- RFID: a card alone on a live charger is `Invalid` by design. The driver must choose "Tap my card"
  in the app first (5-minute window). `Blocked`/`Expired` come from `id_tags.status`.

## 3. Charging session stuck

States that should not last: `starting` (> 90 s), `stopping` (> a few minutes), `charging` with no meter updates.

```sql
select id, state, charger_identity, started_at, energy_wh, cost_php, limit_php, error from public.charging_sessions
 where state in ('starting','charging','stopping') order by created_at;
select id, command, status, detail, created_at, completed_at from public.remote_commands where charger_identity = 'CP-ID' order by created_at desc limit 10;
```
- `starting` too long: the DO waits 90 s for StartTransaction, then calls `ocpp_worker_start_failed`
  (session failed, hold released). If that call was lost, the payment job does the same after 5 minutes (0030, only while
  `PAYMENT_JOBS` is on). If it still stays, the charger is probably offline → §1.
- `stopping`: the RemoteStop is queued in the DO for 24 h if the charger is offline and sent on reconnect.
  The session settles when the charger sends StopTransaction (with its meter value).
- Use Control → session → Stop. Watch the command row: `Accepted` / `Rejected` / `timeout` / `offline`.

## 4. Incorrect meter reading

```sql
select meter_start_wh, meter_stop_wh, energy_wh, cost_php, price_per_kwh from public.charging_sessions where id = '<session>';
select at, energy_wh, power_w, soc from public.meter_values where session_id = '<session>' order by at;
```
- Cost = energy × price, capped at the prepaid limit; capture never exceeds the hold.
- Energy is computed in SQL from the charger's own register: `meter value − meter_start_wh`, clamped
  at 0 (a reading below the start never produces negative energy). Implausible readings raise a
  warning alert (migration 0019, once per session and kind): `meter_backwards`, `meter_jump` (more than
  1.25 × the connector's rated power between readings) and `charger_clock_ahead` (timestamp > 5 min in
  the future: fix the charger's clock/NTP). Billing is never changed by these checks:
  `select * from ocpp_private.meter_anomalies where session_id = '<session>';` If the customer was overcharged, issue an admin refund (Control →
  Payments → Refund, reason required, idempotent) and log an incident.

## 5. Failed remote stop

`remote_commands.status`: `timeout` (no answer), `Rejected` (charger refused), `offline`, `dispatch_failed`.
- `offline`: the stop is queued; it is sent when the charger reconnects. The spending limit also stops
  charging at the charger via the DO.
- `Rejected`/`timeout`: retry once from Control. If still failing, ask the owner to stop at the unit
  (or emergency stop). The session settles from the charger's StopTransaction; never close it by hand.

## 6. Wallet / deduction discrepancy

There is no stored-value wallet: each session has its own prepaid hold (`payment_transactions`).
Control → Payments → Reconciliation lists problems by kind:

| Kind | Meaning | Action |
|---|---|---|
| `completed_not_captured` | session done, no capture yet | wait for the settlement job (< 1 h); then check §7 |
| `capture_differs_from_cost` | captured ≠ session cost | refund the difference if over-captured; incident |
| `failed_session_hold_not_voided` | failed session still holds money | check the gateway; void via settlement retry |
| `settlement_retrying` | gateway settlement failing, retrying with backoff | check gateway status / credentials |
| `refund_failed` | refund rejected by the gateway | check reason; retry or handle with the gateway |
| `paid_after_failure` / `payment_review` | the customer paid a different amount or currency than expected | return it in the gateway's own dashboard; AChargeX cannot refund it. The right amount paid late is returned automatically (0028) |
| `checkout_pending_expired` | checkout never paid | informational |

## 7. Payment webhook failure

```sql
select provider, event_id, signature_valid, received_at, processed_at from public.webhook_events order by received_at desc limit 20;
select id, state, gateway, checkout_expires_at, settle_attempts, settle_error from public.payment_transactions where session_id = '<session>';
```
- Worker answers 401 to an unsigned/expired signature (nothing written) and 503 when the database is
  down (the gateway retries). Duplicates are ignored (deduplicated by event id).
- No webhook at all: check the gateway dashboard's delivery log and the webhook URL
  `https://<worker>/api/payments/webhook/<gateway>`. Unpaid checkouts expire after 15 min (sweep job).
- Jobs not running: `PAYMENT_JOBS` must be `true` and the cron registered (`*/5`).

## 8. Notifications not arriving

```sql
select event, status, attempts, last_error, created_at from public.notifications where user_id = '<user>' order by created_at desc limit 10;
```
`skipped` = the user turned email off. `failed` with a 4xx = bad address or sender (no retry).
See `docs/deployment/CLOUDFLARE_WORKERS.md` → Notifications.

## Incident record

For anything affecting money or safety: open an incident note with time (Asia/Manila), charger,
session/payment ids, what was seen, what was done, and the audit-log entries
(`select * from public.audit_logs where target = '<id>' order by at`).
