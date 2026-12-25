/** Directory API (src/evcs-api.ts) against a mocked Supabase. Roles, permission and field rules are SQL (supabase/tests/evcs_test.sql). */
import { fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { api, asUser, sb, withToken } from './support';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  expect(fetchMock.pendingInterceptors().filter((i) => !i.persist).map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const rpc = (name: string) => `/rest/v1/rpc/${name}`;
const ID = '11111111-1111-4111-8111-111111111111';
const post = (path: string, body: unknown) => api(path, { method: 'POST', body });
const summary = { dryRun: true, processed: 2, created: 1, updated: 0, unchanged: 0, rejected: 1, missing: 0, suspected: 0, withCoordinates: 1, errors: [] };

describe('for drivers', () => {
  it('anyone reads the directory, page by page, without the Worker token', async () => {
    sb('POST', rpc('cf_evcs_stations'), { sources: [], stations: [] }, { headers: (h) => !String(h.authorization ?? '').includes('.'), body: (b) => b.p_after === ID && !('p_token' in b) });
    const res = await api(`/api/directory?after=${ID}`, { auth: false });
    expect([res.status, await res.json()]).toEqual([200, { sources: [], stations: [] }]);
    expect((await api('/api/directory?after=1;drop', { auth: false })).status).toBe(400);
  });

  it('a report needs a session and is passed on as the driver', async () => {
    expect((await api('/api/directory/reports', { method: 'POST', body: {}, auth: false })).status).toBe(401);
    sb('POST', rpc('cf_evcs_report'), { id: ID, status: 'pending' }, { headers: asUser, body: (b) => withToken(b) && b.p_kind === 'correction' && b.p_station === ID && b.p_message === 'Closed' && JSON.stringify(b.p_fields) === '{"state":"closed"}' });
    expect((await post('/api/directory/reports', { kind: 'correction', stationId: ID, fields: { state: 'closed' }, message: 'Closed' })).status).toBe(200);
    expect((await post('/api/directory/reports', { kind: 'correction', stationId: 'x' })).status).toBe(404);
    expect((await post('/api/directory/reports', { message: 'x'.repeat(9000) })).status).toBe(413);
  });
});

describe('for Control', () => {
  it('needs a session, and shows the SQL refusal of a role', async () => {
    expect((await api('/api/control/directory', { auth: false })).status).toBe(401);
    sb('POST', rpc('cf_control_evcs'), { code: '42501', message: 'operators only' }, { status: 403, headers: asUser, body: withToken });
    expect((await api('/api/control/directory')).status).toBe(403);
  });

  it('passes search, flag and page on, bounded', async () => {
    sb('POST', rpc('cf_control_evcs_stations'), { total: 0, rows: [] }, { body: (b) => b.p_q === 'sm' && b.p_source === 'osm' && b.p_flag === 'missing_power' && b.p_offset === 50 && b.p_limit === 50 });
    expect((await api('/api/control/directory/stations?q=sm&source=osm&flag=missing_power&offset=50&limit=-1')).status).toBe(200);
    expect((await api('/api/control/directory/stations?source=../x')).status).toBe(400);
  });

  it('reads a CSV file, sends clean records, and only checks unless told to save', async () => {
    let sent: Record<string, unknown> = {};
    sb('POST', rpc('cf_admin_evcs_import'), summary, { headers: asUser, body: (b) => { sent = b; return withToken(b); } });
    const res = await post('/api/control/directory/import', { source: 'osm', format: 'csv', filename: 'list.csv', text: 'id,name,latitude,longitude,connector_type\n1,Test one,14.5,121,CCS2\n2,,,,\n' });
    expect(res.status).toBe(200);
    expect(sent).toMatchObject({ p_source: 'osm', p_dry: true, p_full: false, p_origin: 'list.csv', p_processed: 2, p_rejected: [{ row: 2, reason: 'no station name' }] });
    expect(sent.p_records).toEqual([{ externalId: '1', name: 'Test one', lat: 14.5, lng: 121, connectors: [{ type: 'CCS2', current: 'DC' }], state: 'unknown', issues: [] }]);
  });

  it('explains a file it cannot read, before the database is asked', async () => {
    const bad = async (b: object) => ((await (await post('/api/control/directory/import', { source: 'osm', format: 'json', ...b })).json()) as { error: string }).error;
    expect(await bad({ text: '{' })).toMatch(/not valid JSON/);
    expect(await bad({ text: '[{"x":1}]' })).toMatch(/No row can be used. First problem: no station name/);
    expect(await bad({ format: 'xlsx', text: '' })).toMatch(/CSV, JSON or GeoJSON/);
  });

  it('checks ids and the decision', async () => {
    expect((await post('/api/control/directory/stations/x', { action: 'hide' })).status).toBe(404);
    expect((await post(`/api/control/directory/reports/${ID}`, {})).status).toBe(400);
    sb('POST', rpc('cf_admin_evcs_report_decide'), { id: ID, status: 'approved' }, { headers: asUser, body: (b) => b.p_approve === true && b.p_report === ID });
    expect((await post(`/api/control/directory/reports/${ID}`, { approve: true })).status).toBe(200);
  });
});

describe('sync', () => {
  const feed = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    fetchMock.get('https://feed.test').intercept({ method: 'GET', path: '/list' }).reply(status, typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers } });
  const begin = () => sb('POST', rpc('cf_admin_evcs_sync_begin'), { feedUrl: 'https://feed.test/list' }, { headers: asUser, body: withToken });

  it('fetches nothing when SQL refuses, for example without permission', async () => {
    sb('POST', rpc('cf_admin_evcs_sync_begin'), { code: '55000', message: 'Record the permission of this source first.' }, { status: 400 });
    const res = await post('/api/control/directory/sync', { source: 'doe-evindustry' });
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'Record the permission of this source first.']);
  });

  it('imports the whole feed and keeps its version', async () => {
    begin();
    feed(200, [{ id: '1', name: 'Test one' }], { etag: '"v2"' });
    sb('POST', rpc('cf_admin_evcs_import'), { ...summary, dryRun: false }, { body: (b) => b.p_full === true && b.p_dry === false && b.p_etag === '"v2"' && b.p_origin === 'sync' });
    expect((await post('/api/control/directory/sync', { source: 'osm' })).status).toBe(200);
  });

  it('records a refusal by the source and does not try again', async () => {
    begin();
    feed(403, 'blocked');
    sb('POST', rpc('cf_admin_evcs_sync_end'), { unchanged: false }, { body: (b) => /refused access \(HTTP 403\)/.test(String(b.p_error)) });
    expect((await post('/api/control/directory/sync', { source: 'osm' })).status).toBe(502);
  });
});
