# PayMongo adapter

**Purpose:** what the adapter does, what is still unproven, and how to switch on test mode.
**Status (2026-12-23):** IMPLEMENTED, and TESTED only against a fake. It has never called PayMongo.
Code: `apps/ocpp-worker/src/payments/paymongo.ts`. General rules: [gateway adapters](GATEWAY_ADAPTERS.md).

## What it does

| Step | PayMongo call | Notes |
|---|---|---|
| Checkout | `POST /v1/checkout_sessions` | One method per checkout: `qrph`, `gcash`, `paymaya` or `card`. PayMongo's page shows the QR code |
| Paid | webhook `checkout_session.payment.paid` | `Paymongo-Signature` header, HMAC-SHA256 over `t.body`, ±300 s, `te` for test and `li` for live |
| Webhook lost | `GET /v1/checkout_sessions/{id}` | Every job run, for open checkouts |
| Not paid in 15 minutes | `POST /v1/checkout_sessions/{id}/expire` | PayMongo sessions never expire by themselves |
| Refund | `POST /v1/refunds`, then `GET /v1/refunds/{id}` | `Idempotency-Key` on every write |

Two gateway names keep test and real money apart: `paymongo_test` (DEMO, `sk_test_` key) and `paymongo` (`sk_live_` key, only when
`ENVIRONMENT` is `production`). The Worker refuses to start with a key in the wrong environment.

## The QR Ph refund problem

According to [PayMongo's QR Ph refund page](https://docs.paymongo.com/docs/qrph-refunds), a QR Ph refund returns a link. The customer
must open it **within 3 days** to receive the money, or the refund fails. AChargeX prepays a limit and refunds the unused part, so most
QR Ph sessions would end with a refund to claim. The adapter supports this, but it is a poor experience and the fee is paid on the
whole prepaid amount. An alternative for the maintainer to decide: the customer pays the exact amount they want and charging stops there,
so refunds become the exception. Costs are in the [provider comparison](PROVIDER_COMPARISON.md).

## What the first test-mode run must confirm

The documentation was read through search results, because this environment cannot open PayMongo's site. Where pages
disagreed, the choice is listed here.

| # | Assumption | Why it is uncertain |
|---|---|---|
| 1 | The signature covers `timestamp.body` | PayMongo's Node SDK and setup page say so; two "best practices" pages show the body alone. If wrong, every event gets 401 and nothing starts |
| 2 | A retried webhook carries a new timestamp | Not documented. If not, late retries are refused and the lookup finds the payment instead |
| 3 | Refunds go to `api.paymongo.com` | The QR Ph refund page shows `refunds-api.paymongo.com`; the general page shows `api.paymongo.com` |
| 4 | The refund link is `attributes.transfer_link` | The page shows the field, but its place in the answer was not visible |
| 5 | The retrieve and expire paths under `/v1/checkout_sessions/{id}` | The behaviour is documented; the exact paths were not visible |
| 6 | `fee` on a payment is the full cost, VAT included | Not documented |
| 7 | The metadata set at checkout comes back in the webhook | Documented for checkout sessions |

Also run: pay by QR Ph, GCash and Maya; let one expire; pay in the last seconds; refund in part; let a refund link lapse; block the
webhook and check that the job recovers the payment.

## Switch on test mode

Needs a PayMongo account, and maintainer approval for the live changes (steps 1, 3 and 5).

1. Apply migration 0026 to the test project, before deploying a Worker with this code.
2. In PayMongo, create a **test** webhook to `https://<worker>/api/payments/webhook/paymongo_test` for the event
   `checkout_session.payment.paid` only.
3. `wrangler secret put PAYMONGO_SECRET_KEY` (starts with `sk_test_`) and `wrangler secret put PAYMONGO_WEBHOOK_SECRET`. Never paste keys into chat, code or `VITE_*`.
4. Set `PAYMENT_JOBS` to `"true"` and deploy.
5. `update ocpp_private.payment_gateways set enabled = true where gateway = 'paymongo_test';`
6. Use a `CF-TEST-*` charger.

**Switch off:** `update ocpp_private.payment_gateways set enabled = false where gateway = 'paymongo_test';` Leave the secrets and jobs on
until open payments and refunds are finished.
