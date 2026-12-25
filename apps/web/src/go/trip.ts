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
/** When the driver has not set it: a common car takes about 1.2 times its battery size on average, so 20 to 80% in half an hour. */
export const carKw = (car: TripCar) => car.maxKw ?? Math.round(car.batteryKwh * 1.2);
/** Cars charge slowly above 80%, so that part is counted three times. */
export function chargeMinutes(car: TripCar, stationKw: number | undefined, from: number, to: number): number {
  const kw = Math.min(stationKw ?? GUESS_KW, carKw(car));
  const slow = Math.max(0, to - Math.max(80, from));
  return (((to - from - slow + slow * 3) / 100) * car.batteryKwh * 60) / kw;
}

const BOUND: Record<string, number> = { north: 0, east: 90, south: 180, west: 270 };
/** "NLEX Southbound" cannot be reached from the northbound side of an expressway. */
function wrongSide(name: string, bearing: number): boolean {
  const m = name.match(/\b(north|south|east|west)[ -]?bound\b/i);
  return !!m && Math.cos(((BOUND[m[1].toLowerCase()] - bearing) * Math.PI) / 180) < 0;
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
    const { at, off, bearing } = snap(thin, s);
    if (off > NEAR_KM || wrongSide(s.name, bearing)) continue;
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

/** Where the car is on the route. Roads can cross or repeat, so a place near the last one is preferred. */
export function follow(route: Route, p: Point, last: number): { at: number; off: number } {
  const keep = route.cum.map((c, i) => [c, i] as const).filter(([c]) => c >= last - 0.3 && c <= last + 3);
  if (keep.length > 1) {
    const [a, b] = [keep[0][1], keep[keep.length - 1][1] + 1];
    const near = snap({ line: route.line.slice(a, b), cum: route.cum.slice(a, b) }, p);
    if (near.off < 0.08) return near;
  }
  return snap(route, p);
}

/** What to show while driving. `at`: km from the start. The battery is still the estimate, not a reading from the car. */
export function progress(route: Route, car: TripCar, stops: TripStop[], at: number) {
  let leg = 0;
  let start = 0;
  while (leg < route.legs.length - 1 && at >= start + route.legs[leg].km - 0.05) start += route.legs[leg++].km;
  const ferry = route.ferries.reduce((a, [x, y]) => a + Math.max(0, Math.min(at, y) - Math.max(start, x)), 0);
  const pct = (leg ? stops[leg - 1].chargeToPct : car.startPct) - ((Math.max(0, at - start) - ferry) * car.per100) / car.batteryKwh;
  const left = Math.max(0, route.km - at);
  const legEnd = start + route.legs[leg].km;
  const legMin = route.legs[leg].minutes * Math.min(1, Math.max(0, legEnd - at) / (route.legs[leg].km || 1));
  const later = route.legs.slice(leg + 1).reduce((a, l) => a + l.minutes, 0) + stops.slice(leg).reduce((a, s) => a + s.minutes + STOP_MIN, 0);
  const next = route.steps.findIndex((s) => s.at > at + 0.015);
  const i = next < 0 ? route.steps.length - 1 : next;
  return { leg, pct: Math.max(0, pct), kmLeft: left, minutesLeft: legMin + later, step: route.steps[i], then: route.steps[i + 1], stepKm: Math.max(0, route.steps[i].at - at), stop: stops[leg], stopKm: Math.max(0, legEnd - at), arrived: left < 0.05 };
}
