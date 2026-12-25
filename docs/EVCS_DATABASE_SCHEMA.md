# EV charging station directory: database

**Purpose:** the tables of migration 0032 and the rules they enforce. File: `supabase/migrations/0032_cf_evcs_directory.sql`. Not applied to any live project.

## Why separate tables

`public.stations` holds stations that AChargeX runs: chargers, tariffs, sessions. A listed station has none of that. Keeping it in its own tables means an
import can never create a charger, a price to pay or a live status. No function here writes to `stations`, `chargers` or `connectors`.

| Table | Holds |
|---|---|
| `evcs_data_sources` | Source, website, licence, permission and its proof, credit line, feed address, last sync |
| `evcs_operators` | Operator names, one row for "Volt Co" and "VOLT  CO" |
| `evcs_stations` | One row per source and source ID: name, operator, address, coordinates, hours, price text, verification, duplicate decision |
| `evcs_connectors` | Plug, power, current, count. `availability_status` can only be `unknown` |
| `evcs_import_logs` | Rows read, new, changed, same, refused, missing, and the first 50 problems |
| `evcs_station_history` | The record before each change |
| `evcs_reports` | Corrections and suggestions from drivers, and the decision |

## Three layers of one station

`source_data` is the newest record from the source. `base_data` is what we publish; it stops following the source once the operator has confirmed the station.
`overrides` holds corrections an administrator approved, and they win over every import. The columns are built from the last two.

## Rules in the database

- Unique `(source, external_source_id)`: no copies from repeated imports.
- `license_status = 'permitted'` needs written proof and a credit line. Import, sync and the public map all require it.
- Coordinates come in pairs and inside the Philippines.
- Row security is on, and `anon` and `authenticated` have no rights on the tables. Everything goes through functions.
- A station missing from a full list is marked, never deleted. A full list with less than half of the known stations is refused.
- Possible copies: within 30 m; within 150 m with the same operator or a matching name; or the same name and city when coordinates are missing.
  Our own stations are compared too. A person decides.
- Deleting an account removes the link between that person and their reports, and the text they wrote.

## Quality flags and confidence

Flags are worked out when read: `missing_coordinates`, `invalid_coordinates`, `missing_operator`, `missing_address`, `missing_connectors`, `missing_power`,
`unknown_connector`, `power_mismatch`, `derived_id`, `unverified_pricing`, `not_operating`, `missing_from_source`, `source_differs`.

Confidence is 70 for a listed station and 100 for one its operator confirmed, less points per flag (30 for no coordinates, down to 5 for no address).
It is a sorting aid for staff, not a measured probability, and drivers do not see it.

PostGIS is not installed and not needed: 5,000 stations import, with the search for copies, in under 6 seconds in the test.

**Rollback:** in the header of the migration.
