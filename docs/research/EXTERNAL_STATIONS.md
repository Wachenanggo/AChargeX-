# Stations that are not on AChargeX: open data

**Purpose:** where the outside stations in Find come from, what may be done with them, and how to refresh them (AX-GO-005).
The official DOE list is a separate, blocked task: [DOE dataset](DOE_EVCS_DATASET.md).

## Sources

Overture Maps release 2026-12-16.0, counted on 2026-12-24. Overture republishes OpenStreetMap monthly.

| Source | Licence | Found in the Philippines | Used |
|---|---|---|---|
| OpenStreetMap (Overture base theme) | ODbL 1.0: credit, and share changes to the data under the same licence | 52 | 25 |
| Overture places | CDLA-Permissive-2.0 | 19 | 8, all Shell Recharge |
| Open Charge Map | Differs per station | Not counted: needs a free key | 0 |
| PlugShare | Commercial licence only | Not used | 0 |

Licences: [OpenStreetMap](https://www.openstreetmap.org/copyright), [Overture](https://docs.overturemaps.org/attribution/). A lawyer has not reviewed this use.
The data file is in this public repository, so the changed data is shared.

## Rules of the import

`scripts/external-stations.py` keeps an OpenStreetMap entry only when it was updated in 2022 or later and something says it is for cars: an operator,
a car plug, or a car tag. It drops scooter points, viewpoints, one taxi depot, and copies of the same brand within 150 m.
Nobody has visited these stations. The app says so, and shows the source and year of each one.

## Rules in the app

- White pin and the label "Not on AChargeX". Never a price, live status or start button.
- A filter on something the source does not say (available, price, power, opening hours) hides them.
- The file is part of the web app. It is used until the [station directory](../EVCS_SYNC_OPERATIONS.md) answers and that source was imported there.

## Refresh

`python3 scripts/external-stations.py <release>`, read the difference, then open a pull request.
