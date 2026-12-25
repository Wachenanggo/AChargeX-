/**
 * Reads a list of charging stations from a file or a permitted feed, checks it, and writes JSON, CSV, GeoJSON and a report.
 * Writes files only. To put them in the database, import the file in Control > Station directory (docs/EVCS_SYNC_OPERATIONS.md).
 *
 *   npx tsx scripts/evcs-sync.mts --source osm --name "OpenStreetMap" --in apps/web/src/go/external-stations.json --permission "ODbL 1.0, https://www.openstreetmap.org/copyright"
 *   npx tsx scripts/evcs-sync.mts --source doe-evindustry --name "DOE" --url https://… --permission "Letter of …, reference …"
 *
 * Options: --out <folder> (default data/evcs). A feed that did not change since the last run (ETag) is not read again.
 * --permission is required: write down who allowed the reuse and where that is recorded.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { type EvcsFormat, type EvcsRecord, fetchEvcs, normalizeEvcsRows, readRows, toEvcsFile } from '../packages/shared/src/evcs.ts';

const arg = (k: string) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const fail = (m: string): never => {
  console.error(m);
  process.exit(2);
};
const source = arg('source') ?? '';
const [input, url, permission, name, out] = [arg('in'), arg('url'), arg('permission'), arg('name') ?? source, arg('out') ?? 'data/evcs'];
if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(source) || !input === !url) fail('usage: evcs-sync.mts --source <id> (--in <file> | --url <https feed>) --permission "<proof>" [--name <source name>] [--out <folder>]');
if (!permission || permission.trim().length < 10) fail('Not started: --permission must say who allowed the reuse of this list and where that is recorded.');

const reportFile = join(out, `${source}.report.json`);
type Report = { etag?: string; records?: Record<string, string> };
let last: Report = {};
try {
  last = JSON.parse(readFileSync(reportFile, 'utf8')) as Report;
} catch {
  /* first run */
}

let rows: Record<string, unknown>[] = [];
let etag: string | undefined;
try {
  if (input) {
    const ext = extname(input).slice(1).toLowerCase() as EvcsFormat;
    if (!['csv', 'json', 'geojson'].includes(ext)) fail('The file must be .csv, .json or .geojson.');
    rows = readRows(readFileSync(input, 'utf8'), ext);
  } else {
    const got = await fetchEvcs(url!, { fetch: (u, init) => fetch(u, { ...init, signal: AbortSignal.timeout(30_000) }), sleep: (ms) => sleep(ms).then(() => undefined), etag: last.etag, log: (l) => console.error(l) });
    if (got.unchanged) {
      console.log('No change since the last run.');
      process.exit(0);
    }
    ({ rows, etag } = got);
  }
} catch (e) {
  fail((e as Error).message);
}

const parsed = normalizeEvcsRows(rows.filter((r) => typeof r.source !== 'string' || r.source === source));
if (!parsed.records.length) fail('No station could be read.');
parsed.records.sort((a, b) => a.externalId.localeCompare(b.externalId));
const seen = Object.fromEntries(parsed.records.map((r) => [r.externalId, JSON.stringify(r)]));
const before = last.records ?? {};
const count = (f: (r: EvcsRecord) => unknown) => parsed.records.filter(f).length;
const issues: Record<string, number> = {};
for (const r of parsed.records) for (const i of r.issues) issues[i] = (issues[i] ?? 0) + 1;
const report = {
  source, name, from: input ? basename(input) : url, permission, readAt: new Date().toISOString(), etag,
  rows: parsed.processed, stations: parsed.records.length, joinedRows: parsed.merged, rejected: parsed.rejected,
  changes: {
    new: parsed.records.filter((r) => !(r.externalId in before)).length,
    changed: parsed.records.filter((r) => r.externalId in before && before[r.externalId] !== seen[r.externalId]).length,
    gone: Object.keys(before).filter((id) => !(id in seen)).length,
  },
  filled: {
    coordinates: count((r) => r.lat !== undefined), operator: count((r) => r.operator), address: count((r) => r.address), city: count((r) => r.city), province: count((r) => r.province), region: count((r) => r.region),
    connectors: count((r) => r.connectors.length), power: count((r) => r.connectors.some((c) => c.powerKw)), chargingPoints: count((r) => r.chargingPoints), pricing: count((r) => r.pricing), operatingHours: count((r) => r.operatingHours), sourceDate: count((r) => r.sourceUpdatedAt),
  },
  issues,
  records: seen,
};
mkdirSync(out, { recursive: true });
for (const f of ['json', 'csv', 'geojson'] as const) writeFileSync(join(out, `${source}.${f}`), toEvcsFile(parsed.records.map((record) => ({ record, source: name })), f));
writeFileSync(reportFile, JSON.stringify(report, null, 1) + '\n');
const { records: _r, ...shown } = report;
console.log(JSON.stringify(shown, null, 1));
