# DOE EV charging station data: source and terms of use (M8, 2026-12-18)

Status (2026-12-19): **official registry confirmed; no dataset imported.** The DOE's EV Industry PH portal exposes the EVCS Locations map/list publicly. A successful July 2026 FOI request confirms that DOE supplied a structured EVCS registry export to an individual requester. AChargeX still needs its own authorized file and written confirmation that republication in the app is permitted. Nothing from any DOE list is in the repository or in any database.

## New official-source findings (2026-12-19)

- The DOE's official EV Industry PH portal has an EVCS Locations page: <https://evindustry.ph/evcs-locations>. It is the official public locator, not a downloadable file or documented public API.
- The portal's About page says DOE centralizes EV/EVCS data and aims to provide public access: <https://evindustry.ph/about>.
- DOE FOI request **#DOE-650395840633** was marked successful on 22 July 2026. The request sought a structured CSV/XLSX export of the EVCS Locations registry and accredited providers list. DOE replied that a letter and data were sent to that requester by email on 17 July 2026. The public FOI page does not expose the dataset itself or establish that AChargeX may republish it: <https://www.foi.gov.ph/agencies/doe/evcs-registry-and-doe-accredited-evcs-providers-list-structured-data-export/>.
- A separate successful FOI response says DOE made the registered EVCS list, specifications and locations available through EV Industry PH: <https://www.foi.gov.ph/agencies/doe/number-of-ev-charging-station-in-the-philippines/>.
- DOE Department Circular DC2023-05-0011, Section 18, describes a centralized EVCS network and says registered EVCS, online mapping, fees, connectors, classification and availability are to be accessible to the public. It also describes the data providers submit to DOE: <https://doe.gov.ph/sites/default/files/pdf/issuances/dc2023-05-0011.pdf>.

**Decision:** do not scrape the portal or reverse-engineer its internal API. Public map access and a successful FOI release are evidence that the registry exists, not sufficient evidence that AChargeX has a reusable bulk data file or permission to republish it. Request the same structured export directly from DOE and ask explicitly for commercial app republication, attribution, update cadence and any restrictions.

## What was looked for

M8 asks for a "DOE stations" layer (`external_stations`, `scripts/import-doe-stations.ts`) built from
the Department of Energy's list of EV charging stations. Before any import, the dataset and its terms of
use must be recorded here and confirmed by the owner. Websites and other apps' maps must not be scraped.

## What exists (web search, 2026-12-18; the DOE site itself cannot be reached from the build sandbox)

| Source | What it is | Usable as a dataset? |
|---|---|---|
| DOE EVCS Locator (map of registered stations, linked from DOE pages and third-party articles) | An interactive web map | **No.** Taking data from it would be scraping a map, which is ruled out. No export or licence was found. |
| DOE advisories "Accredited EVCS Providers" (for example Issue No. 26, DOE-EVCS PROVIDER 01052025-26) | Lists of accredited **providers** (companies), published as advisories | Not a station list: no locations or connectors. |
| DC2023-05-0011 Annex E "EVCS List and Location" | A **blank form** that providers fill in | Not data. |
| Freedom of Information (foi.gov.ph) request "the number of hybrid and electric vehicle charging stations" | Shows that the data can be requested formally | Possible route: request the station list, with permission to republish it. |
| News reports (for example ~912 public stations as of March 2025) | Counts only | No. |

No page found states an open-data licence or reuse terms for a DOE station list.

## Check on 2026-12-23

The maintainer asked for the list inside Find, not a link. `evindustry.ph` and `foi.gov.ph` both refused this session's automated
request with a security block (HTTP 403), so their terms, downloads and embedding rules are still unread. The block was not worked around.
A person has to open the site and look for a download or terms of use, or send the request in `DOE_FOI_REQUEST_TEMPLATE.md`.

## What the import would need (not built yet)

- A file the owner obtained from DOE (an FOI release or a written data-sharing permission) that states reuse terms.
- `public.external_stations` (source, source id, name, address, lat/lng, connectors, `imported_at`,
  licence text). The rows are read-only, labelled "Listed by DOE, not on AChargeX", and **never startable**.
- `scripts/import-doe-stations.ts`: reads that local file only. It refuses to run without the
  confirmed source id recorded in this document and never fetches websites.

## Question for the owner

Which DOE dataset should be used, and do you have its terms of use, or DOE's permission, to republish
station locations in AChargeX? Until then the layer is not built, so the app shows no empty layer.

Sources: [Manila Bulletin, 2025-04-01](https://mb.com.ph/2025/4/1/doe-nearly-1-000-ev-charging-stations-now-operational-nationwide);
[ABS-CBN, 2025-04-01](https://abs-cbn.com/news/business/2025/4/1/philippines-now-has-over-900-ev-charging-stations-energy-dept-1409);
[DOE DC2023-05-0011 Annex E](https://legacy.doe.gov.ph/sites/default/files/pdf/issuances/DC2023-05-0011%20Annex%20E.pdf);
[FOI request](https://foi.gov.ph/requests/the-number-of-hybrid-and-electric-vehicle-charging-stations);
[Globe blog (mentions the DOE EVCS Locator)](https://www.globe.com.ph/blog/ev-charging-stations);
[MarkLines, Sept 2025](https://www.marklines.com/en/news/332388).
