# Payment gateway adapters (M7)

Status (2026-12-18): the payment backbone is built and tested with a **sandbox gateway
only**. No real gateway is chosen, no credentials exist, and no real money can move.
Migration `0012_cf_payments.sql` is live on the test Supabase project since 2026-12-19; no
gateway (sandbox included) is enabled on any live database.

## How a gateway payment works

1. `POST /api/sessions` with a gateway method (gcash, maya, card, qrph). `cf_session_create`
   picks an enabled gateway in `ocpp_private.payment_gateways`. Test chargers (`CF-TEST-*`)
   may use only `mode = 'sandbox'`. Live chargers may use only `mode = 'live'`, unless the
   DEMO pilot switch (`billing_settings.allow_demo_on_live`) is on. The session is
   `authorizing`, the payment is `pending`, and the checkout expires in 15 minutes.
   **No RemoteStart is sent.**
2. The Worker calls the adapter's `createCheckout` and stores the reference and URL with
   `ocpp_worker_payment_attach`. The app redirects the driver to the checkout URL.
3. The gateway calls `POST /api/payments/webhook/<gateway>`. The Worker checks the size
   (64 KiB maximum), calls `verifyWebhook`, then calls `ocpp_worker_payment_event`. An unsigned
   or forged request gets 401 and writes nothing to the database. A paid event with the right
   amount authorizes the payment and moves the session to `starting`. Only then does the
   Worker send RemoteStartTransaction. The command stays pending until the charger answers.
4. When the session ends, `on_session_end` records what to keep: the cost (never more than
   the hold) for a completed session, or 0 otherwise. The cron job (`*/5 * * * *`, only when
   `PAYMENT_JOBS=true`) calls `settle`. For gateways with holds, settle captures or voids the
   hold. For prepaid gateways, settle confirms the payment and the database queues the unused
   amount as a refund (`unused_prepayment`). Failed settlements retry with backoff (2^n
   minutes, capped at 6 h) up to 10 times, then raise an alert and appear in reconciliation.
5. Refunds are queued by the database (unused prepayments and admin refunds through
   `cf_admin_refund`) and sent by the job with `refund`. Every refund has a stable
   idempotency key.

The database owns every money rule: limits from ₱1 to ₱1,500, capture ≤ hold, amount and
currency checks, duplicate events, late payments (after cancel or expiry: returned in full,
no start), and payment after failure (flagged for review). The adapter only talks to the
gateway.

## What an adapter must implement

`apps/ocpp-worker/src/payments/gateway.ts`, interface `PaymentGateway`:

| Method | Must do | Must not do |
|---|---|---|
| `name` | Equal the `payment_gateways.gateway` row (`^[a-z][a-z0-9_]{1,31}$`). | — |
| `createCheckout(req)` | Create one checkout for `amountCentavos` PHP that expires no later than `req.expiresAt`. Send the customer back to `req.returnUrl`. Return a unique `providerRef` (`[A-Za-z0-9_:.-]{4,128}`) and an http(s) `checkoutUrl` (≤ 1000 chars). | Start a charge, store anything, or log the URL with tokens. |
| `verifyWebhook(rawBody, headers)` | Verify the gateway's signature over the **exact raw body**, in constant time, with a timestamp tolerance (`verifyHmacSignature` in `hmac.ts` gives ±300 s for HMAC-SHA256 schemes). Map the event to `paid` / `failed` / `expired` / `other`, with the gateway's event id, reference, amount in centavos and currency. | Throw on bad input (return `null`), trust unsigned fields, or keep the raw body. |
| `settle(req)` | Holds: capture `amountCentavos` (≤ hold) or void when it is 0. Prepaid: confirm only. Repeating the call with the same `idempotencyKey` must not move money twice. Return `{ ok: false, detail }` on failure. | Decide amounts. They come from the database. |
| `refund(req)` | Refund `amountCentavos` against `providerRef`, idempotent on `idempotencyKey`. | Refund more than requested. |

Rules for every adapter:

- Stateless: no Maps, timers or module globals. Stay within the Free-plan CPU budget
  (10 ms per request; network time does not count).
- Secrets come from Worker secrets (`wrangler secret put`). Never put them in `VITE_*`,
  in the browser, in logs or in the database. Card data never reaches AChargeX.
- Money is in integer centavos (`toCentavos` / `fromCentavos`). Never use floating-point pesos.
- Register the adapter in `gatewayAdapter()` (`src/payments/index.ts`). Add a
  `payment_gateways` row through a new migration (`0012+`) with `enabled = false`.
  Enabling a gateway on a live database is the owner's decision.

## Contract tests

`apps/ocpp-worker/test/payments/contract.ts` exports `gatewayContract(name, fixture)`. A new
adapter's test supplies a fixture that signs events exactly as the gateway documents them
(secret, header, message format), then calls `gatewayContract`. The contract checks:
unique references and valid checkout URLs; signed events are accepted and mapped; tampered
bodies, wrong secrets and missing headers are rejected; timestamps outside ±300 s are
rejected; garbage input never throws; settle and refund give the same answer when repeated
with the same key. A real adapter also needs its own test that a gateway failure comes back
as `{ ok: false }` (the sandbox never fails, so the contract cannot check this). The sandbox gateway
passes the contract (`test/payments.test.ts`).

## The sandbox gateway

`src/payments/sandbox.ts`. It is available only when `ENVIRONMENT=development` and
`PAYMENT_SANDBOX_SECRET` is at least 32 characters. `checkConfig` refuses that secret
when `ENVIRONMENT=production`. The hosted page `/pay/sandbox/:ref` is labelled DEMO and has
signed parameters (amount, expiry, session, return URL). Its Pay and Fail buttons deliver a
signed webhook through the same verification path as a real gateway, then return to the app
with a 303. The page's CSP allows form submission only to itself and the validated app
origin.

## Evidence

- `supabase/tests/payments_test.sql`: 117 checks (all paths, role gates), rolled back.
- `apps/ocpp-worker/test/payments.test.ts` (HMAC, centavos, sandbox availability, contract)
  and `test/registry/payments.test.ts` (webhook → RemoteStart, refusals, jobs, refund route).
- `scripts/e2e/control-integration.sh`: real Postgres + PostgREST + Worker + scripted charger
  (API flow), and with `WEB_E2E=1` the browser flow: pay → charge → stop → settled → receipt.

## Wallet scope

The Go `/wallet` screen currently displays payment methods, session holds, captured payments and refunds; it is not a stored-value balance. A stored-value ledger is intentionally gated on the decision and controls in `docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md`. Do not implement top-ups or expose a spendable balance until that gate is approved.

## Waiting for the owner

- Which real gateway to use (for example PayMongo, Xendit, Maya Business or DragonPay) and
  its credentials. Each needs an adapter, a fixture for the contract tests, and a disabled
  `payment_gateways` row.
- Applying 0012 to the live database, and enabling any gateway there (sandbox included).
