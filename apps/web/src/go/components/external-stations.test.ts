import { describe, expect, it } from 'vitest';
import type { EvcsPublicPage } from '@achargex/shared';
import { distanceKm } from '../../lib/format';
import { applyExternalFilters, BUILT_IN_SOURCES, EXTERNAL_STATIONS, mergeDirectory, operatorsOf } from './external-stations';
import { DEFAULT_FILTERS } from './station-utils';

const davao = { lat: 7.07, lng: 125.61 };
const run = (f: Partial<typeof DEFAULT_FILTERS>) => applyExternalFilters(EXTERNAL_STATIONS, { ...DEFAULT_FILTERS, ...f }, undefined, davao);

describe('stations not on AChargeX', () => {
  it('lists every one, nearest first, with unique ids inside the Philippines', () => {
    const all = run({});
    expect(all).toHaveLength(EXTERNAL_STATIONS.length);
    expect(all.map((x) => x.distance)).toEqual(all.map((x) => x.distance).sort((a, b) => a - b));
    expect(new Set(EXTERNAL_STATIONS.map((s) => s.id)).size).toBe(EXTERNAL_STATIONS.length);
    for (const s of EXTERNAL_STATIONS) expect(s.lat > 4.4 && s.lat < 21.3 && s.lng > 116.7 && s.lng < 126.8 && /^20\d\d-/.test(s.sourceUpdatedAt ?? '')).toBe(true);
  });
  it('never claims what the source does not say', () => {
    for (const f of [{ availableOnly: true }, { maxPrice: 28 }, { kind: 'ours' as const }, { kind: 'verified' as const }]) expect(run(f)).toEqual([]);
    expect(EXTERNAL_STATIONS.some((s) => s.pricing || s.confidence)).toBe(false);
    expect(run({ minKw: 50 }).every((x) => x.s.connectors.some((c) => (c.powerKw ?? 0) >= 50))).toBe(true);
    expect(run({ open24h: true }).every((x) => x.s.operatingHours === '24/7')).toBe(true);
    expect(run({ types: ['CHAdeMO'] }).every((x) => x.s.connectors.some((c) => c.type === 'CHAdeMO'))).toBe(true);
  });
  it('is searchable by name and operator', () => {
    expect(run({ q: 'sm lanang' }).map((x) => x.s.name)).toEqual(['SM Lanang e-Vehicle Charging Station']);
    expect(run({ q: 'pasig city lgu' })).toHaveLength(1);
  });

  it('credits every source, and lists a place once', () => {
    const known = new Set(BUILT_IN_SOURCES.filter((s) => s.attribution && s.url).map((s) => s.id));
    expect(EXTERNAL_STATIONS.every((s) => known.has(s.source) && /^https:/.test(s.sourceUrl ?? 'https:'))).toBe(true);
    const [ocm, rest] = [true, false].map((x) => EXTERNAL_STATIONS.filter((s) => (s.source === 'openchargemap') === x));
    expect(ocm.length).toBeGreaterThan(300);
    expect(rest.filter((s) => ocm.some((o) => distanceKm(s, o) < 0.05))).toEqual([]);
  });

  const station = { externalId: 'n1', name: 'Test hub', operator: 'Volt', address: '1 Main', city: 'Iloilo City', province: 'Iloilo', lat: 10.7, lng: 122.5, state: 'active' as const, source: 'osm', confidence: 70 };
  const page = (imported: boolean): EvcsPublicPage => ({
    sources: [{ id: 'osm', name: 'OpenStreetMap', imported }],
    stations: [
      { ...station, id: 'a', verification: 'operator_verified', is24h: true, connectors: [{ type: 'CCS2', current: 'DC', powerKw: 60 }] },
      { ...station, id: 'b', name: 'Swap point', operator: 'Zed', verification: 'source_listed', connectors: [{ type: 'BatterySwap', current: 'SWAP' }] },
    ],
  });
  it('uses the directory, and the built-in copy only for a source that waits for its first import', () => {
    expect(mergeDirectory([page(true)]).stations.map((s) => s.id)).toEqual(['a', 'b']);
    const waiting = mergeDirectory([page(false)]).stations;
    expect(waiting.length).toBe(2 + EXTERNAL_STATIONS.filter((s) => s.source === 'osm').length);
    expect(waiting.some((s) => s.source === 'overture')).toBe(false); // not an allowed source here
  });
  it('filters by what the directory does say', () => {
    const list = mergeDirectory([page(true)]).stations;
    const ids = (f: Partial<typeof DEFAULT_FILTERS>) => applyExternalFilters(list, { ...DEFAULT_FILTERS, ...f }, undefined, davao).map((x) => x.s.id);
    expect([ids({ minKw: 50 }), ids({ minKw: 100 }), ids({ current: 'DC' }), ids({ current: 'SWAP' }), ids({ current: 'AC' }), ids({ open24h: true })]).toEqual([['a'], [], ['a'], ['b'], [], ['a']]);
    expect([ids({ operator: 'Zed' }), ids({ kind: 'verified' }), ids({ kind: 'listed' }), ids({ q: 'iloilo' }), ids({ q: 'swap' })]).toEqual([['b'], ['a'], ['b'], ['a', 'b'], ['b']]);
    expect(operatorsOf(list)).toEqual(['Volt', 'Zed']);
  });
});
