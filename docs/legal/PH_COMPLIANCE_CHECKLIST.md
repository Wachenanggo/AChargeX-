# Philippine legal, tax and payment checklist (for professional review)

> Status: **not reviewed by a lawyer or accountant.** This is a list of obligations the team
> believes may apply, with what the software does today. It is not legal advice and AChargeX
> does **not** claim compliance with any item. Each row needs a named reviewer and a decision.

| Area | Likely obligation (to confirm) | What the software does today | Needs |
|---|---|---|---|
| Data privacy | Data Privacy Act of 2012 (RA 10173), IRR, NPC circulars: privacy notice, lawful basis, DPO, registration of processing systems where required, breach notification (72 h to NPC), data-subject rights | Draft notice at `/privacy` (banner: not in force); RLS isolates users/owners; audit log; email opt-out; owners don't see driver identity | Lawyer review of notice; appoint DPO; NPC registration decision; retention schedule; breach runbook; DPAs with Supabase, Cloudflare, payment and email providers |
| Cross-border transfer | Data hosted outside PH (Supabase region, Cloudflare) | Not documented per provider | Confirm regions; transfer safeguards in provider agreements |
| Terms / consumer | Consumer Act (RA 7394), Internet Transactions Act (RA 11967): clear prices, receipts, complaint handling, merchant info | Draft `/terms`; price per kWh shown before start; prepaid limit; receipts with Manila time | Lawyer review; business name, address and registration on receipts and site |
| Tax | BIR: registration, official receipts/invoices (EOPT Act, RA 11976), VAT treatment of charging and platform fees, withholding on owner payouts | App receipts are **not** BIR invoices | Accountant: invoicing model (who issues: owner or AChargeX), VAT, CAS/e-invoicing, payout withholding |
| Payments / stored value | BSP rules on e-money/stored value if a wallet balance is held; gateway KYC/merchant terms | No stored balance; per-session checkout through a gateway (none live) | Keep wallet gated (`docs/payments/WALLET_SCOPE_AND_LEDGER_GATE.md`); gateway merchant onboarding |
| EV charging | EVIDA (RA 11697) and DOE rules on EV charging stations (registration, standards, pricing disclosure); ERC position on resale of electricity | Owner onboarding collects station data; no DOE/ERC fields | Lawyer/DOE consultation; add required registration fields to onboarding |
| Business | SEC/DTI registration, LGU permits for stations, owner verification | Owner application + admin approval; document upload | Define required owner documents; verification procedure |
| Email marketing | Consent for non-service email | Only service emails exist | Keep marketing off until consent flow exists |

Owner of this list: the maintainer. Update the "What the software does today" column when features change.
