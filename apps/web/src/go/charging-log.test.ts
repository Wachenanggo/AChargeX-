import { describe, expect, it } from 'vitest';
import type { ChargingSession } from '@achargex/shared';
import { estimate, fromSessions, spending, type ChargeEntry, type RunningCharge } from './charging-log';

const start = Date.parse('2026-12-25T02:00:00Z');
const run: RunningCharge = { at: new Date(start).toISOString(), place: 'Test Hub', powerKw: 50, pricePerKwh: 30, pausedMs: 0 };
const hour = 3_600_000;

describe('running charge', () => {
  it('estimates energy and cost from time and power', () => {
    expect(estimate(run, start + hour / 2)).toMatchObject({ kwh: 25, costPhp: 750, pct: undefined, reached: false });
    expect(estimate(run, start - hour).kwh).toBe(0);
  });
  it('stops at the target when the battery is known', () => {
    const r = { ...run, batteryKwh: 60, startPct: 20, targetPct: 80 };
    expect(estimate(r, start + hour / 2)).toMatchObject({ kwh: 25, reached: false });
    const e = estimate(r, start + 5 * hour);
    expect([e.kwh, Math.round(e.pct!), e.reached, e.msLeft]).toEqual([36, 80, true, 0]);
  });
  it('does not count a pause', () => {
    const paused = { ...run, pausedAt: new Date(start + hour).toISOString() };
    expect(estimate(paused, start + 9 * hour).kwh).toBe(50);
    expect(estimate({ ...run, pausedMs: 2 * hour }, start + 3 * hour).kwh).toBe(50);
  });
});

describe('spending', () => {
  const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).toISOString();
  const e = (id: string, when: string, kwh: number, costPhp: number): ChargeEntry => ({ id, at: when, place: 'x', kwh, costPhp });
  const now = new Date(2026, 11, 25, 15); // a Friday
  const list = [e('a', at(2026, 12, 21), 10, 300), e('b', at(2026, 12, 20), 20, 500), e('c', at(2026, 12, 25), 10, 200), e('d', at(2025, 12, 31), 5, 100), e('e', at(2026, 1, 1), 5, 0)];
  it('adds up a week from Monday, a month and a year', () => {
    const w = spending(list, 'week', 0, now);
    expect([w.entries.map((x) => x.id), w.costPhp, w.kwh, w.perKwh, w.buckets.length, w.buckets[0].costPhp, w.buckets[4].costPhp]).toEqual([['c', 'a'], 500, 20, 25, 7, 300, 200]);
    const m = spending(list, 'month', 0, now);
    expect([m.costPhp, m.buckets.length, m.buckets[19].kwh]).toEqual([1000, 31, 20]);
    const y = spending(list, 'year', 0, now);
    expect([y.entries.length, y.buckets.length, y.buckets[0].kwh, spending(list, 'year', 1, now).costPhp]).toEqual([4, 12, 5, 100]);
  });
  it('has no average without energy', () => expect(spending([], 'month', 3, now)).toMatchObject({ costPhp: 0, perKwh: undefined }));
  it('counts AChargeX sessions only when real money was paid', () => {
    const s = { id: '1', stationId: 's', state: 'completed', energyWh: 12_000, costPhp: 300, discountPhp: 50, createdAt: at(2026, 12, 25) } as ChargingSession;
    expect(fromSessions([s, { ...s, isSimulated: true }, { ...s, isDemoPayment: true }, { ...s, state: 'failed' }], () => 'Hub')).toEqual([{ id: 'ax:1', at: s.createdAt, place: 'Hub', kwh: 12, costPhp: 250 }]);
  });
});
