/** Stations in these tests are made up. They show how files are read, not where chargers are. */
import { describe, expect, it, vi } from 'vitest';
import { type EvcsRecord, fetchEvcs, normalizeEvcsRow, normalizeEvcsRows, parseCsv, readRows, toEvcsFile } from './evcs';

const one = (row: Record<string, unknown>) => normalizeEvcsRow({ station_name: 'Test station', ...row }) as EvcsRecord;

describe('reading files', () => {
  it('reads CSV with quotes, commas, line breaks, a BOM and blank lines', () => {
    expect(parseCsv('\uFEFFname,address\r\n"Mall ""A""","1 Main St,\nPasig"\r\n\r\nB,\r\n')).toEqual([
      { name: 'Mall "A"', address: '1 Main St,\nPasig' },
      { name: 'B', address: '' },
    ]);
    expect(() => parseCsv('name\n"open')).toThrow(/quote/);
  });

  it('reads arrays, wrapped lists and GeoJSON (longitude first)', () => {
    expect(readRows('[{"name":"A"},3]', 'json')).toEqual([{ name: 'A' }]);
    expect(readRows('{"data":[{"name":"A"}]}', 'json')).toHaveLength(1);
    const g = readRows(JSON.stringify({ type: 'FeatureCollection', features: [{ id: 'n1', geometry: { type: 'Point', coordinates: [121.05, 14.55] }, properties: { name: 'A' } }] }), 'geojson');
    expect(normalizeEvcsRow(g[0])).toMatchObject({ externalId: 'n1', lat: 14.55, lng: 121.05 });
    expect(() => readRows('{"x":1}', 'json')).toThrow(/No list/);
    expect(() => readRows('{', 'json')).toThrow(/not valid JSON/);
  });
});

