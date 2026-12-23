# Payment provider comparison

**Purpose:** help the maintainer choose a provider (AX-PAY-001).
**Status:** desk research on 2026-12-23. No provider was contacted and nothing was submitted. Prices change; get every figure in writing.

## Recommendation

1. **Start with PayMongo.** It has the lowest specific online QR Ph rate found, one API for QR Ph, GCash, Maya and
   cards, and AChargeX already has an [adapter](PAYMONGO_ADAPTER.md) for it.
2. **Ask Maya Business for a quote** at the same time, to negotiate. A QR Ph rate of 0.8–1.0% is a target; nobody has offered it.
3. **Let customers pay the exact amount they want, and stop charging there.** This matters more than the rate (see "The real cost").
4. **Get legal advice before collecting money for station owners.** It decides between the two settlement models below.

## Providers

Fees are the published or reported rates before any discount. Where a source says VAT is extra, 12% VAT on the fee must be added.

| | PayMongo | Maya Business | Xendit | HitPay |
|---|---|---|---|---|
| QR Ph | 1.34% [1] | 1.60% online, 1.25% in store [5]; another page says "starts at" 1.0% [6] | 1.5%, minimum ₱15, plus ₱11 (reported by a competitor) [8] | 1% or ₱20, whichever is higher [9] |
| GCash | 2.23% [1] | Not checked | 3% + ₱11 (same report) [8] | 2.3% [9] |
| Cards, local | 3.125% + ₱13.39 [1] | 3.50% + ₱10 [6] | Not checked | 3% + ₱15 [9] |
| Setup or monthly fee | None [1] | Not confirmed | Monthly fee per active sub-account (reported) [8] | None [9] |
| QR Ph refund | Yes. The customer must open a link within 3 days [2] | Through the API, set up by a relationship manager [7]; QR Ph not confirmed | Sources conflict; one API page says not supported [10] | Its page says not possible [9] |
| Fee returned on refund | No [3] | Not confirmed | No [11] | Not applicable |
| Payout to a bank | ₱10 by InstaPay or PESONet [4] | Not confirmed | 1%, minimum ₱15 (reported) [8] | Not checked |
| Settlement to AChargeX | About 2–7 days; instant QR Ph quoted at 2.23% | Not confirmed | Not confirmed | Next day, by its own page [9] |
| Sub-merchants | Yes: verified child accounts, custom price [12] | Not confirmed | Yes: xenPlatform, 0.5% of each split (reported) [8] | Not found |
| **Fit** | **Best first choice** | Second quote | Too costly for small payments | Minimum fee and no QR Ph refund rule it out |

## The real cost

AChargeX now takes a prepaid limit and refunds the unused part. The provider charges its fee on the **whole** prepaid amount and does
not return it. Fee as a share of ₱200 actually charged, by QR Ph:

| Provider | Customer pays exactly ₱200 | Customer prepays ₱500, uses ₱200 |
|---|---|---|
| PayMongo, 1.34% | ₱2.68 (1.34%) | ₱6.70 (**3.35%**) |
| Maya, 1.60% | ₱3.20 (1.60%) | ₱8.00 (4.00%) |
| HitPay | ₱20.00 (10.00%) | ₱20.00 (10.00%) |
| Xendit (reported rates) | ₱26.00 (13.00%) | ₱26.00 (13.00%) |
| *Target, 1.0%* | ₱2.00 (1.00%) | ₱5.00 (2.50%) |

With prepayment, even the 1.0% target costs more than today's PayMongo rate with exact payment. Prepayment also leaves most customers
with a refund to claim by hand. **Decision needed:** exact payment. The existing "custom amount" already works this way when the car takes
the full amount; the change is to present it as the normal choice and to suggest smaller amounts.

**Second decision: refunds under ₱1.00.** PayMongo refuses them. A session that stops a few centavos before the limit leaves such an amount.
Today the refund fails and raises an alert that the customer is still owed. AChargeX does not keep the money silently. A rule for these
centavos is needed before launch, after legal advice.

## Collect first, or split automatically

| | Collect first, pay owners in batches | Automatic split by the provider |
|---|---|---|
| Built | Yes, switched off ([settlements](OWNER_SETTLEMENTS.md)) | No |
| Cost for ₱20,000 of sales in one weekly payout | ₱10 per owner (0.05%) with PayMongo | ₱100 at 0.5% (Xendit, reported); PayMongo by quote |
| Owner onboarding | Agreement with AChargeX | Each owner must pass the provider's checks |
| Refund after the owner is paid | AChargeX takes it from the next payout | Depends on the provider |
| **Legal risk** | **Higher.** AChargeX holds money owed to others | Lower if the provider pays owners directly; to be confirmed |

Collect first is far cheaper. But the central bank (BSP) defines merchant acquisition as accepting and processing payments for a merchant
under an agreement, resulting in a transfer of funds to the merchant, and requires a licence for it [13]. That description may cover this
model. Reported requirements include ₱5 million minimum capital [14]. **Do not switch payouts on without a written legal opinion.**

## What could not be checked

Provider websites were read through search results, not directly. Not confirmed: Maya's settlement time, webhooks, QR Ph refunds and
sub-merchants; whether PayMongo's rates include VAT; current Xendit prices from Xendit itself; any discount for volume.

## Sources

1. [PayMongo pricing](https://www.paymongo.com/en/pricing)
2. [PayMongo QR Ph refunds](https://docs.paymongo.com/docs/qrph-refunds)
3. [PayMongo disputes](https://docs.paymongo.com/docs/payment-acceptance-disputes)
4. [PayMongo disbursements](https://docs.paymongo.com/do/docs/money-movement-disbursements); a [PayMongo post](https://www.paymongo.com/blog/instapay-vs-pesonet) says PESONet is now free at most major banks
5. [Maya QR Ph](https://www.maya.ph/business/qr-ph)
6. [Maya pricing](https://www.maya.ph/business/pricing)
7. [Maya developer forum](https://dev-forum.maya.ph/t/maya-refund-for-checkout-and-pay-with-maya-timings/546)
8. [HitPay on Xendit's fees](https://hitpayapp.com/ph/hitpay-vs-xendit) (a competitor); compare [Xendit pricing](https://www.xendit.co/en/pricing/)
9. [HitPay QR Ph](https://hitpayapp.com/ph/qr-ph) and [HitPay payment gateway](https://hitpayapp.com/ph/payment-gateway)
10. [Xendit API reference, archived](https://archive.developers.xendit.co/api-reference/)
11. [Xendit help: QR refunds](https://help.xendit.co/hc/en-us/articles/17209624920345-How-to-refund-a-QR-Code-transaction-using-API)
12. [PayMongo Platforms](https://www.paymongo.com/products/platform) and [linked accounts](https://docs.paymongo.com/docs/account-settings-linked-transactions)
13. [BSP Circular 1198](https://www.bsp.gov.ph/Regulations/Issuances/2024/1198.pdf) and its [FAQ](https://www.bsp.gov.ph/Regulations/Issuances/2024/1198%20-%20FAQ.pdf)
14. [Baker McKenzie on Circular 1198](https://insightplus.bakermckenzie.com/bm/banking-finance_1/philippines-philippine-central-bank-issues-regulatory-framework-for-payment-systems-engaged-in-merchant-payment-acceptance-activities)
