# Changelog

**Purpose:** what changed for users and operators, by release. Rules are in [docs/releases](docs/releases/README.md).

No version has been released or tagged. Everything below is on `migration/cloudflare`.

## Unreleased

### Added
- Cloudflare Worker backend: OCPP 1.6J, plus the driver, owner and operator APIs.
- Go: garage, downloadable receipts, charging cards, reservations, vouchers, notification inbox, profile editing, account deletion requests, custom charging amount and battery budget estimate.
- Network: owner application, station and charger onboarding, QR labels, CSV session report, taking a charger out of service.
- Control: owner and station approval, remote commands with the charger's own answer, card blocking, refunds, reconciliation, meter alerts, notification health.
- Payments: gateway-neutral checkout, signed webhooks, settlement and refunds, with a sandbox gateway only.
- PayMongo adapter (QR Ph, GCash, Maya, card), switched off and not yet run against PayMongo (AX-PAY-004).
- Refunds that a customer must claim appear in Wallet and on the receipt; admins can send a failed refund again (AX-PAY-004).
- Network: Earnings page. Control: Settlements page with commission terms, balances and manual payouts, which are switched off (AX-PAY-005).
- Owners choose opening hours with a form and can change them later; Go shows "Open now" or "Closed now" (AX-NET-001).
- Find shows 33 stations from open data on the same map and list, marked "Not on AChargeX" (AX-GO-005).
- Find shows 398 stations that are not on AChargeX, 387 of them from Open Charge Map with plug types and power; long lists open 40 at a time (AX-GO-007).
- Trip planner: battery on arrival, charging stops on the way, and a driving view with the next turn (AX-GO-008).
- Charging costs: a log of charging anywhere with spending by week, month and year; saved stations; directions in Google Maps, Waze or Apple Maps (AX-GO-008).
- Monthly station update from Open Charge Map in the Worker, switched off (migration 0033) (AX-GO-009).
- Control, not live yet (migration 0034): start a driver's waiting charge, run a DEMO test charge, get a charger's diagnostic file, choose alerts by email, and change staff roles on screen (AX-CTL-002).
- Station directory, not live yet (migration 0032): import lists of other stations with their permission and source, filter them in Find by operator, plug, power and type, report wrong information or suggest a station, and review it all in Control (AX-GO-007).
- Charger setup shows which detail goes in which field of a Gold Cable charger, and chargers that repeat their ID in the address can connect (AX-OCPP-005).
- Control on the Worker shows a charger's last 100 OCPP messages, with card numbers and passwords masked, and lists chargers refused because nobody registered them (migration 0029) (AX-CTL-001).
- Account shows your car. You can change the car and its plate number, and add a car that is not in the list (AX-GO-004).
- You can change your password in Account (AX-GO-004).
- Draft privacy notice and terms (not in force).
- New AChargeX logo in every header, and a new app icon (AX-GO-006).

### Fixed
- A password reset link now lets you choose a new password. Before, there was no page for it (AX-GO-004).
- Sign-up no longer promises an email that is not sent to addresses that already have an account (AX-GO-004).
- Money no longer gets stuck when the Worker stops halfway through a payment, a refund or a start, and a payout draft above the balance cannot be approved (AX-PAY-007).
- The distance is no longer cut off in the station list (AX-GO-001).
- A payment that arrives after it was marked failed is returned in full by itself. Before, staff were told to refund it but could not (AX-PAY-006).
- Lists that fail to load now say so and offer "Try again". Before, Wallet, Sessions, Network and several Control pages showed "none yet" or ₱0.00 (AX-QA-002).
- Accessibility: visible focus on every field, arrow keys in option groups, dialogs that block the page behind them, scrollable tables by keyboard, better contrast (AX-QA-002).

### Security
- The server refuses unsafe production settings at start.
- Charger passwords use HMAC-SHA256 with a random salt; profile write permissions reduced.
- `ws` and React Router updated; no known advisory remains in a runtime dependency (AX-SEC-004).

### Documentation
- Encrypted backup and restore scripts, rehearsed in CI, with a runbook (AX-OPS-007).
- Finished task records archived; merged and deployed tracked separately; session handoff moved to `docs/` (AX-OPS-008).
- One development process, task list and project status; replaced documents archived (AX-OPS-003).

### Database
- Migrations 0002–0031. All are on the live test project since 2026-12-23 (AX-DB-001, AX-GO-004).
- Newest: 0026 (AX-PAY-004), 0027 (AX-PAY-005), 0028 (AX-PAY-006), 0029 (AX-CTL-001) and 0030 (AX-PAY-007).

## Before the migration branch (to 2026-12-17)

- Go, Network and Control web app, Node OCPP server (1.6J and 2.0.1), simulator and Supabase schema 0001.
- Render, Vercel, Codespaces, GitHub Pages and Docker configurations.
- PR #1 (2026-11-30): first engineering workflow and hosting configuration.