describe('one row', () => {
  it('fills only what the source says', () => {
    expect(one({ station_id: '7', operator: 'N/A', address: ' - ', city: '', pricing: 'TBA' })).toEqual({ externalId: '7', name: 'Test station', connectors: [], state: 'unknown', issues: [] });
    expect(normalizeEvcsRow({ name: '  ' })).toEqual({ reason: 'no station name' });
  });

  it('refuses coordinates that are wrong and keeps the station', () => {
    for (const [lat, lng] of [[0, 0], [121.05, 14.55], [14.5, 200], ['abc', '121'], ['14.55', '']]) {
      const r = one({ latitude: lat, longitude: lng });
      expect([r.lat, r.lng, r.issues.includes('invalid_coordinates')], `${lat},${lng}`).toEqual([undefined, undefined, true]);
    }
    expect(one({ latitude: '14.5512345', longitude: '121.05' })).toMatchObject({ lat: 14.551235, lng: 121.05 });
    expect(one({ latitude: '', longitude: '' }).issues).not.toContain('invalid_coordinates');
  });

  it('knows the plugs, and says when it does not', () => {
    const types = (s: string) => one({ connector_type: s }).connectors.map((c) => [c.type, c.current]);
    expect(types('CCS2; Type 2 / CHAdeMO')).toEqual([['CCS2', 'DC'], ['Type2', 'AC'], ['CHAdeMO', 'DC']]);
    expect(types('CCS Type 2')).toEqual([['CCS2', 'DC']]);
    expect(types('GB/T')).toEqual([['GBT', undefined]]);
    expect(one({ connector_type: 'GB/T', charger_type: 'DC Fast' }).connectors).toEqual([{ type: 'GBT', current: 'DC' }]);
    expect(one({ charger_type: 'Battery Swap' }).connectors).toEqual([{ type: 'BatterySwap', current: 'SWAP' }]);
    const odd = one({ connector_type: 'Wall plug' });
    expect(odd.connectors).toEqual([{ type: 'Other', raw: 'Wall plug' }]);
    expect(odd.issues).toContain('unknown_connector');
    expect(one({ charger_type: 'AC/DC' }).connectors).toEqual([]);
  });

  it("reads the words of DOE's station map", () => {
    const doe = (mode: string, protocol: string) => {
      const r = one({ 'EVCS mode': mode, 'Charging Protocol': protocol });
      return [r.connectors, r.issues.includes('unknown_connector')];
    };
    expect(doe('Mode 4 (DC)', 'CHAdeMO, CCS Combo 2')).toEqual([[{ type: 'CHAdeMO', current: 'DC' }, { type: 'CCS2', current: 'DC' }], false]);
    expect(doe('Mode 3 (AC)', 'Type 2')).toEqual([[{ type: 'Type2', current: 'AC' }], false]);
    expect(doe('Mode 3 (AC)', 'GB/T AC')).toEqual([[{ type: 'GBT', current: 'AC' }], false]);
  });

  it('gives power and count to a plug only when that is certain', () => {
    expect(one({ connector_type: '2x CCS2 60kW, Type 2 22 kW' }).connectors).toEqual([{ type: 'CCS2', current: 'DC', powerKw: 60, quantity: 2 }, { type: 'Type2', current: 'AC', powerKw: 22 }]);
    expect(one({ connector_type: 'CCS2', power_kw: '60 kW', charging_points: 4 })).toMatchObject({ chargingPoints: 4, connectors: [{ type: 'CCS2', powerKw: 60 }] });
    expect(one({ connector_type: 'CCS2', charging_points: 4 }).connectors[0].quantity).toBeUndefined();
    expect(one({ connector_type: 'CCS2, Type 2', power_kw: 60 }).connectors.map((c) => c.powerKw)).toEqual([undefined, undefined]);
    const bad = one({ connector_type: 'Type 2', power_kw: 150 });
    expect([bad.connectors[0].powerKw, bad.issues.includes('power_mismatch')]).toEqual([undefined, true]);
    expect(one({ connector_type: 'CCS2', power_kw: '60-120' }).connectors[0].powerKw).toBeUndefined();
  });

  it('keeps status, hours and dates honest', () => {
    expect(['Operational', 'Not operational', 'Permanently closed', 'Active', 'Inactive', '?'].map((status) => one({ status }).state)).toEqual(['active', 'inactive', 'closed', 'active', 'inactive', 'unknown']);
    expect([one({ operating_hours: '24/7' }).is24h, one({ operating_hours: '10:00-21:00' }).is24h]).toEqual([true, undefined]);
    expect(['2026-07-22T01:00:00Z', '2026-02-31', '22/07/2026', '2999-01-01'].map((d) => one({ last_verified_at: d }).sourceUpdatedAt)).toEqual(['2026-07-22', undefined, undefined, undefined]);
    expect(one({ source_url: 'javascript:alert(1)' }).sourceUrl).toBeUndefined();
  });
});

describe('a whole file', () => {
  it('joins the rows of one station, refuses a reused id and rows of another source', () => {
    const p = normalizeEvcsRows([
      { id: '1', name: 'SM – Pasig', connector_type: 'CCS2' }, { id: '1', name: 'sm pasig', connector_type: 'Type 2' }, { id: '1', name: 'Another', connector_type: 'Type 2' },
      { name: '' }, { id: '2', name: 'B', source: 'overture' },
    ], 'osm');
    expect(p).toMatchObject({ processed: 5, merged: 1 });
    expect(p.records.map((r) => [r.externalId, r.connectors.length])).toEqual([['1', 2]]);
    expect(p.rejected.map((r) => r.row)).toEqual([3, 4, 5]);
  });

  it('makes the same id again for a row without one', () => {
    const row = { name: 'No id', city: 'Davao City', latitude: 7.07, longitude: 125.6 };
    const [a, b] = [normalizeEvcsRow(row) as EvcsRecord, normalizeEvcsRow({ ...row, name: 'NO  ID' }) as EvcsRecord];
    expect(a.externalId).toMatch(/^x-[0-9a-f]{16}$/);
    expect(b.externalId).toBe(a.externalId);
    expect((normalizeEvcsRow({ ...row, city: 'Cebu City' }) as EvcsRecord).externalId).not.toBe(a.externalId);
    expect(a.issues).toEqual(['derived_id']);
    expect(normalizeEvcsRows([row, row])).toMatchObject({ merged: 1, records: [{ name: 'No id' }] });
  });

  it('refuses a file that is too long', () => expect(() => normalizeEvcsRows(Array(5001).fill({ name: 'x' }))).toThrow(/5001 rows/));

  it('writes CSV, JSON and GeoJSON that read back the same', () => {
    const rec = one({ id: 'a1', operator: 'Volt, Inc', latitude: 14.5, longitude: 121, connector_type: '2x CCS2 60 kW; Type 2', operating_hours: '24/7' });
    const none = one({ id: 'a2' });
    const list = [rec, none].map((record) => ({ record, source: 'Test source' }));
    for (const f of ['csv', 'json', 'geojson'] as const) {
      const back = normalizeEvcsRows(readRows(toEvcsFile(list, f), f)).records;
      expect(back, f).toEqual([rec, none]);
    }
    const formula = { ...none, name: '=HYPERLINK("http://x")' };
    expect(toEvcsFile([{ record: formula, source: 's' }], 'csv')).toContain(`"'=HYPERLINK(""http://x"")"`);
  });
});

