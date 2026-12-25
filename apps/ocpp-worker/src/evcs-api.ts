/**
 * Directory of stations that AChargeX does not run (migration 0032, docs/EVCS_API.md).
 *
 *   GET  /api/directory?after=:id                 public, 500 at a time
 *   POST /api/directory/reports                   signed in: wrong information, or a station we do not have
 *   GET  /api/control/directory                   operator: sources, counts, import log, reports
 *   GET  /api/control/directory/stations          operator: q, source, flag, offset, limit
 *   POST /api/control/directory/import            admin: { source, format, text, filename, full, dryRun }
 *   POST /api/control/directory/sync              admin: { source } reads the permitted feed of that source
 *   POST /api/control/directory/sources           admin: a source and the proof of its permission
 *   POST /api/control/directory/stations/:id      admin: { action, fields?, note? }
 *   POST /api/control/directory/reports/:id       admin: { approve, note? }
 *
 * Roles, permission of the source and field rules are in SQL. Nothing here reads or changes a charger.
 */
import { type EvcsFormat, type EvcsParsed, fetchEvcs, normalizeEvcsRows, readRows } from '@achargex/shared';
import { ApiError, type Caller, type Json, readJsonBody, requireCaller, rest } from './api-common';
import type { Env } from './env';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const MAX_FILE = 5 * 1024 * 1024;

const rpc = (env: Env, name: string, caller: Caller, body: Json) =>
  rest(env, `rpc/${name}`, { jwt: caller.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN, ...body } });
const text = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null);
const object = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const sourceId = (v: unknown): string => {
  if (typeof v !== 'string' || !SOURCE.test(v)) throw new ApiError(400, 'Choose a source.', 'invalid');
  return v;
};

/** Public and driver calls. Returns undefined when the path is not one of them. */
export async function evcsRoute(request: Request, env: Env, path: string): Promise<unknown> {
  if (path === '/api/directory' && request.method === 'GET') {
    const after = new URL(request.url).searchParams.get('after');
    if (after && !UUID.test(after)) throw new ApiError(400, 'Invalid page.', 'invalid');
    return rest(env, 'rpc/cf_evcs_stations', { method: 'POST', body: { p_after: after } });
  }
  if (path === '/api/directory/reports' && request.method === 'POST') {
    const caller = requireCaller(request);
    const b = await readJsonBody(request, 8 * 1024);
    const station = b.stationId ?? null;
    if (station !== null && !(typeof station === 'string' && UUID.test(station))) throw new ApiError(404, 'Station not found.', 'not_found');
    return rpc(env, 'cf_evcs_report', caller, { p_kind: text(b.kind, 20), p_station: station, p_fields: object(b.fields), p_message: text(b.message, 501) });
  }
  return undefined;
}

function parse(read: () => EvcsParsed): EvcsParsed {
  try {
    const out = read();
    if (!out.records.length) throw new Error(out.rejected.length ? `No row can be used. First problem: ${out.rejected[0].reason}.` : 'There are no stations in it.');
    return out;
  } catch (e) {
    throw new ApiError(400, (e as Error).message, 'invalid');
  }
}

const importRecords = (env: Env, caller: Caller, source: string, p: EvcsParsed, o: { origin: string; full: boolean; dryRun: boolean; etag?: string }) =>
  rpc(env, 'cf_admin_evcs_import', caller, {
    p_source: source, p_records: p.records, p_rejected: p.rejected, p_processed: p.processed, p_origin: o.origin, p_full: o.full, p_dry: o.dryRun, p_etag: o.etag ?? null,
  });

async function sync(env: Env, caller: Caller, source: string): Promise<unknown> {
  // SQL checks the role, the recorded permission and the 15 minute pause before anything is fetched.
  const start = (await rpc(env, 'cf_admin_evcs_sync_begin', caller, { p_source: source })) as { feedUrl: string; etag?: string };
  try {
    const got = await fetchEvcs(start.feedUrl, {
      fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      maxPages: 20,
      retries: 2,
      etag: start.etag,
    });
    if (got.unchanged) return await rpc(env, 'cf_admin_evcs_sync_end', caller, { p_source: source, p_error: null });
    return await importRecords(env, caller, source, parse(() => normalizeEvcsRows(got.rows, source)), { origin: 'sync', full: true, dryRun: false, etag: got.etag });
  } catch (e) {
    const message = (e as Error).message.slice(0, 300);
    await rpc(env, 'cf_admin_evcs_sync_end', caller, { p_source: source, p_error: message }).catch(() => undefined);
    throw e instanceof ApiError ? e : new ApiError(502, message, 'upstream');
  }
}

/** Control calls: the caller is signed in; SQL checks the role. */
export async function evcsControlRoute(request: Request, env: Env, path: string, caller: Caller): Promise<unknown> {
  const m = request.method;
  const at = path.slice('/api/control/directory'.length);
  if (m === 'GET' && at === '') return rpc(env, 'cf_control_evcs', caller, {});
  if (m === 'GET' && at === '/stations') {
    const q = new URL(request.url).searchParams;
    const int = (k: string, d: number) => (/^\d{1,6}$/.test(q.get(k) ?? '') ? Number(q.get(k)) : d);
    return rpc(env, 'cf_control_evcs_stations', caller, {
      p_q: text(q.get('q'), 80), p_source: q.get('source') ? sourceId(q.get('source')) : null, p_flag: text(q.get('flag'), 40) || null, p_offset: int('offset', 0), p_limit: int('limit', 50),
    });
  }
  if (m === 'POST' && at === '/import') {
    const b = await readJsonBody(request, MAX_FILE);
    const source = sourceId(b.source);
    const format = b.format as EvcsFormat;
    if (!['csv', 'json', 'geojson'].includes(format) || typeof b.text !== 'string') throw new ApiError(400, 'Choose a CSV, JSON or GeoJSON file.', 'invalid');
    return importRecords(env, caller, source, parse(() => normalizeEvcsRows(readRows(b.text as string, format), source)), {
      origin: text(b.filename, 200) ?? 'file', full: b.full === true, dryRun: b.dryRun !== false,
    });
  }
  if (m === 'POST' && at === '/sync') return sync(env, caller, sourceId((await readJsonBody(request, 1024)).source));
  if (m === 'POST' && at === '/sources') {
    const b = await readJsonBody(request, 8 * 1024);
    return rpc(env, 'cf_admin_evcs_source_set', caller, {
      p_source: sourceId(b.id), p_name: text(b.name, 81), p_url: text(b.url, 501), p_license: text(b.license, 121), p_status: text(b.licenseStatus, 20),
      p_evidence: text(b.licenseEvidence, 501), p_attribution: text(b.attribution, 201), p_feed_url: text(b.feedUrl, 501),
    });
  }
  const one = at.match(/^\/(stations|reports)\/([^/]+)$/);
  if (m === 'POST' && one) {
    if (!UUID.test(one[2])) throw new ApiError(404, one[1] === 'stations' ? 'Station not found.' : 'Report not found.', 'not_found');
    const b = await readJsonBody(request, 8 * 1024);
    if (one[1] === 'stations') return rpc(env, 'cf_admin_evcs_station_set', caller, { p_station: one[2], p_action: text(b.action, 20), p_fields: object(b.fields), p_note: text(b.note, 300) });
    if (typeof b.approve !== 'boolean') throw new ApiError(400, 'approve must be true or false.', 'invalid');
    return rpc(env, 'cf_admin_evcs_report_decide', caller, { p_report: one[2], p_approve: b.approve, p_note: text(b.note, 201) });
  }
  throw new ApiError(404, 'Not found.', 'not_found');
}
