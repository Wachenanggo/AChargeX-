# EV charging station directory: API

**Purpose:** the Worker addresses for stations that are not on AChargeX. Code: `apps/ocpp-worker/src/evcs-api.ts`. Types: `packages/shared/src/evcs.ts`.

| Method and path | Who | What |
|---|---|---|
| GET `/api/directory?after=<id>` | Anyone | `{ sources, stations, next? }`, 500 stations at a time |
| POST `/api/directory/reports` | Signed in | `{ kind: "correction" \| "suggestion", stationId?, fields, message? }` |
| GET `/api/control/directory` | Operator | Sources, counts, flags, last 50 imports, last 100 reports |
| GET `/api/control/directory/stations` | Operator | `q`, `source`, `flag`, `offset`, `limit` (up to 500) |
| POST `/api/control/directory/import` | Administrator | `{ source, format, text, filename, full, dryRun }`. Without `dryRun: false` nothing is saved |
| POST `/api/control/directory/sync` | Administrator | `{ source }` |
| POST `/api/control/directory/sources` | Administrator | A source and the proof of its permission |
| POST `/api/control/directory/stations/:id` | Administrator | `{ action, fields?, note? }`: edit, verify, unverify, hide, show, duplicate, not_duplicate |
| POST `/api/control/directory/reports/:id` | Administrator | `{ approve, note? }` |

The role is checked in the database on every call. `fields` may hold name, operator, address, city, province, lat and lng together, and state; anything else is refused.

Errors have `{ error, code }`: 400 bad input, 401 not signed in, 403 wrong role, 404 not found, 409 not possible now (for example no permission), 413 too large,
429 too often, 502 the source failed.

## Separate from charging

These addresses never open a charger connection, and nothing in them can start a session. `/api/stations` and OCPP are unchanged. If an operator later shares live
status, it should come through an agreed link such as OCPI into the live tables, not into this directory. OCPI is not built.
