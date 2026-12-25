/**
 * Turns an Open Charge Map download into the copy built into the app and into rows for scripts/evcs-sync.mts.
 * Rules: docs/research/EXTERNAL_STATIONS.md. The free key goes in a header, never in this repository or in an address:
 *
 *   curl -H "X-API-Key: $OCM_KEY" -o ph.json "https://api.openchargemap.io/v3/poi?countrycode=PH&maxresults=5000&compact=false&verbose=false"
 *   npx tsx scripts/openchargemap.mts ph.json rows.json
 *   npx tsx scripts/evcs-sync.mts --source openchargemap --name "Open Charge Map" --in rows.json --permission "CC BY 4.0, https://creativecommons.org/licenses/by/4.0/"
 *
 * Then run scripts/external-stations.py, which leaves out its copies of these stations.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openChargeMapRows, type OpenChargeMapPoi } from '../packages/shared/src/openchargemap';

const [input, rowsFile] = process.argv.slice(2);
if (!input || !rowsFile) {
  console.error('usage: openchargemap.mts <download.json> <rows.json>');
  process.exit(2);
}
const { rows, skipped } = openChargeMapRows(JSON.parse(readFileSync(input, 'utf8')) as OpenChargeMapPoi[]);

writeFileSync(rowsFile, JSON.stringify(rows));
// The app shows no price that the operator has not confirmed, so its copy has none.
const lines = rows.map(({ pricing: _p, ...r }) => JSON.stringify(r));
writeFileSync(join(import.meta.dirname, '../apps/web/src/go/openchargemap-stations.json'), `{"stations":[\n${lines.join(',\n')}\n]}\n`);
console.log(rows.length, 'stations; left out:', skipped);
