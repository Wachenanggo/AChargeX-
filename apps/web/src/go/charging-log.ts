/**
 * The driver's own record of charging anywhere, kept on this device only (AX-GO-008). It never touches AChargeX sessions,
 * payments or chargers. A running charge is a stopwatch with an estimate, not a reading from a charger.
 */
import { useCallback, useState } from 'react';
import type { ChargingSession } from '@achargex/shared';

export interface ChargeEntry {
  id: string;
  /** Start, ISO. */
  at: string;
  place: string;
  kwh: number;
  costPhp: number;
  minutes?: number;
  car?: string;
  /** The amounts are still the estimate. */
  estimated?: boolean;
}
export interface RunningCharge {
  at: string;
  place: string;
  powerKw: number;
  pricePerKwh: number;
  batteryKwh?: number;
  startPct?: number;
  targetPct?: number;
  car?: string;
  pausedAt?: string;
  pausedMs: number;
}

const num = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const date = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));
const isEntry = (e: ChargeEntry) => !!e && typeof e.id === 'string' && date(e.at) && typeof e.place === 'string' && num(e.kwh, 0, 1000) && num(e.costPhp, 0, 100_000);
const isRunning = (r: RunningCharge) => !!r && date(r.at) && typeof r.place === 'string' && num(r.powerKw, 0.1, 1000) && num(r.pricePerKwh, 0, 1000) && num(r.pausedMs, 0, Infinity);

/** What the running charge has probably added so far. Stops at the target when the battery is known. */
export function estimate(r: RunningCharge, now: number) {
  const ms = Math.max(0, (r.pausedAt ? Date.parse(r.pausedAt) : now) - Date.parse(r.at) - r.pausedMs);
  const raw = (ms / 3_600_000) * r.powerKw;
  const known = r.batteryKwh && r.startPct !== undefined ? r.batteryKwh : undefined;
  const room = known ? (Math.max(0, (r.targetPct ?? 100) - r.startPct!) / 100) * known : Infinity;
  const kwh = Math.min(raw, room);
  return {
    ms,
    kwh,
    costPhp: kwh * r.pricePerKwh,
    pct: known ? r.startPct! + (kwh / known) * 100 : undefined,
    reached: raw >= room,
    msLeft: Number.isFinite(room) ? (Math.max(0, room - raw) / r.powerKw) * 3_600_000 : undefined,
  };
}

export type Period = 'week' | 'month' | 'year';
export interface Bucket { label: string; name: string; costPhp: number; kwh: number }

/** The week (from Monday), month or year `back` periods ago, in the phone's own time zone. */
export function periodOf(p: Period, back: number, now = new Date()): { from: Date; to: Date; title: string } {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  if (p === 'year') return { from: new Date(y - back, 0, 1), to: new Date(y - back + 1, 0, 1), title: String(y - back) };
  if (p === 'month') {
    const from = new Date(y, m - back, 1);
    return { from, to: new Date(y, m - back + 1, 1), title: from.toLocaleDateString('en-PH', { month: 'long', year: 'numeric' }) };
  }
  const monday = d - ((now.getDay() + 6) % 7) - back * 7;
  const from = new Date(y, m, monday);
  const short = (x: Date) => x.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
  return { from, to: new Date(y, m, monday + 7), title: `${short(from)} – ${short(new Date(y, m, monday + 6))}` };
}

export function spending(list: ChargeEntry[], p: Period, back: number, now = new Date()) {
  const { from, to, title } = periodOf(p, back, now);
  const entries = list.filter((e) => Date.parse(e.at) >= from.getTime() && Date.parse(e.at) < to.getTime()).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const buckets: Bucket[] = [];
  for (let t = new Date(from); t < to; t = p === 'year' ? new Date(t.getFullYear(), t.getMonth() + 1, 1) : new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1)) {
    buckets.push({
      label: p === 'year' ? t.toLocaleDateString('en-PH', { month: 'narrow' }) : p === 'week' ? t.toLocaleDateString('en-PH', { weekday: 'short' }) : String(t.getDate()),
      name: p === 'year' ? t.toLocaleDateString('en-PH', { month: 'long' }) : t.toLocaleDateString('en-PH', { month: 'short', day: 'numeric' }),
      costPhp: 0,
      kwh: 0,
    });
  }
  for (const e of entries) {
    const at = new Date(e.at);
    const b = buckets[p === 'year' ? at.getMonth() : p === 'month' ? at.getDate() - 1 : (at.getDay() + 6) % 7];
    b.costPhp += e.costPhp;
    b.kwh += e.kwh;
  }
  const costPhp = entries.reduce((a, e) => a + e.costPhp, 0);
  const kwh = entries.reduce((a, e) => a + e.kwh, 0);
  return { title, entries, buckets, costPhp, kwh, perKwh: kwh > 0 ? costPhp / kwh : undefined };
}

/** AChargeX sessions paid with real money. DEMO sessions cost nothing, so they are not spending. */
export function fromSessions(list: ChargingSession[], placeOf: (stationId: string) => string | undefined): ChargeEntry[] {
  return list
    .filter((s) => s.state === 'completed' && !s.isSimulated && !s.isDemoPayment)
    .map((s) => ({ id: `ax:${s.id}`, at: s.startedAt ?? s.createdAt, place: placeOf(s.stationId) ?? 'AChargeX station', kwh: s.energyWh / 1000, costPhp: Math.max(0, s.costPhp - (s.discountPhp ?? 0)) }));
}

const LOG = 'ax.charge-log';
const RUNNING = 'ax.charge-running';
function read<T>(key: string, fallback: T, clean: (v: unknown) => T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? clean(JSON.parse(raw)) : fallback;
  } catch {
    return fallback;
  }
}
const cleanLog = (v: unknown) => (Array.isArray(v) ? (v as ChargeEntry[]).filter(isEntry) : []);
const cleanRunning = (v: unknown) => (isRunning(v as RunningCharge) ? (v as RunningCharge) : null);

export function useChargingLog() {
  const [entries, setE] = useState(() => read<ChargeEntry[]>(LOG, [], cleanLog));
  const [running, setR] = useState(() => read<RunningCharge | null>(RUNNING, null, cleanRunning));
  /** The browser refused to store it (private mode, or full). */
  const [failed, setFailed] = useState(false);
  const store = (key: string, v: unknown) => {
    try {
      localStorage.setItem(key, JSON.stringify(v));
      setFailed(false);
      return true;
    } catch {
      setFailed(true);
      return false;
    }
  };
  // Read again before each change, so a second open tab does not undo the first one.
  const put = useCallback((e: ChargeEntry) => {
    const next = [e, ...read<ChargeEntry[]>(LOG, [], cleanLog).filter((x) => x.id !== e.id)];
    const ok = store(LOG, next);
    if (ok) setE(next);
    return ok;
  }, []);
  const remove = useCallback((id: string) => {
    const next = read<ChargeEntry[]>(LOG, [], cleanLog).filter((x) => x.id !== id);
    if (store(LOG, next)) setE(next);
  }, []);
  const setRunning = useCallback((r: RunningCharge | null) => {
    const ok = store(RUNNING, r);
    if (ok) setR(r);
    return ok;
  }, []);
  return { entries, running, failed, put, remove, setRunning };
}
