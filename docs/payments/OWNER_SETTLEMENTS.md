# Owner settlements

**Purpose:** how AChargeX records what it owes station owners, and how a payout is made.
**Status (2026-12-23):** IMPLEMENTED and TESTED (migration 0027, not live). Payouts are switched off. No owner has terms.

This is not a customer wallet and holds no customer balance ([wallet scope](WALLET_SCOPE_AND_LEDGER_GATE.md)).

## How it works

1. A customer pays AChargeX through the payment provider ("collect first").
2. When the session ends and the payment settles, the payment job writes the sale to the owner's ledger.
3. After the hold period, the sale becomes available.
4. An admin makes payout drafts. A **different** admin approves; if the balance fell since, the draft must be cancelled and made again (0030). Someone makes the bank transfer by hand and records its reference.

AChargeX never sends money by itself.

| Ledger line | Amount |
|---|---|
| Charging sale, reservation fee | + what the customer paid after unused money was returned |
| Voucher | + the discount, because AChargeX pays for vouchers |
| Commission | − the agreed % of sale plus voucher |
| Payment provider fee | − the fee the provider reported, if the owner pays it |
| Refund | − the refund, at once; the commission on it comes back |
| Payout | − when the draft is made; + if it is cancelled or returned by the bank |
| Adjustment | ± by an admin, with a reason the owner can read |

**Example:** ₱500 prepaid, ₱200 used, 10% commission, provider fee 1.34% of ₱500 = ₱6.70, paid by the owner.
The owner gets 200 − 20 − 6.70 = **₱173.30**.

## Rules the database enforces

- The ledger cannot be changed or deleted. Mistakes are fixed with an adjustment.
- There is no default commission. Sales of an owner without terms are not posted; Control shows how many are waiting.
- New terms apply to sales posted afterwards.
- DEMO and test sales are kept apart and can never be paid out.
- One open payout per owner, and one bank reference per payout.
- Full account numbers are refused; only a label with up to 4 digits is stored.
- An owner who is owed money, owes money or has an open payout cannot be deleted.

## Decisions for the maintainer

| Decision | Current setting |
|---|---|
| Commission %, for each owner | None |
| Who pays the provider's fee | Chosen for each owner |
| Hold period and minimum payout | The form suggests 7 days and ₱500 |
| Second approver | Required. With a single admin, no payout can be approved |

## Before switching payouts on

1. Legal advice that AChargeX may collect money for owners, or a licensed provider doing it instead
   (Bangko Sentral ng Pilipinas (BSP) Circular 1198; AX-OPS-006).
2. A signed owner agreement with the commission, fee, hold and refund terms.
3. Tax advice on VAT, official invoices and withholding on remittances.
4. Then, with maintainer approval: `update ocpp_private.billing_settings set payouts_enabled = true;`

**Known limits:** a sale is credited to whoever owns the station when it is posted, so settle before transferring a station.
Withholding tax is not calculated. Posting covers gateway payments only.
