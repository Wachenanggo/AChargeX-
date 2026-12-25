# Stations that are not on AChargeX: open data

**Purpose:** where the outside stations in Find come from, what may be done with them, and how to refresh them (AX-GO-005, AX-GO-007).
The official DOE list is a separate, blocked task: [DOE dataset](DOE_EVCS_DATASET.md).

## Sources

Open Charge Map download of 2026-12-25 and Overture Maps release 2026-12-16.0. Overture republishes OpenStreetMap monthly.

| Source | Licence | Found in the Philippines | Used |
|---|---|---|---|
| OpenStreetMap (Overture base theme) | ODbL 1.0: credit, and share changes to the data under the same licence | 52 | 11 |
| Overture places | CDLA-Permissive-2.0 | 19 | 0: its 8 Shell Recharge stations are in Open Charge Map |
| Open Charge Map | CC BY 4.0 on every Philippine record: credit, link to the licence, say what was changed | 422 | 387 |
| PlugShare | Commercial licence only | Not used | 0 |

Licences: [OpenStreetMap](https://www.openstreetmap.org/copyright), [Overture](https://docs.overturemaps.org/attribution/). A lawyer has not reviewed this use.
The data file is in this public repository, so the changed data is shared.

## Rules of the import

`scripts/openchargemap.mts` keeps a station only when its record says CC BY 4.0, it is published and operating, and the public or customers may use it.
On 2026-12-25 it left out 11 that are planned or closed for now, and 24 that are private. Names of contributors, photos and contact details are not copied.
Our changes to the data: one shape for plug names, plugs of the same kind joined, "(PH)" removed from operators, two spelling errors in "Metro Manila" fixed.

`scripts/external-stations.py` keeps an OpenStreetMap entry only when it was updated in 2022 or later and something says it is for cars: an operator,
a car plug, or a car tag. It drops scooter points, viewpoints, one taxi depot, and copies of the same brand within 150 m.
It also leaves out a place that Open Charge Map has: within 50 m, or within 300 m with the same brand.
Nobody from AChargeX has visited these stations. The app says so, and shows the source and year of each one.

## Rules in the app

- White pin and the label "Not on AChargeX". Never a price, live status or start button.
- Open Charge Map gives a price for 349 stations. It is kept in `data/evcs` and for Control, not shown to drivers, because no operator confirmed it.
- A filter on something the source does not say (available, price, opening hours, often power) hides them.
- The files are part of the web app. They are used until the [station directory](../EVCS_SYNC_OPERATIONS.md) answers and that source was imported there.

## Refresh

1. Download and convert Open Charge Map with the commands at the top of `scripts/openchargemap.mts`. The free key is saved in the cloud environment for `api.openchargemap.io`; never write it in a file.
2. `python3 scripts/external-stations.py <release>`
3. `scripts/evcs-sync.mts` for `openchargemap` and `osm`. Read the difference, then open a pull request.
