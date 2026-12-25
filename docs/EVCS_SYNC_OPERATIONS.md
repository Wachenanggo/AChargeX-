# EV charging station directory: operations

**Purpose:** how to turn the directory on, import a list, sync a feed and handle reports.

## Turn it on (needs the maintainer's approval)

1. Back up, then apply migration 0032 to the project. Compare the schema with `supabase/tests/schema_drift.sh`.
2. Deploy the Worker. No new setting or secret. Run `scripts/verify-worker-routes.mts` against it.
3. Rebuild the website. Before this, or if the directory does not answer, Find shows its built-in 33 stations.
4. Sign in as an administrator, open Control > Station directory > Imports, and import `data/evcs/osm.csv` and `data/evcs/overture.csv`.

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
- There is **no automatic schedule**, because no source with a permitted feed exists. Refresh open data by hand every three months:
  `python3 scripts/external-stations.py <release>`, then the two commands in the header of `scripts/evcs-sync.mts`, then import the files.
- The Worker reads and checks at most 5,000 rows per run. The free Workers plan allows little computing time per request, so a large list may need the paid plan.
  This was not measured on Cloudflare. If an import stops, split the file and leave "whole list" unticked.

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
