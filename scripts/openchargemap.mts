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

type Named = { ID?: number; Title?: string } | null;
interface Poi {
  ID: number;
  DataProvider?: { License?: string; IsOpenDataLicensed?: boolean } | null;
  OperatorInfo?: { Title?: string; IsPrivateIndividual?: boolean | null } | null;
  UsageType?: Named;
  StatusType?: { Title?: string; IsOperational?: boolean } | null;
  SubmissionStatus?: { IsLive?: boolean } | null;
  UsageCost?: string | null;
  AddressInfo: { Title: string; AddressLine1?: string; AddressLine2?: string; Town?: string; StateOrProvince?: string; Latitude: number; Longitude: number };
  Connections?: { ConnectionType?: Named; CurrentType?: Named; StatusType?: { IsOperational?: boolean } | null; PowerKW?: number | null; Quantity?: number | null }[];
  NumberOfPoints?: number | null;
  DateLastVerified?: string;
  DateLastStatusUpdate?: string;
}

const [input, rowsFile] = process.argv.slice(2);
if (!input || !rowsFile) {
  console.error('usage: openchargemap.mts <download.json> <rows.json>');
  process.exit(2);
}
/** Places a driver may use. "Private - Restricted Access" and private owners are left out. */
const PUBLIC = /^Public\b/;
const CUSTOMERS = 'Private - For Staff, Visitors or Customers';
const PLUGS: [RegExp, string][] = [[/^CCS \(Type 2\)/, 'CCS2'], [/^CCS \(Type 1\)/, 'CCS1'], [/^CHAdeMO/, 'CHAdeMO'], [/^Type 2 /, 'Type2'], [/^Type 1 /, 'Type1'], [/^GB-T/, 'GBT'], [/Tesla/, 'Tesla']];
const TYPOS: Record<string, string> = { 'Meto Manila': 'Metro Manila', 'Metro Manla': 'Metro Manila' };
const text = (s?: string | null) => s?.replace(/\s+/g, ' ').trim() || undefined;

const skipped: Record<string, number> = {};
const skip = (why: string) => void (skipped[why] = (skipped[why] ?? 0) + 1);
const rows = (JSON.parse(readFileSync(input, 'utf8')) as Poi[]).flatMap((p) => {
  const usage = p.UsageType?.Title ?? '';
  if (!p.DataProvider?.IsOpenDataLicensed || !p.DataProvider.License?.includes('CC BY 4.0')) return skip('licence') ?? [];
  if (!p.SubmissionStatus?.IsLive || !p.StatusType?.IsOperational) return skip('not operating') ?? [];
  if (p.OperatorInfo?.IsPrivateIndividual || !(PUBLIC.test(usage) || usage === CUSTOMERS)) return skip('private') ?? [];
  const plugs = new Map<string, { type: string; current?: string; powerKw?: number; quantity?: number }>();
  for (const c of p.Connections ?? []) {
    const type = PLUGS.find(([re]) => re.test(c.ConnectionType?.Title ?? ''))?.[1];
    if (!type || c.StatusType?.IsOperational === false) continue;
    const current = c.CurrentType?.Title?.match(/^(AC|DC)/)?.[1];
    const k = [type, current, c.PowerKW].join();
    const seen = plugs.get(k);
    if (seen) seen.quantity = seen.quantity && c.Quantity ? seen.quantity + c.Quantity : undefined;
    else plugs.set(k, { type, current, powerKw: c.PowerKW || undefined, quantity: c.Quantity || undefined });
  }
  const a = p.AddressInfo;
  const operator = text(p.OperatorInfo?.Title)?.replace(/ \(PH\)$/, '');
  const province = text(a.StateOrProvince);
  return [{
    id: `ocm-${p.ID}`,
    name: text(a.Title),
    lat: Math.round(a.Latitude * 1e5) / 1e5,
    lng: Math.round(a.Longitude * 1e5) / 1e5,
    source: 'openchargemap',
    updated: (p.DateLastVerified ?? p.DateLastStatusUpdate ?? '').slice(0, 10),
    operator: operator?.startsWith('(') ? undefined : operator,
    address: [text(a.AddressLine1), text(a.AddressLine2)].filter(Boolean).join(', ') || undefined,
    city: text(a.Town),
    province: province && (TYPOS[province] ?? province),
    connectors: plugs.size ? [...plugs.values()] : undefined,
    chargingPoints: p.NumberOfPoints || undefined,
    status: 'active',
    access: usage === CUSTOMERS ? 'customers' : undefined,
    sourceUrl: `https://openchargemap.org/site/poi/details/${p.ID}`,
    pricing: text(p.UsageCost),
  }];
}).sort((a, b) => a.id.localeCompare(b.id));

writeFileSync(rowsFile, JSON.stringify(rows));
// The app shows no price that the operator has not confirmed, so its copy has none.
const lines = rows.map(({ pricing: _p, ...r }) => JSON.stringify(r));
writeFileSync(join(import.meta.dirname, '../apps/web/src/go/openchargemap-stations.json'), `{"stations":[\n${lines.join(',\n')}\n]}\n`);
console.log(rows.length, 'stations; left out:', skipped);
