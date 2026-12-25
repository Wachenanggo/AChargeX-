/**
 * Battery and charging stops along a road route (AX-GO-008). Arithmetic on the driver's own numbers and on listed stations:
 * it knows nothing about traffic, hills, speed, weather, or whether a charger works or is free.
 */
import type { ConnectorType } from '@achargex/shared';
import { snap, type Point, type Route } from './routing';

export interface TripStation extends Point {
  id: string;
  name: string;
  place?: string;
  onAchargex: boolean;
  plugs: { type: string; current?: string; powerKw?: number }[];
}
export interface TripCar {
  batteryKwh: number;
  startPct: number;
  /** kWh per 100 km. */
  per100: number;
  /** Battery to keep at every stop and at the end. */
  reservePct: number;
  /** Most the car takes on a fast charger. */
  maxKw?: number;
  connectors?: ConnectorType[];
}
export interface TripStop {
  station: TripStation;
  /** What the station lists. Not listed: the time is worked out with GUESS_KW. */
  stationKw?: number;
  atPct: number;
  chargeToPct: number;
  minutes: number;
}

export const GUESS_KW = 30;
/** Parking, plugging in and paying. */
const STOP_MIN = 5;
/** A station further from the road than this is not on the way. */
const NEAR_KM = 4;
/** Cars charge slowly above 80%, so that part is counted three times. */
export function chargeMinutes(car: TripCar, stationKw: number | undefined, from: number, to: number): number {
  const kw = Math.min(stationKw ?? GUESS_KW, car.maxKw ?? Infinity);
  const slow = Math.max(0, to - Math.max(80, from));
  return (((to - from - slow + slow * 3) / 100) * car.batteryKwh * 60) / kw;
}

const fits = (s: TripStation, car: TripCar) => s.plugs.filter((p) => p.current === 'DC' && (!car.connectors?.length || car.connectors.includes(p.type as ConnectorType)));

interface Node { station?: TripStation; kw?: number; at: number; off: number }
interface Label { minutes: number; pct: number; from?: number; chargeTo?: number }

/**
 * The quickest chain of fast chargers, or undefined when there is none. At each stop the car charges only what it needs for the next leg.
 * `skip`: stations the driver does not want.
 */
export function chooseStops(route: Route, car: TripCar, stations: TripStation[], skip: Set<string> = new Set()): TripStation[] | undefined {
  const perKm = car.per100 / car.batteryKwh;
  const ferryBefore = (km: number) => route.ferries.reduce((a, [x, y]) => a + Math.max(0, Math.min(km, y) - x), 0);
  const driven = (km: number) => km - ferryBefore(km);
  // Enough points to place a station within about 100 m, without checking every bend.
  const thin: Pick<Route, 'line' | 'cum'> = { line: [], cum: [] };
  route.line.forEach((p, i) => {
    if (i === 0 || i === route.line.length - 1 || route.cum[i] - thin.cum[thin.cum.length - 1] > 0.1) {
      thin.line.push(p);
      thin.cum.push(route.cum[i]);
    }
  });
  const nodes: Node[] = [{ at: 0, off: 0 }];
  for (const s of stations) {
    if (skip.has(s.id)) continue;
    const plugs = fits(s, car);
    if (!plugs.length) continue;
    const { at, off } = snap(thin, s);
    if (off > NEAR_KM) continue;
    const kws = plugs.map((p) => p.powerKw).filter((x): x is number => !!x);
    nodes.push({ station: s, kw: kws.length ? Math.max(...kws) : undefined, at, off: off * 1.3 });
  }
  nodes.sort((a, b) => a.at - b.at);
  nodes.push({ at: route.km, off: 0 });

  const best: (Label | undefined)[] = nodes.map((_, i) => (i ? undefined : { minutes: 0, pct: car.startPct }));
  for (let i = 0; i < nodes.length - 1; i++) {
    const here = best[i];
    if (!here) continue;
    for (let j = i + 1; j < nodes.length; j++) {
      const use = (driven(nodes[j].at) - driven(nodes[i].at) + nodes[i].off + nodes[j].off) * perKm;
      const need = use + car.reservePct;
      let label: Label;
      if (!nodes[i].station) {
        if (need > here.pct) continue;
        label = { minutes: nodes[j].off * 2, pct: here.pct - use, from: i };
      } else {
        if (need > 100 || need <= here.pct) continue; // out of reach, or no reason to have stopped here
        label = { minutes: here.minutes + STOP_MIN + chargeMinutes(car, nodes[i].kw, here.pct, need) + nodes[j].off * 2, pct: car.reservePct, from: i };
      }
      if (!best[j] || label.minutes < best[j]!.minutes) best[j] = label;
    }
  }
  let k = nodes.length - 1;
  if (!best[k]) return undefined;
  const out: TripStation[] = [];
  while (best[k]!.from !== undefined) {
    k = best[k]!.from!;
    if (nodes[k].station) out.unshift(nodes[k].station!);
  }
  return out;
}

/** Battery at each stop and at the end, from the measured legs of the route through the stops. */
export function batteryPlan(route: Route, car: TripCar, stops: TripStation[]) {
  const use = route.legs.map((l) => ((l.km - l.ferryKm) * car.per100) / car.batteryKwh);
  let pct = car.startPct;
  let chargeMin = 0;
  let ok = true;
  const out: TripStop[] = stops.map((station, i) => {
    const atPct = pct - use[i];
    if (atPct < 0) ok = false;
    const chargeToPct = Math.min(100, Math.max(atPct, use[i + 1] + car.reservePct));
    const kws = fits(station, car).map((p) => p.powerKw).filter((x): x is number => !!x);
    const stationKw = kws.length ? Math.max(...kws) : undefined;
    const minutes = chargeMinutes(car, stationKw, Math.max(0, atPct), chargeToPct);
    chargeMin += minutes + STOP_MIN;
    pct = chargeToPct;
    return { station, stationKw, atPct, chargeToPct, minutes };
  });
  const arrivalPct = pct - use[use.length - 1];
  return { stops: out, arrivalPct, chargeMin, energyKwh: (use.reduce((a, b) => a + b, 0) * car.batteryKwh) / 100, ok: ok && arrivalPct >= 0 };
}

export const googleRoute = (from: Point, to: Point, via: Point[] = []) =>
  `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lng}&destination=${to.lat},${to.lng}${via.length ? `&waypoints=${via.map((v) => `${v.lat},${v.lng}`).join('%7C')}` : ''}&travelmode=driving`;
