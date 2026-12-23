# Payment provider application pack

**Purpose:** everything prepared for applying to PayMongo and Maya Business. Text in [brackets] must be filled in by the maintainer.
**Status:** draft, 2026-12-23. Nothing has been submitted, accepted or signed. Not legal or tax advice.

Provider choice and prices: [comparison](PROVIDER_COMPARISON.md).

## 1. What only the maintainer can provide

| Needed | Why | Prepared |
|---|---|---|
| Registered business: DTI (sole proprietor) or SEC (corporation) | Both providers require it | Checklist, section 2 |
| BIR Certificate of Registration (Form 2303) | Both providers list it | — |
| Business bank account in the registered name | Provider payouts | — |
| Government ID and identity check of the owner or signatory | Provider's own checks | — |
| Authority to sign (Secretary's Certificate or special power of attorney) if someone else applies | Provider's own checks | — |
| Support email, phone and business address | Shown to customers and the provider | Placeholders below |
| Terms, refund policy and privacy notice in force | Providers review the website | Drafts exist; need legal review (AX-OPS-006) |
| Legal opinion on collecting for station owners | BSP Circular 1198 | Questions, section 6 |
| Acceptance of the provider's contract | Maintainer only | — |

**PayMongo warning:** its documentation says a new account starts as Individual and must be upgraded to a registered business within 30
days, or it is disabled. Register the business first.

## 2. Document checklist

| Document | Sole proprietor | Corporation | Source |
|---|---|---|---|
| DTI Business Name Certificate | ☐ | — | [PayMongo](https://docs.paymongo.com/docs/account-settings-philippine-entities), [Maya](https://negosyo.paymaya.com/be-an-agent) |
| SEC Certificate of Incorporation, Articles and By-Laws | — | ☐ | PayMongo, Maya |
| Latest General Information Sheet | — | ☐ | PayMongo, Maya |
| Beneficial Ownership Declaration | — | ☐ | PayMongo |
| BIR Form 2303 | ☐ | ☐ | PayMongo, Maya |
| Government ID of the owner or signatory | ☐ | ☐ | PayMongo, Maya |
| Mayor's or business permit | ☐ | ☐ | Listed by Maya; not seen in PayMongo's list |
| Secretary's Certificate or board resolution | — | ☐ | Reported for PayMongo; older Maya page |
| Financial statements | — | ☐ | Maya pages, some several years old |
| Bank account proof | ☐ | ☐ | Payout account |

Maya's lists come from older pages for related products. Ask Maya for its current list.

## 3. Business description

**Short:** AChargeX is a Philippine electric-vehicle charging platform. Drivers find a charger, pay for a charging session, and get a
receipt. Station owners manage their chargers and see their sales.

**Long:** AChargeX connects EV drivers with charging stations. A driver scans a QR code on the charger or picks a station in the app,
chooses an amount up to ₱1,500, and pays by QR Ph, GCash, Maya or card. Charging starts only after the payment is confirmed. The charger
measures the energy delivered, the final price comes from those readings, and unused money is refunded. AChargeX keeps a commission.
AChargeX does not offer a stored-value wallet, credit or cash-out.

| Question | Answer |
|---|---|
| Legal name; trade name | [registered name]; AChargeX |
| Industry | Electric-vehicle charging services |
| Stage | Before launch. No real payment has been taken and no real charger is connected yet |
| Website | [production address]. Current preview: `https://wachenanggo.github.io/AChargeX-/` |
| Customers | EV drivers in the Philippines |
| Payment size | ₱1 to ₱1,500 per session. Expected average: [estimate] |
| Expected monthly volume | [honest estimate for months 1, 6 and 12] |
| Delivery | Immediate: charging starts within minutes of payment |
| Refunds | Automatic for unused money; by an administrator for service problems |
| Recurring payments | None |
| Card data | Never handled or stored; the provider's page takes the payment |
| Contact | [support email], [phone], [address] |

Do not overstate volume or claim station partners that are not signed.

## 4. PayMongo application

- **Apply for:** a registered business account; QR Ph, GCash, Maya and cards through hosted Checkout; webhooks; refunds; transfers.
- **Also ask about:** PayMongo Platforms, for station owners as verified child accounts.
- **Technical answer:** server-side API calls from a Cloudflare Worker; signed webhooks checked on every call; one idempotency key per
  payment and refund; keys kept as server secrets; separate test and live modes.
- **After approval:** follow the test-mode steps in [PAYMONGO_ADAPTER.md](PAYMONGO_ADAPTER.md) before any live key is created.

## 5. Maya Business application

- **Apply for:** online QR Ph and Maya Checkout with API and webhook access, not only a printed QR code.
- **Ask first:** test access. Its [developer page](https://developers.maya.ph/reference/getting-started-in-maya-checkout-maya-business-manager) says there is no sandbox sign-up in Maya Business Manager.
- **Built so far:** no Maya adapter. One is worth writing only if the quote beats PayMongo.

## 6. Philippine business and compliance checklist

These are questions for a lawyer and an accountant. AChargeX does not claim to comply with any of them today.

| Topic | What was found | Question for the professional |
|---|---|---|
| Collecting for owners | [BSP Circular 1198](https://www.bsp.gov.ph/Regulations/Issuances/2024/1198.pdf) requires a licence for merchant acquisition; banks and e-money issuers need no separate one | Does collect-first need it? Would a licensed provider paying owners directly avoid it? Does AChargeX need to register as an operator of payment systems? |
| Charging stations | The EVIDA law (RA 11697) requires DOE accreditation of those who sell, build, own or operate charging stations for a fee, as summarised in [this review](https://hartechsolutions.com/knowledge-center/white-paper-the-state-of-ev-charging-infrastructure-in-the-philippines) | Is the platform covered, or only the station owner? Should AChargeX check each owner's accreditation before listing? |
| Charging prices | [DOE circular DC2023-05-0010](https://legacy.doe.gov.ph/sites/default/files/pdf/issuances/dc2023-05-0010.pdf) sets rules for itemised charging fees | Must the receipt show energy, service and platform fees separately? |
| Withholding tax | [RR 16-2023](https://insightplus.bakermckenzie.com/bm/tax/philippines-bureau-of-internal-revenue-issues-regulations-on-withholding-tax-on-remittances-by-online-platforms-to-online-sellersmerchants): 1% on half of gross remittances by e-marketplace operators to sellers | Is AChargeX an e-marketplace operator? The ledger does not calculate this yet |
| VAT and invoices | Not researched | Who issues the official invoice to the driver, AChargeX or the owner? On the full price or the commission? |
| Personal data | Draft privacy notice exists | Registration with the National Privacy Commission, data protection officer, provider contracts, data stored abroad |
| Consumer refunds | Refund rules are built | Are the refund and no-claim rules fair and lawful? |
| Vouchers | One use, no cash value | Do discount vouchers need a sales-promotion permit? |

## 7. Questions about marketplaces and settlement

Ask every provider:

1. May AChargeX collect for station owners on one merchant account? Under whose licence?
2. Can owners be sub-merchants? What must each submit, how long does it take, and what does it cost per month?
3. Can each payment be split automatically, with a commission in percent or pesos? What is the fee?
4. After a split, who pays for a refund or a chargeback?
5. What is the QR Ph rate for online payments at our volume, with and without VAT? At what volume is 1.0% or 0.8% possible?
6. Is there a minimum fee per payment? Many sessions are ₱100–₱300.
7. Is the fee returned on a full or partial refund?
8. Can a QR Ph refund go back without the customer opening a link?
9. When does the money reach our bank, for each method? Is there a reserve or a holding period?
10. What do payouts to other banks cost, and can they be made by API?
11. How are webhooks signed and retried? Is there a full test mode, including refunds?
12. What are the limits per payment, day and month?
