# EV charging station directory: test report

**Purpose:** what was tested for AX-GO-007, with results of 2026-12-25 on a local machine. Nothing was tested on the live test systems.
Stations in the tests are made up and named "Test …". They are never stored outside a test.

| Check | Result |
|---|---|
| Unit tests, `npm test` | 125 passed, 0 failed |
| Worker tests, `npm run test:worker` | 98 + 137 + 10 passed, 0 failed |
| Database tests, `supabase/tests/sql_check.sh` | 796 passed, 0 failed; 92 of them in `supabase/tests/evcs_test.sql` |
| Row security, `supabase/tests/rls_check.sh` | 13 passed, 0 failed |
| Backup and restore with the new tables | passed |
| Real Worker with a real local database, `scripts/e2e/control-integration.sh` | 147 passed, 0 failed |
| Browser test with a mocked Worker, `scripts/e2e/web-cloudflare-mode.ts` | 308 passed, 0 failed |
| Type check and build | passed |

## What each asked-for area is covered by

| Area | Where |
|---|---|
| Extraction, paging, retries, refusal by the source | `packages/shared/src/evcs.test.ts` |
| Normalization, wrong coordinates, missing fields, file formats | the same file |
| Copies, repeated imports, history, provenance, permission, migration | `supabase/tests/evcs_test.sql` |
| Permissions as visitor, driver, owner, operator and administrator | the same file, and the real-Worker test |
| API answers and errors | `apps/ocpp-worker/test/registry/evcs-api.test.ts` |
| Map filters and search | `apps/web/src/go/components/external-stations.test.ts`, browser test |
| Screens at 320, 390, 768, 1024 and 1440 pixels without sideways scrolling | browser test |

## Real data

The 398 open-data stations were imported twice into a throwaway local database: first 398 new, then 398 the same and none new. All have coordinates and would be on
the map, none with a price. 12 are marked as possible copies for a person to check. Missing: operator 25, address 9, plug types 10, power 7.

## Found and fixed while testing

- The search for copies compared every pair and took over 10 seconds for 5,000 stations, above the 8-second limit. It now uses indexes and the whole import stays under 6.
- The Control page scrolled sideways at 320 pixels.
- The open-data script dropped addresses, hours, counts and some operators that the source does have.

## Not tested

- The DOE site or any DOE data; any real feed.
- The import time and computing limits on Cloudflare.
- Map tiles, which the build environment cannot load.
