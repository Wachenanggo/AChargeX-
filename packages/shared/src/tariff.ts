/** Charging limit options. "Full" is always capped — never an unbounded authorization. */
export const FULL_CHARGE_CAP_PHP = 1500;

export interface LimitOption {
  id: 'p200' | 'p500' | 'full';
  label: string;
  amountPhp: number;
}

export const LIMIT_OPTIONS: LimitOption[] = [
  { id: 'p200', label: '₱200', amountPhp: 200 },
  { id: 'p500', label: '₱500', amountPhp: 500 },
  { id: 'full', label: 'Full', amountPhp: FULL_CHARGE_CAP_PHP },
];

/** Cost in PHP for delivered energy. Rounded to centavos. */
export function costForEnergy(energyWh: number, pricePerKwh: number): number {
  if (!Number.isFinite(energyWh) || energyWh < 0) return 0;
  return Math.round((energyWh / 1000) * pricePerKwh * 100) / 100;
}

/** Approximate kWh a peso limit buys. */
export function kwhForLimit(limitPhp: number, pricePerKwh: number): number {
  if (pricePerKwh <= 0) return 0;
  return limitPhp / pricePerKwh;
}

/** Energy delivered between two cumulative meter readings, guarding against register resets. */
export function deliveredWh(meterStartWh: number, currentWh: number): number {
  const d = currentWh - meterStartWh;
  return d > 0 ? d : 0;
}

/** Should the CSMS stop the session because the spending limit is reached? */
export function limitReached(costPhp: number, limitPhp: number): boolean {
  return costPhp >= limitPhp;
}

/** The amount actually charged: never more than the authorized hold. */
export function finalCharge(costPhp: number, holdPhp: number): number {
  return Math.min(Math.round(costPhp * 100) / 100, holdPhp);
}

export function formatPhp(n: number): string {
  return '₱' + n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Smallest charging limit the platform accepts. Matches `cf_session_create` (migration 0005). */
export const MIN_CHARGE_LIMIT_PHP = 1;

/**
 * Normalise a requested charging limit: rounded to centavos, then accepted only
 * within ₱1 – ₱1,500. Returns null for anything else (NaN, ≤ 0, above the cap).
 * Every server path (Node CSMS, Worker, SQL) applies the same rule.
 */
export function normalizeChargeLimit(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() === '' ? NaN : Number(value);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n * 100) / 100;
  return r >= MIN_CHARGE_LIMIT_PHP && r <= FULL_CHARGE_CAP_PHP ? r : null;
}

/** Assumed charger-to-battery efficiency used by the battery budget estimate (not measured). */
export const ESTIMATE_CHARGING_EFFICIENCY = 0.9;

export interface BatteryBudgetEstimate {
  /** Energy the charger must deliver, kWh (includes the efficiency assumption). */
  energyKwh: number;
  /** Cost at the connector's tariff, PHP, rounded to centavos. */
  costPhp: number;
  /** True when the cost fits within a valid charging limit (₱1 – ₱1,500). */
  fitsLimit: boolean;
}

/**
 * "Battery budget estimate": energy and cost to move a battery from one state of
 * charge to another. An estimate only — the real total comes from meter readings.
 * Returns null for invalid input (no battery size, target ≤ current, outside 0–100 %).
 */
export function estimateBatteryBudget(
  batteryKwh: number,
  currentPct: number,
  targetPct: number,
  pricePerKwh: number,
): BatteryBudgetEstimate | null {
  if (![batteryKwh, currentPct, targetPct, pricePerKwh].every(Number.isFinite)) return null;
  if (batteryKwh <= 0 || pricePerKwh < 0) return null;
  if (currentPct < 0 || targetPct > 100 || targetPct <= currentPct) return null;
  const energyKwh = (batteryKwh * (targetPct - currentPct)) / 100 / ESTIMATE_CHARGING_EFFICIENCY;
  const costPhp = Math.round(energyKwh * pricePerKwh * 100) / 100;
  return { energyKwh, costPhp, fitsLimit: normalizeChargeLimit(costPhp) !== null };
}
