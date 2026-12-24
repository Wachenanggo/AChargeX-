import { describe, expect, it } from 'vitest';
import { applyExternalFilters, EXTERNAL_STATIONS } from './external-stations';
import { DEFAULT_FILTERS } from './station-utils';

const davao = { lat: 7.07, lng: 125.61 };
const run = (f: Partial<typeof DEFAULT_FILTERS>) => applyExternalFilters(EXTERNAL_STATIONS, { ...DEFAULT_FILTERS, ...f }, undefined, davao);

describe('stations not on AChargeX', () => {
  it('lists every one, nearest first, with unique ids inside the Philippines', () => {
    const all = run({});
    expect(all).toHaveLength(EXTERNAL_STATIONS.length);
    expect(all.map((x) => x.distance)).toEqual(all.map((x) => x.distance).sort((a, b) => a - b));
    expect(new Set(EXTERNAL_STATIONS.map((s) => s.id)).size).toBe(EXTERNAL_STATIONS.length);
    for (const s of EXTERNAL_STATIONS) expect(s.lat > 4.4 && s.lat < 21.3 && s.lng > 116.7 && s.lng < 126.8 && /^20\d\d-/.test(s.updated)).toBe(true);
  });
  it('never claims what the source does not say', () => {
    for (const f of [{ availableOnly: true }, { minKw: 22 }, { maxPrice: 28 }, { dcOnly: true }, { open24h: true }]) expect(run(f)).toEqual([]);
    expect(run({ types: ['CHAdeMO'] }).every((x) => x.s.connectors?.includes('CHAdeMO'))).toBe(true);
  });
  it('is searchable by name and operator', () => {
    expect(run({ q: 'tesla' }).map((x) => x.s.name)).toEqual(['Tesla Supercharger']);
    expect(run({ q: 'pasig city lgu' })).toHaveLength(1);
  });
});
