import { afterEach, describe, expect, it, vi } from 'vitest';
import { directionsUrl } from '../lib/format';
import { fetchRoute, readRoute, snap } from './routing';
import { batteryPlan, chargeMinutes, chooseStops, googleRoute, type TripCar, type TripStation } from './trip';

/** A straight made-up road to the north. 1 degree of latitude is about 111.2 km. */
const KM = 111.195;
const step = (type: string, distance: number, extra: object = {}, modifier?: string) => ({ distance, duration: distance / 15, name: 'Test Road', maneuver: { type, modifier }, ...extra });
function osrm(lats: number[], ferry?: [number, number]) {
  const legs = lats.slice(1).map((to, i) => {
    const m = (to - lats[i]) * KM * 1000;
    const steps = ferry ? [step('depart', ferry[0] * 1000), step('turn', (ferry[1] - ferry[0]) * 1000, { mode: 'ferry' }, 'left'), step('arrive', m - ferry[1] * 1000)] : [step('depart', m), step('arrive', 0)];
    return { distance: m, duration: m / 15, steps };
  });
  const [a, b] = [lats[0], lats[lats.length - 1]];
  const n = 400;
  return { distance: (b - a) * KM * 1000, duration: ((b - a) * KM * 1000) / 15, legs, geometry: { coordinates: Array.from({ length: n + 1 }, (_, i) => [125, a + ((b - a) * i) / n] as [number, number]) } };
}
const at = (id: string, lat: number, o: { lng?: number; type?: string; current?: string; kw?: number } = {}): TripStation => ({ id, name: id, lat, lng: o.lng ?? 125, onAchargex: false, plugs: [{ type: o.type ?? 'CCS2', current: o.current ?? 'DC', powerKw: 'kw' in o ? o.kw : 60 }] });
const car: TripCar = { batteryKwh: 60, startPct: 90, per100: 18, reservePct: 15, connectors: ['CCS2'] }; // 0.3% each km, 250 km from 90 to 15
const ids = (r?: TripStation[]) => r?.map((s) => s.id);

describe('road route', () => {
  it('reads distance, turns and ferries', () => {
    const r = readRoute(osrm([7, 8], [40, 60]));
    expect(r.km).toBeCloseTo(KM);
    expect(r.cum[r.cum.length - 1]).toBeCloseTo(KM);
    expect(r.ferries).toEqual([[40, 60]]);
    expect(r.legs[0].ferryKm).toBe(20);
    expect(r.steps.map((s) => [Math.round(s.at), s.icon])).toEqual([[0, 'straight'], [40, 'ferry'], [60, 'arrive']]);
  });
  it('finds where the car is on it', () => {
    const s = snap(readRoute(osrm([7, 8])), { lat: 7.5, lng: 125.01 });
    expect(s.at).toBeCloseTo(KM / 2, 0);
    expect(s.off).toBeCloseTo(1.1, 1);
    expect(s.bearing).toBeCloseTo(0);
  });
  afterEach(() => vi.unstubAllGlobals());
  it('says so when there is no road, or no answer', async () => {
    vi.stubGlobal('fetch', async () => new Response('{"code":"NoRoute"}', { status: 400 }));
    await expect(fetchRoute([{ lat: 7, lng: 125 }, { lat: 8, lng: 125 }])).rejects.toThrow('No road route');
    vi.stubGlobal('fetch', async () => new Response('<html>', { status: 502 }));
    await expect(fetchRoute([{ lat: 7, lng: 125 }, { lat: 8, lng: 125 }])).rejects.toThrow('not available right now');
  });
});

describe('charging stops', () => {
  it('needs none when the battery is enough', () => expect(chooseStops(readRoute(osrm([7, 9])), car, [at('mid', 8)])).toEqual([]));
  it('uses only fast chargers that fit, near the road', () => {
    const r = readRoute(osrm([7, 10])); // 334 km
    const bad = [at('ac', 8.5, { type: 'Type2', current: 'AC' }), at('plug', 8.5, { type: 'CHAdeMO' }), at('far', 8.5, { lng: 125.1 })];
    expect(chooseStops(r, car, bad)).toBeUndefined();
    expect(ids(chooseStops(r, car, [...bad, at('ok', 8.5)]))).toEqual(['ok']);
  });
  it('prefers the quicker charger, and leaves out what the driver skipped', () => {
    const r = readRoute(osrm([7, 10]));
    const list = [at('slow', 8.4, { kw: 30 }), at('quick', 8.6, { kw: 120 })];
    expect(ids(chooseStops(r, car, list))).toEqual(['quick']);
    expect(ids(chooseStops(r, car, list, new Set(['quick'])))).toEqual(['slow']);
    expect(chooseStops(r, car, list, new Set(['quick', 'slow']))).toBeUndefined();
  });
  it('chains several stops, and never runs below the reserve', () => {
    const lats = [8, 9, 10, 11, 12, 13];
    const all = lats.map((l) => at(String(l), l));
    const stops = chooseStops(readRoute(osrm([7, 14])), car, all)!; // 778 km
    expect(stops.length).toBeGreaterThanOrEqual(2);
    const p = batteryPlan(readRoute(osrm([7, ...stops.map((s) => s.lat), 14])), car, stops);
    expect(p.ok).toBe(true);
    for (const s of p.stops) expect(s.atPct >= 14.9 && s.chargeToPct <= 100 && s.chargeToPct > s.atPct).toBe(true);
    expect(p.arrivalPct).toBeGreaterThanOrEqual(14.9);
  });
  it('uses no battery on a ferry', () => {
    const r = readRoute(osrm([7, 10], [50, 200]));
    expect(chooseStops(r, car, [])).toEqual([]);
    expect(batteryPlan(r, car, []).arrivalPct).toBeCloseTo(90 - (3 * KM - 150) * 0.3);
  });
  it('counts charging above 80% as slow, and the limit of the car', () => {
    expect(chargeMinutes(car, 60, 20, 80)).toBeCloseTo(36);
    expect(chargeMinutes(car, 60, 80, 90)).toBeCloseTo(18);
    expect(chargeMinutes({ ...car, maxKw: 30 }, 120, 20, 80)).toBeCloseTo(72);
  });
});

it('opens directions in the chosen app', () => {
  expect(directionsUrl(7, 125, 'waze')).toBe('https://waze.com/ul?ll=7,125&navigate=yes');
  expect(directionsUrl(7, 125, 'apple')).toContain('maps.apple.com/?daddr=7,125');
  expect(directionsUrl(7, 125)).toContain('google.com/maps');
  expect(googleRoute({ lat: 1, lng: 2 }, { lat: 3, lng: 4 }, [{ lat: 5, lng: 6 }, { lat: 7, lng: 8 }])).toContain('waypoints=5,6%7C7,8');
});
