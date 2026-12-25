/**
 * Directory of charging stations that are not run by AChargeX (docs/EVCS_DATA_ACQUISITION.md).
 * Reads CSV, JSON and GeoJSON, turns each row into one shape, and says what is missing. It never fills a gap:
 * a field the source does not give stays empty. Used by the Worker (import and sync) and scripts/evcs-sync.mts.
 */
import type { ConnectorType, CurrentType } from './types';

export type EvcsConnectorType = ConnectorType | 'BatterySwap' | 'Other';
export type EvcsCurrent = CurrentType | 'SWAP';

export interface EvcsConnector {
  type: EvcsConnectorType;
  current?: EvcsCurrent;
  powerKw?: number;
  quantity?: number;
  /** The source's own words, when we do not know the plug. */
  raw?: string;
}

/** Problems found while reading a row. Missing fields are worked out in SQL from what is stored. */
export type EvcsIssue = 'invalid_coordinates' | 'derived_id' | 'unknown_connector' | 'power_mismatch';

export interface EvcsRecord {
  externalId: string;
  name: string;
  operator?: string;
  address?: string;
  city?: string;
  province?: string;
  region?: string;
  lat?: number;
  lng?: number;
  connectors: EvcsConnector[];
  chargingPoints?: number;
  pricing?: string;
  operatingHours?: string;
  is24h?: boolean;
  access?: 'customers';
  state: 'active' | 'inactive' | 'closed' | 'unknown';
  sourceUrl?: string;
  /** Date the source says it checked or changed the record (YYYY-MM-DD). */
  sourceUpdatedAt?: string;
  issues: EvcsIssue[];
}

export interface EvcsRejected {
  row: number;
  reason: string;
}

export interface EvcsParsed {
  processed: number;
  records: EvcsRecord[];
  rejected: EvcsRejected[];
  /** Rows folded into another row of the same station (one row per charger is common). */
  merged: number;
}

export type EvcsFormat = 'csv' | 'json' | 'geojson';
export const EVCS_MAX_ROWS = 5000;
/** Box around the Philippines. A point outside it is an error in the source, not a station. */
export const PH_BOX = { minLat: 4.4, maxLat: 21.3, minLng: 116.7, maxLng: 126.8 } as const;

type Row = Record<string, unknown>;

// ---------------------------------------------------------------- reading files
export function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (quoted) throw new Error('The CSV file has a quote that is never closed.');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((c) => c.trim() !== ''));
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

const LIST_KEYS = ['stations', 'data', 'items', 'results', 'records'];
const isRow = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

/** Rows of one JSON document: an array, a GeoJSON FeatureCollection, or an object with a known list in it. */
export function jsonRows(doc: unknown): Row[] {
  if (Array.isArray(doc)) return doc.filter(isRow);
  if (isRow(doc)) {
    if (Array.isArray(doc.features)) {
      return doc.features.filter(isRow).map((f) => {
        const g = isRow(f.geometry) && f.geometry.type === 'Point' && Array.isArray(f.geometry.coordinates) ? f.geometry.coordinates : [];
        return { ...(f.id !== undefined ? { id: f.id } : {}), ...(isRow(f.properties) ? f.properties : {}), ...(g.length >= 2 ? { longitude: g[0], latitude: g[1] } : {}) };
      });
    }
    for (const k of LIST_KEYS) if (Array.isArray(doc[k])) return (doc[k] as unknown[]).filter(isRow);
  }
  throw new Error('No list of stations was found in the JSON file.');
}

export function readRows(text: string, format: EvcsFormat): Row[] {
  if (format === 'csv') return parseCsv(text);
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  return jsonRows(doc);
}