describe('reading a permitted feed', () => {
  const page = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { headers: { 'content-type': 'application/json' }, ...init });
  const run = (answers: (Response | Error)[], o: Partial<Parameters<typeof fetchEvcs>[1]> = {}) => {
    const urls: string[] = [];
    const waits: number[] = [];
    const fetch = vi.fn(async (url: string) => {
      urls.push(url);
      const a = answers.shift()!;
      if (a instanceof Error) throw a;
      return a;
    });
    return { urls, waits, fetch, done: fetchEvcs('https://feed.test/list', { fetch, sleep: async (ms) => void waits.push(ms), delayMs: 100, ...o }) };
  };

  it('reads every page and waits between them', async () => {
    const r = run([page({ data: [{ name: 'A' }], next: '/list?p=2' }), page([{ name: 'B' }], { headers: { link: '</list?p=3>; rel="next"' } }), page([{ name: 'C' }])]);
    expect(await r.done).toMatchObject({ pages: 3, rows: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] });
    expect([r.urls, r.waits]).toEqual([['https://feed.test/list', 'https://feed.test/list?p=2', 'https://feed.test/list?p=3'], [100, 100]]);
  });

  it('retries with growing pauses, honours Retry-After, then gives up', async () => {
    const ok = run([page('', { status: 503 }), new Error('reset'), page('', { status: 429, headers: { 'retry-after': '3' } }), page([{ name: 'A' }])]);
    await ok.done;
    expect(ok.waits).toEqual([200, 400, 3000]);
    await expect(run(Array.from({ length: 4 }, () => page('', { status: 500 }))).done).rejects.toThrow(/after 4 tries \(HTTP 500\)/);
    await expect(run([page('', { status: 429, headers: { 'retry-after': '3600' } })]).done).rejects.toThrow(/3600 seconds/);
  });

  it('stops at once when the source refuses, and never tries again', async () => {
    const r = run([page('blocked', { status: 403 })]);
    await expect(r.done).rejects.toThrow(/refused access \(HTTP 403\)/);
    expect(r.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not follow another website, a loop, a redirect or endless pages', async () => {
    await expect(run([page({ data: [], next: 'https://evil.test/' })]).done).rejects.toThrow(/another website/);
    await expect(run([page({ data: [], next: '/list' })]).done).rejects.toThrow(/already read/);
    await expect(run([page('', { status: 302, headers: { location: 'https://evil.test' } })]).done).rejects.toThrow(/HTTP 302/);
    await expect(run([page({ data: [], next: '?p=2' }), page({ data: [], next: '?p=3' })], { maxPages: 2 }).done).rejects.toThrow(/more than 2 pages/);
    await expect(fetchEvcs('http://feed.test', { fetch: vi.fn(), sleep: async () => {} })).rejects.toThrow(/https/);
  });

  it('asks whether anything changed since the last sync', async () => {
    const r = run([new Response(null, { status: 304 })], { etag: '"v1"' });
    expect(await r.done).toMatchObject({ unchanged: true, rows: [] });
    expect((r.fetch.mock.calls[0] as unknown[])[1]).toMatchObject({ headers: { 'If-None-Match': '"v1"' } });
  });
});
