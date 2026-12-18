# DOE EV charging station data: source and terms of use (M8, 2026-12-18)

Status: **not imported. Awaiting the owner's confirmation of a source and of the right to use it.**
Nothing from any DOE list is in the repository or in any database.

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
