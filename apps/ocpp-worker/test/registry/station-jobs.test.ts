/** Monthly station update (src/station-jobs.ts) against a mocked Supabase and a mocked Open Charge Map. When it is due and what is refused is SQL (supabase/tests/evcs_test.sql). */
import { env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from '../../src/env';
import { runStationJobs } from '../../src/station-jobs';
import { sb, withToken } from './support';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  expect(fetchMock.pendingInterceptors().filter((i) => !i.persist).map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const on = { ...env, STATION_JOBS: 'true', OPENCHARGEMAP_KEY: 'test-key' } as Env;
const HOUR = Date.parse('2027-01-02T03:00:10Z');
const begin = (answer: object) => sb('POST', '/rest/v1/rpc/ocpp_worker_evcs_update_begin', answer, { body: withToken });
const end = () => {
  const box: { body?: Record<string, unknown> } = {};
  sb('POST', '/rest/v1/rpc/ocpp_worker_evcs_update_end', { created: 1 }, { body: (b) => { box.body = b; return withToken(b); } });
  return box;
};
const source = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  fetchMock.get('https://api.openchargemap.io').intercept({ method: 'GET', path: (p: string) => p.startsWith('/v3/poi?') && p.includes('countrycode=PH'), headers: (h) => Object.entries(h).some(([k, v]) => k.toLowerCase() === 'x-api-key' && v === 'test-key') }).reply(status, typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers } });
const poi = (o: object = {}) => ({
  ID: 1, DataProvider: { License: 'CC BY 4.0', IsOpenDataLicensed: true }, UsageType: { Title: 'Public' }, StatusType: { IsOperational: true }, SubmissionStatus: { IsLive: true },
  AddressInfo: { Title: 'Test Mall', Town: 'Pasig', Latitude: 14.58, Longitude: 121.06 }, Connections: [{ ConnectionType: { Title: 'CCS (Type 2)' }, CurrentType: { Title: 'DC' }, PowerKW: 60, Quantity: 2 }], ...o,
});

describe('monthly station update', () => {
  it('does nothing when off, without the key, or between the hours', async () => {
    expect(await runStationJobs({ ...on, STATION_JOBS: 'false' } as Env, HOUR)).toEqual({ ran: false });
    expect(await runStationJobs({ ...on, OPENCHARGEMAP_KEY: undefined } as Env, HOUR)).toEqual({ ran: false });
    expect(await runStationJobs(on, HOUR + 5 * 60_000)).toEqual({ ran: false });
  });

  it('asks nobody when it is not due', async () => {
    begin({ due: false });
    expect(await runStationJobs(on, HOUR)).toEqual({ ran: false });
  });

  it('saves the public, open stations as one full list', async () => {
    begin({ due: true });
    source(200, [poi(), poi({ ID: 2, UsageType: { Title: 'Private - Restricted Access' } }), poi({ ID: 3, DataProvider: { License: 'Other', IsOpenDataLicensed: false } })], { etag: '"v2"' });
    const sent = end();
    expect(await runStationJobs(on, HOUR)).toEqual({ ran: true, result: { created: 1 } });
    expect(sent.body).toMatchObject({ p_error: null, p_processed: 3, p_etag: '"v2"', p_rejected: [] });
    expect(sent.body!.p_records).toMatchObject([{ externalId: 'ocm-1', name: 'Test Mall', lat: 14.58, lng: 121.06, state: 'active', connectors: [{ type: 'CCS2', current: 'DC', powerKw: 60, quantity: 2 }] }]);
    expect(JSON.stringify(sent.body)).not.toContain('test-key');
  });

  it('records no change', async () => {
    begin({ due: true, etag: '"v1"' });
    source(304, '');
    const sent = end();
    await runStationJobs(on, HOUR);
    expect(sent.body).toMatchObject({ p_records: null, p_error: null });
  });

  it('reports a refusal once and does not try again', async () => {
    begin({ due: true });
    source(403, 'no');
    const sent = end();
    expect((await runStationJobs(on, HOUR)).error).toMatch(/refused access/);
    expect(sent.body).toMatchObject({ p_records: null });
    expect(sent.body!.p_error).toMatch(/HTTP 403/);
  });

  it('never saves an empty list', async () => {
    begin({ due: true });
    source(200, []);
    const sent = end();
    await runStationJobs(on, HOUR);
    expect(sent.body!.p_error).toMatch(/no station/i);
  });
});
