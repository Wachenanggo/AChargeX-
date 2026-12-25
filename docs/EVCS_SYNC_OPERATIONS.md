# EV charging station directory: operations

**Purpose:** how to turn the directory on, import a list, sync a feed and handle reports.

## Turn it on (needs the maintainer's approval)

1. Back up, then apply migration 0032 to the project. Compare the schema with `supabase/tests/schema_drift.sh`.
2. Deploy the Worker. No new setting or secret. Run `scripts/verify-worker-routes.mts` against it.
3. Rebuild the website. Before this, or if the directory does not answer, Find shows its built-in 398 stations.
4. Sign in as an administrator, open Control > Station directory > Imports, and import `data/evcs/openchargemap.csv` and `data/evcs/osm.csv`.

## Import a file

Imports > choose a source with permission > choose the file > **Check file** > read the result > **Import**. The check saves nothing.
Tick "This file is the whole list" only for a complete list: stations that are not in it leave the map.

## When DOE answers

1. Save the letter, the file and its terms outside this repository. Record date, checksum and conditions in [DOE dataset](research/DOE_EVCS_DATASET.md).
2. Sources > EV Industry PH > Edit: permission "Permitted", the proof (letter date and reference) and the credit line DOE asks for.
3. If DOE gave a file, import it. If DOE gave a feed address without a password, enter it and press **Sync now**.
4. Look at the flags and possible copies before telling anyone the list is complete.

A feed that needs a key is not supported yet. Never put a key in the address.

## Sync

- Started by an administrator, at most once every 15 minutes for each source. It reads the whole feed and uses its version tag (ETag) to skip an unchanged one.
- Only Open Charge Map has an automatic schedule, see below. Refresh OpenStreetMap by hand every three months:
  follow "Refresh" in [the import rules](research/EXTERNAL_STATIONS.md), then import the files.
- The Worker reads and checks at most 5,000 rows per run. The free Workers plan allows little computing time per request, so a large list may need the paid plan.
  This was not measured on Cloudflare. If an import stops, split the file and leave "whole list" unticked.

## Monthly update

The Worker can update the Open Charge Map stations by itself once a month. It is off. To turn it on, with the maintainer's approval:

1. Apply migration 0033 after 0032.
2. Save the free key: `npx wrangler secret put OPENCHARGEMAP_KEY` in `apps/ocpp-worker`, typed by its owner, or in the Cloudflare dashboard. Never in a file or a chat.
3. Set `STATION_JOBS` to `true` in `wrangler.jsonc` and deploy.
4. The first run starts at the next full hour if the last import is more than a month old or there was none. Check Imports in Control for "monthly update".
   No line after two hours: read the Worker log. The free Workers plan may stop the run for using too much computing time.

A month after a good update the next one runs. After a failure it tries again a day later. It refuses a list with under 80% of our stations and keeps the old one.
Approved corrections stay. The copy built into the website changes only with a new build. To stop, set `STATION_JOBS` to `false`.

## Reports from drivers

A driver can send 10 a day. Nothing changes until an administrator approves it. Check the place yourself or ask the operator first.
A report with only a message has nothing to apply: edit the station, then close the report.

## Problems

| Message | Meaning |
|---|---|
| The source refused access (HTTP 403) | Stop and ask the source. Do not work around it |
| This list has N stations and we have M | The file looks incomplete. Nothing was changed |
| Record the permission of this source first | See "When DOE answers" |
| Import status "some rows refused" | The log shows the rows and reasons |

**Undo:** hide one station, or set the source to "Not allowed" to take a whole list off the map. Both keep the data.
