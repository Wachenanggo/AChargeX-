/**
 * Road routes from an OSRM service (AX-GO-008). The default is the public server of FOSSGIS, for light use: at most one request
 * a second, with credit. It is not for a public launch; set VITE_ROUTING_URL to our own or a paid server first (AX-GO-002).
 */
import { ROUTING_URL } from '../lib/config';
import { distanceKm } from '../lib/format';

export type Point = { lat: number; lng: number };
export interface Step {
  /** Where it happens, in km from the start. */
  at: number;
  text: string;
  icon: 'left' | 'right' | 'straight' | 'roundabout' | 'uturn' | 'arrive' | 'ferry';
}
export interface Route {
  line: [number, number][];
  /** Km from the start, for each point of the line. */
  cum: number[];
  km: number;
  minutes: number;
  legs: { km: number; ferryKm: number; minutes: number }[];
  steps: Step[];
  /** Parts on a ferry, in km from the start. They use no battery. */
  ferries: [number, number][];
}

interface OsrmStep { distance: number; duration: number; name?: string; ref?: string; mode?: string; maneuver: { type: string; modifier?: string; exit?: number } }
interface OsrmRoute { distance: number; duration: number; geometry: { coordinates: [number, number][] }; legs: { distance: number; duration: number; steps: OsrmStep[] }[] }

function describe(s: OsrmStep): Omit<Step, 'at'> | undefined {
  const { type, modifier = '', exit } = s.maneuver;
  const road = s.name || s.ref;
  const onto = road ? ` onto ${road}` : '';
  const side = modifier.includes('left') ? 'left' : modifier.includes('right') ? 'right' : undefined;
  if (type === 'arrive') return { icon: 'arrive', text: 'Arrive' };
  if (s.mode === 'ferry') return { icon: 'ferry', text: `Take the ferry${road ? `: ${road}` : ''}` };
  if (type === 'depart') return { icon: 'straight', text: road ? `Start on ${road}` : 'Start' };
  if (/round|rotary/.test(type)) return type.startsWith('exit') ? undefined : { icon: 'roundabout', text: `At the roundabout, take exit ${exit ?? 1}${onto}` };
  if (modifier === 'uturn') return { icon: 'uturn', text: `Make a U-turn${onto}` };
  if (type === 'new name' || type === 'notification') return undefined;
  if (/fork|ramp|merge/.test(type)) return { icon: side ?? 'straight', text: `${type === 'merge' ? 'Merge' : type === 'off ramp' ? 'Take the exit' : 'Keep'}${side ? ` ${side}` : type === 'fork' || type === 'on ramp' ? ' straight' : ''}${onto}` };
  if (!side) return type === 'continue' || !road ? undefined : { icon: 'straight', text: `Continue${onto}` };
  return { icon: side, text: `${modifier.startsWith('sharp') ? 'Turn sharp' : modifier.startsWith('slight') ? 'Bear' : 'Turn'} ${side}${onto}` };
}

export function readRoute(r: OsrmRoute): Route {
  const line = r.geometry.coordinates.map(([lng, lat]) => [lat, lng] as [number, number]);
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + distanceKm({ lat: line[i - 1][0], lng: line[i - 1][1] }, { lat: line[i][0], lng: line[i][1] }));
  const km = r.distance / 1000;
  // The drawn line and the measured distance differ a little; everything below uses the measured one.
  const k = cum[cum.length - 1] > 0 ? km / cum[cum.length - 1] : 1;
  const steps: Step[] = [];
  const ferries: [number, number][] = [];
  let at = 0;
  const legs = r.legs.map((leg) => {
    let ferryKm = 0;
    for (const s of leg.steps) {
      const d = describe(s);
      if (d) steps.push({ at, ...d });
      if (s.mode === 'ferry') {
        ferries.push([at, at + s.distance / 1000]);
        ferryKm += s.distance / 1000;
      }
      at += s.distance / 1000;
    }
    return { km: leg.distance / 1000, ferryKm, minutes: leg.duration / 60 };
  });
  return { line, cum: cum.map((c) => c * k), km, minutes: r.duration / 60, legs, steps, ferries };
}

let turn = Promise.resolve();
let last = 0;
/** One request at a time and at most one a second, as the server asks. */
function slot(): Promise<void> {
  turn = turn.then(async () => {
    const wait = last + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
  });
  return turn;
}

export async function fetchRoute(points: Point[], signal?: AbortSignal): Promise<Route> {
  await slot();
  signal?.throwIfAborted();
  const path = points.map((p) => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
  let body: { code?: string; routes?: OsrmRoute[] } | undefined;
  try {
    const res = await fetch(`${ROUTING_URL}/route/v1/driving/${path}?overview=full&geometries=geojson&steps=true`, { signal: signal ?? AbortSignal.timeout(20_000) });
    body = (await res.json()) as typeof body;
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error('Road routes are not available right now. Try again, or open the trip in your map app.');
  }
  if (body?.code === 'NoRoute' || body?.code === 'NoSegment') throw new Error('No road route was found between these places.');
  if (body?.code !== 'Ok' || !body.routes?.[0]) throw new Error('Road routes are not available right now. Try again, or open the trip in your map app.');
  return readRoute(body.routes[0]);
}

const flat = (p: Point, a: [number, number]) => Math.hypot((p.lat - a[0]) * 111.32, (p.lng - a[1]) * 111.32 * Math.cos((p.lat * Math.PI) / 180));

/** The nearest place on the route: how far along, how far off, and which way the road goes there. */
export function snap(r: Pick<Route, 'line' | 'cum'>, p: Point): { at: number; off: number; bearing: number; index: number } {
  let best = { at: 0, off: Infinity, bearing: 0, index: 0 };
  const cos = Math.cos((p.lat * Math.PI) / 180);
  for (let i = 0; i < r.line.length - 1; i++) {
    const [a, b] = [r.line[i], r.line[i + 1]];
    const [dx, dy] = [(b[1] - a[1]) * cos, b[0] - a[0]];
    const len = dx * dx + dy * dy;
    const t = len ? Math.min(1, Math.max(0, ((p.lng - a[1]) * cos * dx + (p.lat - a[0]) * dy) / len)) : 0;
    const off = flat(p, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    if (off < best.off) best = { at: r.cum[i] + (r.cum[i + 1] - r.cum[i]) * t, off, bearing: len ? (Math.atan2(dx, dy) * 180) / Math.PI : best.bearing, index: i };
  }
  return best;
}