// ---------------------------------------------------------------- one row
const FIELDS: Record<string, string[]> = {
  externalId: ['stationid', 'externalid', 'externalsourceid', 'evcsid', 'registrationno', 'registrationnumber', 'referenceno', 'id'],
  name: ['stationname', 'evcsname', 'registeredname', 'nameofevcs', 'name'],
  operator: ['operator', 'operatorname', 'evcsprovider', 'provider', 'network'],
  address: ['address', 'completeaddress', 'fulladdress', 'location', 'streetaddress'],
  city: ['city', 'citymunicipality', 'municipality', 'municipalitycity'],
  province: ['province'],
  region: ['region'],
  lat: ['latitude', 'lat', 'gpslatitude'],
  lng: ['longitude', 'lng', 'lon', 'long', 'gpslongitude'],
  current: ['chargertype', 'chargingtype', 'chargingmode', 'evcsmode', 'currenttype', 'current'],
  connectors: ['connectors', 'connectortype', 'connectortypes', 'connector', 'chargingprotocol', 'chargingprotocols', 'plugtype', 'plugs'],
  powerKw: ['powerkw', 'power', 'ratedpower', 'ratedpowerkw', 'chargingpower', 'maxpowerkw', 'kw'],
  chargingPoints: ['chargingpoints', 'numberofchargingpoints', 'noofchargingpoints', 'chargepoints', 'quantity'],
  pricing: ['pricing', 'price', 'chargingfee', 'chargingfees', 'rate', 'rates'],
  operatingHours: ['operatinghours', 'openinghours', 'hours'],
  state: ['status', 'state', 'operationalstatus', 'registrationstatus'],
  sourceUrl: ['sourceurl', 'url', 'link'],
  sourceUpdatedAt: ['lastverifiedat', 'lastverified', 'verifiedat', 'updated', 'updatedat', 'sourceupdatedat', 'dateupdated'],
};

const EMPTY = /^(n\/?a|none|null|nil|unknown|tba|tbd|-+|not available|not listed)$/i;
const str = (v: unknown, max = 200): string | undefined => {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  // eslint-disable-next-line no-control-regex
  const t = String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t && !EMPTY.test(t) ? t.slice(0, max) : undefined;
};
const number = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  const m = str(v)?.replace(/,(?=\d{3}\b)/g, '').match(/^[-+]?\d+(\.\d+)?(?=\s*(kw|°)?$)/i);
  return m ? Number(m[0]) : undefined;
};

