# EV charging station data: investigation and method

**Purpose:** what we found out about the DOE station map, what data we have instead, and how data gets into AChargeX (AX-GO-007).
Related: [schema](EVCS_DATABASE_SCHEMA.md) · [licences](EVCS_DATA_LICENSE_AND_PROVENANCE.md) · [operations](EVCS_SYNC_OPERATIONS.md) · [API](EVCS_API.md) · [tests](EVCS_TEST_REPORT.md)

## Result

The DOE list could not be read. **No DOE record is in this repository or any database.** We have 33 real stations from open data, and a pipeline that
can take the DOE list as soon as DOE sends a file or opens a feed, with permission to reuse it.

## The DOE map (EV Industry PH)

Checked on 2026-12-25 from the build environment, with `curl` and with headless Chromium while recording network traffic.

| Question | Finding | Confidence |
|---|---|---|
| Can `https://evindustry.ph/evcs-locations` be opened from here? | No. HTTP 403 and Cloudflare's page "Sorry, you have been blocked" | High: seen in both tools |
| `robots.txt` and `sitemap.xml` | The same 403, so the site's rules for automated reading are **unknown** | High |
| Map provider | Google Maps: its logo and "Map data ©2026 Google" are on the map | High: maintainer's screenshots, 2026-12-25 |
| What a station shows | Name, "EVCS mode" (Mode 3 AC, Mode 4 DC), "Charging Protocol" (Type 2, CCS Combo 2, CHAdeMO, GB/T AC), address, sometimes "With Restrictions", and a "More Details" button | High: the same screenshots |
| Size around Davao City | Within 150 km: 15 AC, 5 DC and 0 battery-swap locations | High: the same screenshots |
| Web framework, how markers load, detail addresses, paging | **Not known.** Screenshots cannot show this, and the page never loaded here | – |
| Embedded data or downloads | Not known, for the same reason | – |
| Documented public API | None found in public search results | Medium: absence in a search is not proof |
| Does DOE hold the list in a structured form? | Yes. FOI request #DOE-650395840633 for such an export was marked successful in July 2026 | High: [public FOI page](https://www.foi.gov.ph/agencies/doe/evcs-registry-and-doe-accredited-evcs-providers-list-structured-data-export/) |
| Is the information meant to be public? | Yes, by DC2023-05-0011, section 18. That does not state terms for reuse in a commercial app | High / terms: unknown |

A 403 is an access control. We did not try other addresses, disguised browsers or proxies, and must not. Someone who can open the site in a normal
browser may read it, but copying its data still needs permission. Earlier findings: [DOE dataset](research/DOE_EVCS_DATASET.md).

**Way forward:** the [request letter](research/DOE_FOI_REQUEST_TEMPLATE.md) to the Department of Energy, Energy Utilization Management Bureau, through
<https://www.foi.gov.ph/agencies/doe/>. It has not been sent: AChargeX must send it under its own name.

## Data we have

From Overture Maps release 2026-12-16.0, read on 2026-12-25 by `scripts/external-stations.py` ([rules](research/EXTERNAL_STATIONS.md)). Files are in `data/evcs`.

| | OpenStreetMap | Overture places | Total |
|---|---|---|---|
| Stations | 25 | 8 | 33 |
| Valid coordinates | 25 | 8 | 33 |
| Operator | 22 | 0 | 22 |
| Address or street | 4 | 8 | 12 |
| City, region | 0 | 8 | 8 |
| Plug types | 6 | 0 | 6 |
| Number of charging points | 8 | 0 | 8 |
| Opening hours | 1 | 0 | 1 |
| Power, price, province | 0 | 0 | 0 |

Possible copies found: 0. This is a small part of the country: news reports in 2025 spoke of about 900 stations. The public OpenStreetMap query service
(`overpass-api.de`) closed the connection from here, so the monthly Overture copy is used. Open Charge Map needs a free key.

## How a list is read

`packages/shared/src/evcs.ts` is the only reader. The command-line tool, the Worker and the tests all use it.

1. **Read.** CSV, JSON or GeoJSON from a file, or a feed the source permitted: https only, next pages on the same website only, one second between pages,
   up to 3 retries with growing pauses for 429 and 5xx, and at most 50 pages, 5 MB and 5,000 rows. A 401 or 403 ends the run at once.
2. **Normalize.** Known column names go to one shape. "N/A", "-" and similar count as empty. Plug names are recognized; others are kept in the source's own words.
3. **Check.** A row without a name is refused. Coordinates outside the Philippines are dropped and flagged, and the station is kept. A power that cannot
   belong to the plug is dropped and flagged. Nothing is filled in by guess.
4. **Join.** Rows with the same source ID and name become one station. A reused ID with another name is refused.
   A row without an ID gets one made from its name and place, and is flagged.
5. **Store.** The database keeps the source ID, so importing the same file again changes nothing. See [operations](EVCS_SYNC_OPERATIONS.md).

A number of charging points is stored as such. It is never turned into a number of plugs, and one power column is given to a plug only when the row has one kind of plug.

## Limits

- Files in Excel format must be saved as CSV first.
- The site's design is unverified, so there is no reader for the page itself. A DOE file with other column names may need new names in `FIELDS`.
- Open data is written by volunteers. Nobody from AChargeX has visited these stations.
