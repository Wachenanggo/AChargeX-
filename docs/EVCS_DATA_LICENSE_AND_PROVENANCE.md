# EV charging station data: licences and provenance

**Purpose:** who allows us to use which list, and how each record keeps its origin. A lawyer has not reviewed this.

| Source | ID | Permission | Proof | Credit line |
|---|---|---|---|---|
| EV Industry PH (Department of Energy) | `doe-evindustry` | **None recorded** | – | – |
| OpenStreetMap | `osm` | Public licence, ODbL 1.0 | <https://www.openstreetmap.org/copyright> | © OpenStreetMap contributors |
| Overture Maps places | `overture` | Public licence, CDLA-Permissive-2.0 | <https://docs.overturemaps.org/attribution/> | Overture Maps Foundation |
| Open Charge Map | `openchargemap` | Public licence, CC BY 4.0, stated on each of the 387 records we use | <https://creativecommons.org/licenses/by/4.0/> | Open Charge Map contributors (CC BY 4.0) |
| AChargeX drivers | `drivers` | Sent in the app; an administrator approves each one | – | Suggested by AChargeX drivers |
| PlugShare | – | Commercial licence only | Not used | – |

## Rules

- No permission recorded, no import, no sync, and nothing on the map. The database enforces this, not only the screen.
- An FOI release is not by itself permission to republish. Ask for that in the same letter.
- Taking back a permission removes that source from the map at once. The records stay for Control.
- ODbL asks that changes to the data are shared under the same licence. Our changed copy is public in `data/evcs` and `apps/web/src/go/external-stations.json`.
- CC BY asks for credit, a link to the licence and a note of changes. The changes are listed in [the import rules](research/EXTERNAL_STATIONS.md).
  OpenStreetMap records are not mixed with others: each record belongs to one source.
- Exports carry the credit line of each record in `source_name`. Keep it when sharing a file.
- Suggested stations: sending something copied from another map is not allowed. Reject such reports.

## What each record keeps

Its source, the source's own ID and link, the date the source gives, when we last saw it, every earlier version, and who confirmed or corrected it (audit log).

## What drivers are told

| Label | Meaning |
|---|---|
| Green, red or grey pin | On AChargeX. Status comes from the charger; grey means the charger is not connected |
| White pin, green edge, "Details confirmed by the operator" | Not on AChargeX. The operator confirmed the details. No live status |
| White pin, dark edge, "Not on AChargeX" | Listed by a source. We have not checked it. No live status |

A price is shown only on confirmed stations.