/** Text used to compare names: "SM City – Davao" and "sm city davao" are the same. */
export const evcsKey = (s: string | undefined): string =>
  (s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const PLUGS: [EvcsConnectorType, EvcsCurrent, RegExp][] = [
  ['BatterySwap', 'SWAP', /batter(y|ies)\s*-?\s*swap|swapping/i],
  ['CHAdeMO', 'DC', /chademo/i],
  ['CCS1', 'DC', /\bccs\s*-?(type\s*)?1\b|combo\s*1/i],
  ['CCS2', 'DC', /\bccs\s*-?(type\s*)?2\b|combo\s*2|type\s*2\s*combo/i],
  ['Type1', 'AC', /type\s*-?1\b|j1772/i],
  ['Type2', 'AC', /type\s*-?2\b|mennekes|iec\s*62196-2/i],
];
/** GB/T has an AC and a DC plug, so its current comes from the source or stays empty. */
const GBT = /gb\s*[/-]?\s*t\b/i;

const currentOf = (s: string | undefined): EvcsCurrent | undefined => {
  if (!s) return undefined;
  if (/swap/i.test(s)) return 'SWAP';
  const ac = /\bac\b|slow|level\s*[12]\b/i.test(s);
  const dc = /\bdc\b|fast|level\s*3\b/i.test(s);
  return ac === dc ? undefined : dc ? 'DC' : 'AC';
};

function connector(text: string, current: EvcsCurrent | undefined, issues: Set<EvcsIssue>): EvcsConnector {
  const plug = PLUGS.find(([, , re]) => re.test(text));
  const gbt = !plug && GBT.test(text);
  const power = text.match(/(\d+(?:\.\d+)?)\s*kw/i);
  const count = text.match(/(?:^|[\s(])(\d{1,3})\s*[x×](?=\s|$)/i) ?? text.match(/[x×]\s*(\d{1,3})\b/i);
  const c: EvcsConnector = { type: plug ? plug[0] : gbt ? 'GBT' : 'Other' };
  const cur = plug ? plug[1] : (currentOf(text) ?? current);
  if (cur) c.current = cur;
  if (power) c.powerKw = Number(power[1]);
  if (count && Number(count[1]) > 0) c.quantity = Number(count[1]);
  if (c.type === 'Other') { c.raw = text.slice(0, 60); issues.add('unknown_connector'); }
  return c;
}

function readConnectors(v: unknown, current: EvcsCurrent | undefined, issues: Set<EvcsIssue>): EvcsConnector[] {
  if (Array.isArray(v)) {
    return v.flatMap((x) => {
      if (!isRow(x)) return readConnectors(x, current, issues);
      const label = str(x.type ?? x.connector_type ?? x.connectorType);
      if (!label) return [];
      const c = connector(label === 'GBT' ? 'GB/T' : label, currentOf(str(x.current ?? x.current_type)) ?? current, issues);
      const kw = number(x.powerKw ?? x.power_kw);
      const n = number(x.quantity);
      return [{ ...c, ...(kw !== undefined ? { powerKw: kw } : {}), ...(n !== undefined ? { quantity: n } : {}) }];
    });
  }
  const t = str(v, 400);
  if (!t) return [];
  return t.replace(/gb\s*\/\s*t/gi, 'GBT').split(/\s*(?:[;,|/&+]|\band\b)\s*/i).filter(Boolean).map((p) => connector(p.replace(/\bGBT\b/i, 'GB/T'), current, issues));
}

const okPower = (c: EvcsConnector) => {
  if (c.powerKw === undefined) return true;
  if (!(c.powerKw > 0 && c.powerKw <= 1000)) return false;
  // Type 1 and Type 2 are AC plugs. 43 kW is the most a public AC charger gives.
  return !(c.current === 'AC' && c.powerKw > 43.5);
};

function hash(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x1000193;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ s.charCodeAt(i), 0x85ebca6b);
  }
  return ((a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0'));
}

function sourceDate(v: unknown): string | undefined {
  const m = str(v)?.match(/^(20\d\d)-(\d\d)-(\d\d)/);
  if (!m) return undefined;
  const t = Date.parse(`${m[0]}T00:00:00Z`);
  return Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== m[0] || t > Date.now() + 86_400_000 ? undefined : m[0];
}

/** One row → one record, or the reason it cannot be used. Only a missing name rejects a row. */
export function normalizeEvcsRow(row: Row): EvcsRecord | { reason: string } {
  const byKey = new Map(Object.entries(row).map(([k, v]) => [k.toLowerCase().replace(/[^a-z0-9]/g, ''), v]));
  const raw = (f: string) => FIELDS[f].map((k) => byKey.get(k)).find((v) => v !== undefined && v !== null && v !== '');
  const name = str(raw('name'), 160);
  if (!name) return { reason: 'no station name' };
  const issues = new Set<EvcsIssue>();
  const current = currentOf(str(raw('current')));

  let connectors = readConnectors(raw('connectors'), current, issues);
  if (!connectors.length && current === 'SWAP') connectors = [{ type: 'BatterySwap', current: 'SWAP' }];
  // One power and count column can only be given to a plug when the row has one kind of plug.
  const kw = number(raw('powerKw'));
  const points = number(raw('chargingPoints'));
  const chargingPoints = points !== undefined && Number.isInteger(points) && points > 0 && points <= 500 ? points : undefined;
  if (connectors.length === 1) connectors[0] = { ...(kw !== undefined ? { powerKw: kw } : {}), ...connectors[0] };
  connectors = connectors.map((c) => {
    if (okPower(c)) return c;
    issues.add('power_mismatch');
    const { powerKw: _bad, ...rest } = c;
    return rest;
  });

  const rec: EvcsRecord = { externalId: '', name, connectors, state: 'unknown', issues: [] };
  for (const f of ['operator', 'address', 'city', 'province', 'region', 'pricing', 'operatingHours'] as const) {
    const v = str(raw(f));
    if (v) rec[f] = v;
  }
  if (chargingPoints) rec.chargingPoints = chargingPoints;
  if (rec.operatingHours && /24\s*\/\s*7|24\s*-?\s*h(ou)?rs?\b/i.test(rec.operatingHours) && !/except|closed/i.test(rec.operatingHours)) rec.is24h = true;

  const rawLat = raw('lat');
  const rawLng = raw('lng');
  if (rawLat !== undefined || rawLng !== undefined) {
    const lat = number(rawLat);
    const lng = number(rawLng);
    if (lat !== undefined && lng !== undefined && lat > PH_BOX.minLat && lat < PH_BOX.maxLat && lng > PH_BOX.minLng && lng < PH_BOX.maxLng) {
      rec.lat = Math.round(lat * 1e6) / 1e6;
      rec.lng = Math.round(lng * 1e6) / 1e6;
    } else if (str(rawLat) || str(rawLng)) issues.add('invalid_coordinates');
  }

  const st = str(raw('state'))?.toLowerCase();
  if (st) rec.state = /permanent|closed|decommission|removed/.test(st) ? 'closed' : /inactive|not operat|non-?operat|suspend|expired|under|planned|maintenance/.test(st) ? 'inactive' : /active|operat|open|registered/.test(st) ? 'active' : 'unknown';
  if (str(byKey.get('access')) === 'customers') rec.access = 'customers';
  const url = str(raw('sourceUrl'), 500);
  if (url && /^https?:\/\/[^\s"'<>]+$/i.test(url)) rec.sourceUrl = url;
  const date = sourceDate(raw('sourceUpdatedAt'));
  if (date) rec.sourceUpdatedAt = date;

  const id = str(raw('externalId'), 120);
  if (id) rec.externalId = id;
  else {
    rec.externalId = `x-${hash([evcsKey(name), evcsKey(rec.address), evcsKey(rec.city), rec.lat?.toFixed(4), rec.lng?.toFixed(4)].join('|'))}`;
    issues.add('derived_id');
  }
  rec.issues = [...issues].sort();
  return rec;
}

/** Every row of a file. Rows of one station (same id and name) are joined; a reused id is refused. */
export function normalizeEvcsRows(rows: Row[], only?: string): EvcsParsed {
  if (rows.length > EVCS_MAX_ROWS) throw new Error(`The file has ${rows.length} rows. The limit is ${EVCS_MAX_ROWS}.`);
  const byId = new Map<string, EvcsRecord>();
  const rejected: EvcsRejected[] = [];
  let merged = 0;
  rows.forEach((r, i) => {
    const row = i + 1;
    // A file that names the source of each row (such as external-stations.json) must match the chosen source.
    if (only && typeof r.source === 'string' && r.source !== only) return void rejected.push({ row, reason: `belongs to source "${r.source.slice(0, 40)}"` });
    const rec = normalizeEvcsRow(r);
    if ('reason' in rec) return void rejected.push({ row, reason: rec.reason });
    const seen = byId.get(rec.externalId);
    if (!seen) return void byId.set(rec.externalId, rec);
    if (evcsKey(seen.name) !== evcsKey(rec.name)) return void rejected.push({ row, reason: `id "${rec.externalId}" is already used by another station` });
    merged++;
    const have = new Set(seen.connectors.map((c) => JSON.stringify(c)));
    seen.connectors.push(...rec.connectors.filter((c) => !have.has(JSON.stringify(c))));
    seen.issues = [...new Set([...seen.issues, ...rec.issues])].sort();
  });
  return { processed: rows.length, records: [...byId.values()], rejected, merged };
}

// ---------------------------------------------------------------- fetching from a permitted address
export interface EvcsFetchOptions {
  fetch: (url: string, init: { headers: Record<string, string>; redirect: 'manual' }) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  maxPages?: number;
  /** Pause between pages. */
  delayMs?: number;
  retries?: number;
  maxBytes?: number;
  /** ETag of the last complete sync: the source can answer "nothing changed". */
  etag?: string;
  log?: (line: string) => void;
}
export interface EvcsFetched {
  unchanged: boolean;
  rows: Row[];
  pages: number;
  etag?: string;
}

const nextPage = (doc: unknown, link: string | null): string | undefined => {
  const m = link?.match(/<([^>]+)>\s*;[^,]*rel="?next"?/i);
  if (m) return m[1];
  if (!isRow(doc)) return undefined;
  const links = isRow(doc.links) ? doc.links : {};
  return [doc.next, doc.next_page_url, links.next].find((v): v is string => typeof v === 'string' && v !== '');
};

/**
 * Reads every page of a feed the source has permitted. Follows only next links on the same https origin, waits
 * between pages, and retries 429 and 5xx with growing pauses. A refusal (401, 403) stops at once: it is never worked around.
 */
export async function fetchEvcs(start: string, o: EvcsFetchOptions): Promise<EvcsFetched> {
  const origin = new URL(start).origin;
  const { maxPages = 50, delayMs = 1000, retries = 3, maxBytes = 5_000_000, log = () => {} } = o;
  if (!origin.startsWith('https://')) throw new Error('The feed address must start with https://.');
  const rows: Row[] = [];
  const visited = new Set<string>();
  let url: string | undefined = start;
  let etag: string | undefined;
  let bytes = 0;
  while (url) {
    if (visited.has(url)) throw new Error('The feed links back to a page that was already read.');
    if (visited.size >= maxPages) throw new Error(`The feed has more than ${maxPages} pages.`);
    if (visited.size) await o.sleep(delayMs);
    let res: Response | undefined;
    for (let attempt = 0; ; attempt++) {
      let why: string;
      try {
        res = await o.fetch(url, { redirect: 'manual', headers: { Accept: 'application/json, application/geo+json, text/csv', ...(o.etag && !visited.size ? { 'If-None-Match': o.etag } : {}) } });
        if (res.status !== 429 && res.status < 500) break;
        why = `HTTP ${res.status}`;
      } catch {
        res = undefined;
        why = 'no answer';
      }
      if (attempt >= retries) throw new Error(`The feed did not answer after ${attempt + 1} tries (${why}).`);
      const asked = Number(res?.headers.get('retry-after'));
      const wait = asked > 0 ? asked * 1000 : delayMs * 2 ** (attempt + 1);
      if (wait > 60_000) throw new Error(`The feed asks to wait ${Math.round(wait / 1000)} seconds. Try again later.`);
      log(`${why}, waiting ${wait} ms`);
      await o.sleep(wait);
    }
    if (res.status === 304 && !visited.size) return { unchanged: true, rows: [], pages: 0, etag: o.etag };
    if (res.status === 401 || res.status === 403) throw new Error(`The source refused access (HTTP ${res.status}). Ask the source for access; do not work around it.`);
    if (!res.ok) throw new Error(`The feed answered HTTP ${res.status}.`);
    const text = await res.text();
    bytes += text.length;
    if (bytes > maxBytes) throw new Error('The feed is too large.');
    if (!visited.size) etag = res.headers.get('etag') ?? undefined;
    visited.add(url);
    let next: string | undefined;
    if (/csv/i.test(res.headers.get('content-type') ?? '')) {
      rows.push(...parseCsv(text));
      next = nextPage(undefined, res.headers.get('link'));
    } else {
      rows.push(...readRows(text, 'json'));
      // A plain list has no next link in it, so a large one is not read twice.
      next = nextPage(/^\s*\[/.test(text) ? undefined : JSON.parse(text), res.headers.get('link'));
    }
    if (rows.length > EVCS_MAX_ROWS) throw new Error(`The feed has more than ${EVCS_MAX_ROWS} rows.`);
    log(`page ${visited.size}: ${rows.length} rows so far`);
    if (next) {
      const n: URL = new URL(next, url);
      if (n.origin !== origin) throw new Error('The feed points to another website for its next page.');
      url = n.href;
    } else url = undefined;
  }
  return { unchanged: false, rows, pages: visited.size, etag };
}

// ---------------------------------------------------------------- writing files
const CSV_COLUMNS = ['station_id', 'station_name', 'operator', 'address', 'city', 'province', 'region', 'latitude', 'longitude', 'charger_type', 'connector_type', 'power_kw', 'charging_points', 'pricing', 'operating_hours', 'status', 'source_url', 'source_name', 'last_verified_at'] as const;

/** The columns of the CSV and the properties of the GeoJSON export. */
export function evcsFlat(r: Omit<EvcsRecord, 'issues'>, sourceName: string): Record<(typeof CSV_COLUMNS)[number], string | number | undefined> {
  const kw = r.connectors.map((c) => c.powerKw).filter((x): x is number => x !== undefined);
  return {
    station_id: r.externalId, station_name: r.name, operator: r.operator, address: r.address, city: r.city, province: r.province, region: r.region,
    latitude: r.lat, longitude: r.lng, charger_type: [...new Set(r.connectors.map((c) => c.current).filter(Boolean))].join('/') || undefined,
    connector_type: r.connectors.map((c) => [c.quantity && `${c.quantity}x`, c.type === 'Other' ? c.raw : c.type, c.powerKw && `${c.powerKw} kW`].filter(Boolean).join(' ')).join('; ') || undefined,
    power_kw: kw.length ? Math.max(...kw) : undefined, charging_points: r.chargingPoints, pricing: r.pricing, operating_hours: r.operatingHours,
    status: r.state === 'unknown' ? undefined : r.state, source_url: r.sourceUrl, source_name: sourceName, last_verified_at: r.sourceUpdatedAt,
  };
}

const csvCell = (v: string | number | undefined) => {
  if (v === undefined) return '';
  // A text cell that starts like a formula would run in a spreadsheet.
  const t = typeof v === 'string' && /^[=+\-@\t]/.test(v) ? `'${v}` : String(v);
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export function toEvcsFile(list: { record: Omit<EvcsRecord, 'issues'>; source: string }[], format: EvcsFormat): string {
  const flat = list.map((x) => evcsFlat(x.record, x.source));
  if (format === 'csv') return [CSV_COLUMNS.join(','), ...flat.map((f) => CSV_COLUMNS.map((c) => csvCell(f[c])).join(','))].join('\r\n') + '\r\n';
  if (format === 'json') return JSON.stringify(flat, null, 1) + '\n';
  // GeoJSON allows a null geometry for a place without coordinates.
  return JSON.stringify({ type: 'FeatureCollection', features: flat.map((f) => ({ type: 'Feature', id: f.station_id, geometry: f.latitude === undefined ? null : { type: 'Point', coordinates: [f.longitude, f.latitude] }, properties: f })) }, null, 1) + '\n';
}

// ---------------------------------------------------------------- API shapes
export type EvcsLicense = 'unknown' | 'requested' | 'permitted' | 'denied';
export type EvcsVerification = 'source_listed' | 'operator_verified';

export interface EvcsPublicStation extends Omit<EvcsRecord, 'issues'> {
  id: string;
  source: string;
  verification: EvcsVerification;
  confidence: number;
  verifiedAt?: string;
}
export interface EvcsPublicSource {
  id: string;
  name: string;
  license?: string;
  attribution?: string;
  url?: string;
  /** False until a file was imported: the app then keeps using its built-in copy of that source. */
  imported: boolean;
}
export interface EvcsPublicPage {
  sources: EvcsPublicSource[];
  stations: EvcsPublicStation[];
  next?: string;
}
export interface EvcsSource {
  id: string;
  name: string;
  url?: string;
  license?: string;
  licenseStatus: EvcsLicense;
  licenseEvidence?: string;
  attribution?: string;
  feedUrl?: string;
  lastSyncAt?: string;
  syncStatus: 'never' | 'ok' | 'partial' | 'failed';
  stations: number;
}
export interface EvcsImportLog {
  id: string;
  at: string;
  source: string;
  origin: string;
  processed: number;
  created: number;
  updated: number;
  unchanged: number;
  rejected: number;
  missing: number;
  errors: EvcsRejected[];
}
export interface EvcsImportResult extends Omit<EvcsImportLog, 'id' | 'at' | 'source' | 'origin'> {
  dryRun: boolean;
  suspected: number;
  withCoordinates: number;
}
export interface EvcsReport {
  id: string;
  at: string;
  kind: 'correction' | 'suggestion';
  stationId?: string;
  stationName?: string;
  message?: string;
  fields: Partial<Record<EvcsEditable, string | number>>;
  status: 'pending' | 'approved' | 'rejected';
  note?: string;
}
/** What a driver may propose and an administrator may approve. */
export type EvcsEditable = 'name' | 'operator' | 'address' | 'city' | 'province' | 'lat' | 'lng' | 'state';
export interface EvcsOverview {
  sources: EvcsSource[];
  counts: { total: number; published: number; withCoordinates: number; verified: number; duplicates: number; pendingReports: number };
  flags: Record<string, number>;
  logs: EvcsImportLog[];
  reports: EvcsReport[];
}
export interface EvcsAdminStation extends Omit<EvcsPublicStation, 'verification'> {
  verification: EvcsVerification;
  hidden: boolean;
  flags: string[];
  duplicateState: 'none' | 'suspected' | 'confirmed' | 'dismissed';
  duplicateOf?: { id: string; name: string; onAchargex: boolean };
  updatedAt: string;
}
