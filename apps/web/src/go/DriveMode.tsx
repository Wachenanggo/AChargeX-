/** Follows the planned route on the phone's GPS (AX-GO-008). Turns are on the screen only: no voice, no traffic. */
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, BatteryMedium, CornerUpLeft, CornerUpRight, Flag, RotateCw, Ship, Undo2, X } from 'lucide-react';
import { Button, Notice } from '../ui';
import { fmtKm } from '../lib/format';
import { RouteMap } from './components/RouteMap';
import { fetchRoute, snap, type Point, type Route, type Step } from './routing';
import { batteryPlan, follow, progress, type TripCar, type TripStation, type TripStop } from './trip';

const ICON = { left: CornerUpLeft, right: CornerUpRight, straight: ArrowUp, roundabout: RotateCw, uturn: Undo2, arrive: Flag, ferry: Ship } satisfies Record<Step['icon'], unknown>;
const near = (km: number) => (km < 1 ? `${Math.max(10, Math.round((km * 1000) / 10) * 10)} m` : fmtKm(km));
/** Further from the route than this, three times in a row, asks for a new route. */
const OFF_KM = 0.08;

export function DriveMode({ route: first, stops: firstStops, car: firstCar, to, onEnd }: { route: Route; stops: TripStop[]; car: TripCar; to: Point & { label: string }; onEnd: () => void }) {
  const [trip, setTrip] = useState({ route: first, stops: firstStops, car: firstCar });
  const [gps, setGps] = useState<{ p: Point; at: number; heading: number; kmh?: number }>();
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const now = useRef({ trip, at: 0, off: 0, asked: 0, busy: false });
  now.current.trip = trip;
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const ctl = new AbortController();
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const scroll = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    root.current?.focus();

    const reroute = async (p: Point) => {
      const s = now.current;
      if (s.busy || Date.now() - s.asked < 20_000) return;
      s.busy = true;
      s.asked = Date.now();
      setNote('You left the route. Finding a new one.');
      try {
        const here = progress(s.trip.route, s.trip.car, s.trip.stops, s.at);
        const left: TripStation[] = s.trip.stops.slice(here.leg).map((x) => x.station);
        const route = await fetchRoute([p, ...left, to], ctl.signal);
        const car = { ...s.trip.car, startPct: here.pct };
        const plan = batteryPlan(route, car, left);
        s.at = 0;
        s.off = 0;
        setTrip({ route, stops: plan.stops, car });
        setNote(plan.ok ? undefined : 'The battery may not last on the new route. Stop somewhere safe and plan again.');
      } catch {
        if (!ctl.signal.aborted) setNote('You left the route, and a new one could not be found. Trying again soon.');
      } finally {
        s.busy = false;
      }
    };

    let watch: number | undefined;
    if (!navigator.geolocation) setError('This device does not share its location.');
    else {
      watch = navigator.geolocation.watchPosition(
        ({ coords }) => {
          const s = now.current;
          const p = { lat: coords.latitude, lng: coords.longitude };
          const on = follow(s.trip.route, p, s.at);
          setError(undefined);
          if (coords.accuracy > 100) return; // too rough to say where on the road
          if (on.off <= OFF_KM) {
            s.at = on.at;
            s.off = 0;
          } else if (++s.off >= 3) void reroute(p);
          const heading = on.off <= OFF_KM ? snap(s.trip.route, p).bearing : (coords.heading ?? 0);
          setGps({ p, at: s.at, heading, kmh: coords.speed === null || Number.isNaN(coords.speed) ? undefined : Math.round(coords.speed * 3.6) });
        },
        (e) => setError(e.code === 1 ? 'Allow location for this site to follow the route.' : 'Waiting for a GPS signal.'),
        { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 },
      );
    }
    let lock: WakeLockSentinel | undefined;
    const awake = () => {
      if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').then((l) => (ctl.signal.aborted ? void l.release() : void (lock = l)), () => undefined);
    };
    awake();
    document.addEventListener('visibilitychange', awake);
    return () => {
      ctl.abort();
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      document.removeEventListener('visibilitychange', awake);
      void lock?.release();
      document.body.style.overflow = scroll;
      before?.focus();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const { route, stops, car } = trip;
  const at = gps?.at ?? 0;
  const p = progress(route, car, stops, at);
  const final = batteryPlan(route, car, stops.map((s) => s.station)).arrivalPct;
  const atStop = p.stop && p.stopKm < 0.3;
  const Icon = ICON[p.arrived ? 'arrive' : p.step.icon];
  const leftOnLeg = p.step.icon === 'arrive' && p.stop;
  const eta = new Date(Date.now() + p.minutesLeft * 60_000).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
  return (
    <div
      ref={root}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={`Driving to ${to.label}`}
      className="fixed inset-0 z-[1500] bg-ax-bg outline-none"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onEnd();
      }}
    >
      <RouteMap className="h-full w-full" route={route} stops={stops} car={gps?.p ?? { lat: route.line[0][0], lng: route.line[0][1] }} heading={gps?.heading} />
      <div className="absolute inset-x-3 top-0 z-10 max-w-[380px] pt-safe md:left-5 md:right-auto md:w-[340px]">
        <div className="mt-3 overflow-hidden rounded-[20px] bg-white shadow-float">
          <div className="flex items-center gap-3 bg-ax-navy-deep p-4 text-white" aria-live="polite">
            <Icon className="h-9 w-9 shrink-0" strokeWidth={2.4} aria-hidden />
            <div className="min-w-0">
              {!p.arrived && <p className="num text-[24px] font-bold leading-tight">{near(p.stepKm)}</p>}
              <p className="line-clamp-2 text-[15px] font-semibold">{p.arrived ? `You have arrived at ${to.label}` : leftOnLeg ? `Charging stop: ${p.stop.station.name}` : p.step.icon === 'arrive' ? to.label : p.step.text}</p>
            </div>
          </div>
          {p.then && !p.arrived && <p className="truncate bg-ax-navy px-4 py-2 text-[13px] text-ax-navy-sub">Then {p.then.text.charAt(0).toLowerCase() + p.then.text.slice(1)}</p>}
          <div className="p-4">
            <dl className="grid grid-cols-[auto_1fr_1fr] gap-4">
              {[[eta, 'arrival'], [String(Math.round(p.minutesLeft)), 'min'], [p.kmLeft.toFixed(1), 'km']].map(([v, l]) => (
                <div key={l} className="flex flex-col-reverse">
                  <dt className="text-[12px] text-ax-muted">{l}</dt>
                  <dd className="num whitespace-nowrap text-[17px] font-bold">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 flex items-center gap-2 text-[13px]">
              <BatteryMedium className="h-4 w-4 shrink-0 text-ax-green-text" aria-hidden />
              <span>
                About <b className="num">{Math.round(p.pct)}%</b> now, <b className="num">{Math.max(0, Math.round(final))}%</b> on arrival
              </span>
            </p>
            {atStop && <Notice tone="success" className="mt-3">Charge here to at least {Math.ceil(p.stop.chargeToPct)}%, then drive on.</Notice>}
            {error && <Notice tone="warn" className="mt-3">{error}</Notice>}
            {!error && !gps && <Notice className="mt-3">Waiting for a GPS signal.</Notice>}
            {note && <Notice tone="warn" className="mt-3">{note}</Notice>}
            <Button block className="mt-3" icon={<X className="h-4 w-4" aria-hidden />} onClick={onEnd}>{p.arrived ? 'Done' : 'End'}</Button>
          </div>
        </div>
      </div>
      {gps?.kmh !== undefined && (
        <div className="absolute bottom-8 left-5 z-10 flex h-16 w-16 flex-col items-center justify-center rounded-full bg-white shadow-float">
          <span className="num text-[20px] font-bold leading-none">{gps.kmh}</span>
          <span className="text-[11px] text-ax-muted">km/h</span>
        </div>
      )}
    </div>
  );
}
