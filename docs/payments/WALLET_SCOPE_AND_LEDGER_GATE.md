# AChargeX wallet scope and implementation gate

**Status:** Stored-value wallet not implemented. Existing Go Wallet is a payment-method and transaction-history screen.

## What exists today

- Go `/wallet` shows configured payment methods, provider/demo labels, payment holds, captured transactions and refunds.
- Charging uses a bounded per-session amount (PHP 1–1,500), server-side authorization/checkout, charger-confirmed start, and server-authoritative settlement.
- The gateway-neutral payment backbone supports hold-capable and prepaid/no-hold provider patterns, signed webhook verification, idempotency, settlement, unused-prepayment refunds, and admin refunds.
- No persistent customer balance, top-up, wallet debit, wallet transfer, cash-out, or stored-value ledger is implemented.
- Real gateway adapters are not configured. Real payments remain disabled pending provider selection and live migration/secret setup.

## Product decision required before stored value

AChargeX's existing **prepaid per-session checkout** is not the same as a **stored-value wallet**. A stored-value wallet accepts funds before a charging session and carries a redeemable balance across sessions. It can introduce safeguarding, refund, KYC/AML, consumer-protection, e-money/payment-system and accounting obligations depending on the actual business model and provider arrangement in the Philippines.

Do not add a spendable balance or accept top-ups until the owner has obtained Philippine legal/compliance advice and chosen the licensed/regulated payment arrangement. A payment provider's hosted checkout does not by itself establish that AChargeX may issue stored value.

## Safe technical design if approved

If the owner chooses a stored-value wallet and confirms the legal/provider model, implement it as a separate immutable ledger, not as a mutable `profiles.balance` field and not by reusing charging `payment_transactions` as the balance source.

Minimum controls:

1. **Immutable double-entry journal:** every posted transaction has balanced debit/credit entries in integer centavos; posted entries cannot be edited or deleted.
2. **Pending vs posted:** a top-up is not spendable until a verified provider webhook confirms settlement under the provider contract. Browser redirects never credit a wallet.
3. **Atomic reservation/debit:** session authorization reserves wallet funds atomically with an idempotency key; final charger settlement captures actual cost and releases the unused reservation.
4. **No negative balance:** enforce under database transaction/row lock, never only in the browser or Worker.
5. **Reversals only:** refunds, chargebacks and corrections create linked compensating entries; they never rewrite history.
6. **Reconciliation:** every external top-up, payout/refund, chargeback and ledger posting is traceable to a provider reference and reconciliation batch.
7. **Access and privacy:** customer RLS reads own ledger only; all mutations go through narrow SECURITY DEFINER functions with worker-token and caller checks; admin adjustments require reason and audit.
8. **Operational limits:** top-up caps, velocity controls, duplicate webhook handling, provider outage handling, idempotent retries, negative-balance/chargeback policy, and support workflows.
9. **Migration safety:** feature flag off by default; no production enablement until live RLS tests, provider sandbox contract tests, accounting reconciliation, rollback plan and legal sign-off pass.

## Explicit non-goals until approval

- No cash-in or cash-out UI.
- No peer-to-peer transfers.
- No points or loyalty conversion into cash/discount value.
- No browser-trusted balance or payment confirmation.
- No wallet balance seeded from demo payments or test sessions.

## Release gate

The owner must select one path:

- **Path A — per-session prepaid only:** keep the existing payment-method / transaction-history Wallet UI, integrate a real licensed provider through the existing gateway adapter, and do not maintain customer stored value.
- **Path B — stored value:** obtain legal/compliance approval and provider confirmation, then implement the immutable ledger design above as a separately reviewed milestone.

Until the owner chooses and approves Path B, Path A is the safe default and the product must not imply that users hold a stored balance.
