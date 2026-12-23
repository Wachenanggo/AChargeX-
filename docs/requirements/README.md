# Requirements

**Purpose:** what the product must do. Milestones are in [ROADMAP.md](../../ROADMAP.md) and work items in
[TASK.md](../../TASK.md). New tasks use the [task template](TASK_TEMPLATE.md).

This baseline was written on 2026-12-23 from the existing product, safety rules and master plan. It adds no new scope.
Proof for each item is in [PROJECT_STATUS.md](../../PROJECT_STATUS.md).

## Functional

| ID | Module | Requirement |
|---|---|---|
| R-GO-1 | Go | A driver finds stations on a map or list; the list works when map tiles fail |
| R-GO-2 | Go | A driver opens a station or connector by QR; scanning never starts or authorises charging |
| R-GO-3 | Go | A driver sets a limit (₱1–₱1,500), sees the price per kWh first, starts, follows, stops and gets a receipt |
| R-GO-4 | Go | A driver manages vehicles, charging cards, reservations, vouchers, notifications, profile and account deletion |
| R-NET-1 | Network | An owner applies, adds stations and chargers, sets tariffs, and submits for approval |
| R-NET-2 | Network | An owner sees and changes only their own stations, chargers, QR labels and session records |
| R-CTL-1 | Control | Staff approve owners and stations, and monitor chargers, sessions, alerts, payments and audit by role |
| R-CTL-2 | Control | Staff send remote commands, and the result shown is the charger's own answer |
| R-OCPP-1 | OCPP | Chargers connect with OCPP 1.6J or 2.0.1 and authenticate with their own credentials |
| R-PAY-1 | Payments | Charging starts only after an authorised payment; capture never exceeds the hold; unused prepayment is returned |

## Safety and quality

| ID | Requirement |
|---|---|
| R-SAFE-1 | A session is charging only after the charger reports it; energy and cost come from meter readings |
| R-SAFE-2 | Simulated and demo activity is labelled DEMO and never mixes with real chargers or real money |
| R-SEC-1 | Roles and ownership are enforced on the server and in the database, never from browser claims |
| R-SEC-2 | No server secret reaches the browser, the repository or logs |
| R-UX-1 | No horizontal overflow from 320 to 1440 px; usable by keyboard and screen reader |
| R-OPS-1 | Backups can be restored, failures are noticed, and each release can be rolled back |
| R-LEG-1 | Legal, tax and payment duties are reviewed by professionals before public or paid operation |
