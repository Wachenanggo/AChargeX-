import { describe, it, expect } from 'vitest';
import { normalizeChargeLimit, estimateBatteryBudget, FULL_CHARGE_CAP_PHP } from './tariff';

describe('normalizeChargeLimit (custom charging amount)', () => {
  it('accepts ₱1 to ₱1,500 and rounds to centavos', () => {
    expect(normalizeChargeLimit(1)).toBe(1);
    expect(normalizeChargeLimit('750')).toBe(750);
    expect(normalizeChargeLimit(123.456)).toBe(123.46);
    expect(normalizeChargeLimit(FULL_CHARGE_CAP_PHP)).toBe(1500);
  });
  it('refuses empty, non-numeric, zero, sub-peso, negative and above-cap values', () => {
    for (const v of ['', ' ', 'abc', NaN, Infinity, 0, 0.5, 0.994, -5, 1500.01, 99999, null, undefined, {}]) {
      expect(normalizeChargeLimit(v)).toBeNull();
    }
  });
});

describe('estimateBatteryBudget', () => {
  it('computes energy with the 90% efficiency assumption and cost at the tariff', () => {
    // 60 kWh battery, 20% → 80% = 36 kWh into the battery, 40 kWh from the charger.
    const e = estimateBatteryBudget(60, 20, 80, 25)!;
    expect(e.energyKwh).toBeCloseTo(40, 10);
    expect(e.costPhp).toBe(1000);
    expect(e.fitsLimit).toBe(true);
  });
  it('flags estimates above the ₱1,500 cap', () => {
    const e = estimateBatteryBudget(100, 0, 100, 25)!;
    expect(e.costPhp).toBeGreaterThan(FULL_CHARGE_CAP_PHP);
    expect(e.fitsLimit).toBe(false);
  });
  it('flags estimates below ₱1', () => {
    expect(estimateBatteryBudget(10, 50, 51, 5)!.fitsLimit).toBe(false);
  });
  it('rejects invalid input', () => {
    expect(estimateBatteryBudget(0, 20, 80, 25)).toBeNull();
    expect(estimateBatteryBudget(60, 80, 80, 25)).toBeNull();
    expect(estimateBatteryBudget(60, 90, 80, 25)).toBeNull();
    expect(estimateBatteryBudget(60, -1, 80, 25)).toBeNull();
    expect(estimateBatteryBudget(60, 20, 101, 25)).toBeNull();
    expect(estimateBatteryBudget(60, NaN, 80, 25)).toBeNull();
    expect(estimateBatteryBudget(60, 20, 80, -1)).toBeNull();
  });
});
