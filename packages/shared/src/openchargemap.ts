/**
 * Reads the answer of the Open Charge Map API (v3/poi). Used by scripts/openchargemap.mts for the copy built into the app and by the
 * Worker for the monthly update. Rules: docs/research/EXTERNAL_STATIONS.md.
 */
export const OPEN_CHARGE_MAP_URL = 'https://api.openchargemap.io/v3/poi?countrycode=PH&maxresults=5000&compact=false&verbose=false';

type Named = { ID?: number; Title?: string } | null;
export interface OpenChargeMapPoi {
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

/** Places a driver may use. "Private - Restricted Access" and private owners are left out. */
const PUBLIC = /^Public\b/;
const CUSTOMERS = 'Private - For Staff, Visitors or Customers';
const PLUGS: [RegExp, string][] = [[/^CCS \(Type 2\)/, 'CCS2'], [/^CCS \(Type 1\)/, 'CCS1'], [/^CHAdeMO/, 'CHAdeMO'], [/^Type 2 /, 'Type2'], [/^Type 1 /, 'Type1'], [/^GB-T/, 'GBT'], [/Tesla/, 'Tesla']];
const TYPOS: Record<string, string> = { 'Meto Manila': 'Metro Manila', 'Metro Manla': 'Metro Manila' };
const text = (s?: string | null) => s?.replace(/\s+/g, ' ').trim() || undefined;

/** Rows for normalizeEvcsRows. Leaves out what is private, not operating, or without an open licence. */
export function openChargeMapRows(pois: OpenChargeMapPoi[]) {
  const skipped: Record<string, number> = {};
  const skip = (why: string) => void (skipped[why] = (skipped[why] ?? 0) + 1);
  const rows = pois.flatMap((p) => {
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
  return { rows, skipped };
}
