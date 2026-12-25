import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowRight, BatteryCharging, ExternalLink, LocateFixed, MapPin, Navigation, Route as RouteIcon, Search } from 'lucide-react';
import { CONNECTOR_LABEL, VEHICLE_CATALOG, type ConnectorType } from '@achargex/shared';
import { Button, Card, Chip, Input, Notice, SectionTitle, Select, Spinner, Stat } from '../../ui';
import { fmtKm } from '../../lib/format';
import { useLocalStorage } from '../../lib/hooks';
import { geocode, useGo } from '../data';
import { DriveMode } from '../DriveMode';
import { Page } from '../GoLayout';
import { RouteMap } from '../components/RouteMap';
import { useDirectory } from '../components/external-stations';
import { fetchRoute, type Point, type Route } from '../routing';
import { batteryPlan, carKw, chooseStops, googleRoute, GUESS_KW, type TripCar, type TripStation } from '../trip';

type Place = Point & { label: string };
/** Kept on this device. Text, because a field can be empty while typing. Not there: the value of the chosen car. */
interface Setup { car?: string; battery?: string; now: string; per100?: string; reserve: string; maxKw: string; plug?: string }
const START: Setup = { now: '80', reserve: '15', maxKw: '' };
/** A first guess for mixed driving. The car's own display is better. */
const PER_100 = { hatch: 15, sedan: 16, suv: 18, van: 22, trike: 6 };
const DC_PLUGS: ConnectorType[] = ['CCS2', 'CHAdeMO', 'GBT', 'CCS1'];
const hm = (min: number) => (min < 60 ? `${Math.round(min)} min` : `${Math.floor(Math.round(min) / 60)} h ${Math.round(min) % 60} min`);
const mapsLink = 'inline-flex min-h-[44px] items-center gap-1 underline';

interface Planned { route: Route; stops: TripStation[]; car: TripCar; from: Place; to: Place; skip: string[] }

export default function Trip() {
  const { stations, location, locate, selectedVehicle } = useGo();
  const directory = useDirectory();
  const [params] = useSearchParams();
  const [saved, setSaved] = useLocalStorage<Setup>('ax.trip', START);
  const setup = { ...START, ...saved };
  const set = (k: keyof Setup) => (e: { target: { value: string } }) => setSaved({ ...setup, [k]: e.target.value });
  const [from, setFrom] = useState<Place | null>(location.precise ? { ...location, label: 'My location' } : null);
  const [to, setTo] = useState<Place | null>(() => {
    const [lat, lng] = (params.get('to') ?? '').split(',').map(Number);
    return params.get('to') && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng, label: params.get('name') ?? 'Destination' } : null;
  });
  const [plan, setPlan] = useState<Planned>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** No chain of chargers works; the route is still shown. */
  const [stuck, setStuck] = useState(false);
  const [driving, setDriving] = useState(false);
  const result = useRef<HTMLElement>(null);

  const cars = [
    ...(selectedVehicle ? [{ key: 'mine', label: `My car: ${selectedVehicle.make} ${selectedVehicle.model}`, kwh: selectedVehicle.batteryKwh, body: selectedVehicle.bodyType, plugs: selectedVehicle.connectors }] : []),
    ...VEHICLE_CATALOG.map((v) => ({ key: `${v.make} ${v.model}`, label: `${v.make} ${v.model}`, kwh: v.batteryKwh as number | undefined, body: v.bodyType, plugs: v.connectors })),
  ];
  const chosen = cars.find((c) => c.key === setup.car) ?? (setup.car === 'other' ? undefined : selectedVehicle ? cars[0] : undefined);
  const battery = setup.battery ?? String(chosen?.kwh ?? '');
  const per100 = setup.per100 ?? (chosen ? String(PER_100[chosen.body]) : '');
  const plug = (setup.plug ?? chosen?.plugs.find((p) => DC_PLUGS.includes(p)) ?? 'CCS2') as ConnectorType;

  // Real, public places only: a DEMO station cannot charge a car, and customers-only places may turn a driver away.
  const candidates = useMemo<TripStation[]>(
    () => [
      ...stations.filter((s) => !s.isDemo).map((s) => ({ id: `ax:${s.id}`, name: s.name, place: s.city, lat: s.lat, lng: s.lng, onAchargex: true, plugs: s.connectors.map((c) => ({ type: c.type, current: c.current, powerKw: c.powerKw })) })),
      ...directory.stations
        .filter((s) => (s.state === 'active' || s.state === 'unknown') && s.access !== 'customers')
        .map((s) => ({ id: s.id, name: s.name, place: [s.operator, s.city].filter(Boolean).join(' · ') || undefined, lat: s.lat, lng: s.lng, onAchargex: false, plugs: s.connectors })),
    ],
    [stations, directory],
  );

  const run = async (a: Place, b: Place, skip: string[]) => {
    const car: TripCar = { batteryKwh: Number(battery), startPct: Number(setup.now), per100: Number(per100), reservePct: Number(setup.reserve), maxKw: Number(setup.maxKw) || undefined, connectors: [plug] };
    setError(undefined);
    setBusy(true);
    try {
      let route = await fetchRoute([a, b]);
      const stops = chooseStops(route, car, candidates, new Set(skip));
      if (stops?.length) route = await fetchRoute([a, ...stops, b]);
      setStuck(!stops);
      setPlan({ route, stops: stops ?? [], car, from: a, to: b, skip });
      requestAnimationFrame(() => result.current?.focus());
    } catch (e) {
      setPlan(undefined);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!from) return setError('Choose where you start.');
    if (!to) return setError('Choose where you are going.');
    void run(from, to, []);
  };

  const useField = <Input label="Use (kWh/100 km)" type="number" inputMode="decimal" required min={3} max={60} step="any" value={per100} onChange={set('per100')} />;

  return (
    <Page wide>
      <h1 className="pt-6 text-[26px] font-extrabold tracking-[-0.6px] lg:pt-8">Trip planner</h1>
      <p className="mt-1 text-[14px] text-ax-muted">See if your battery is enough, and where to charge on the way.</p>
      <div className="mt-5 lg:grid lg:grid-cols-[380px_minmax(0,1fr)] lg:items-start lg:gap-6">
        <form onSubmit={submit} className="min-w-0">
          <Card className="flex flex-col gap-4 p-4">
            <PlaceField
              label="From"
              value={from}
              onChange={setFrom}
              stations={candidates}
              locate={locate}
              here={location.precise ? location : undefined}
            />
            <PlaceField label="To" value={to} onChange={setTo} stations={candidates} />
            <Select label="Car" value={chosen?.key ?? 'other'} onChange={(e) => setSaved({ ...setup, car: e.target.value, battery: undefined, per100: undefined, plug: undefined })}>
              <option value="other">Another car</option>
              {cars.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Battery now (%)" type="number" inputMode="numeric" required min={1} max={100} value={setup.now} onChange={set('now')} />
              <Input label="Battery size (kWh)" type="number" inputMode="decimal" required min={1} max={300} step="any" value={battery} onChange={set('battery')} />
            </div>
            {!chosen && useField}
            <details>
              <summary className="flex min-h-[44px] cursor-pointer items-center text-[14px] font-semibold underline">More settings</summary>
              <div className="mt-2 grid grid-cols-2 gap-3">
                {chosen && useField}
                <Input label="Keep at least (%)" type="number" inputMode="numeric" required min={5} max={50} value={setup.reserve} onChange={set('reserve')} />
                <Input label="Car's top DC (kW)" type="number" inputMode="numeric" min={1} max={500} placeholder={battery ? `About ${Math.round(Number(battery) * 1.2)}` : 'Not set'} value={setup.maxKw} onChange={set('maxKw')} />
                <Select label="Fast plug" value={plug} onChange={set('plug')}>
                  {DC_PLUGS.map((p) => <option key={p} value={p}>{CONNECTOR_LABEL[p]}</option>)}
                </Select>
              </div>
              <p className="mt-2 text-[12px] text-ax-muted">Energy use starts as our estimate for this kind of car. The average on your dashboard is more exact.</p>
            </details>
            {error && <Notice tone="error">{error}</Notice>}
            <Button type="submit" size="lg" block disabled={busy} icon={busy ? <Spinner /> : <RouteIcon className="h-5 w-5" aria-hidden />}>{busy ? 'Planning your trip' : 'Plan trip'}</Button>
          </Card>
        </form>
        <section ref={result} tabIndex={-1} aria-label="Your trip" className="mt-5 min-w-0 outline-none lg:mt-0">
          {plan ? (
            <Result plan={plan} stuck={stuck} busy={busy} onSkip={(id) => void run(plan.from, plan.to, [...plan.skip, id])} onReset={() => void run(plan.from, plan.to, [])} onDrive={() => setDriving(true)} />
          ) : (
            <Card className="hidden min-h-[320px] flex-col items-center justify-center gap-2 p-8 text-center text-[14px] text-ax-muted lg:flex">
              <RouteIcon className="h-8 w-8" aria-hidden />
              Your route, charging stops and battery appear here.
            </Card>
          )}
        </section>
      </div>
      <p className="mt-6 pb-6 text-[12px] leading-relaxed text-ax-muted">
        To find the route, your start, stops and destination are sent to{' '}
        <a className="underline" href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noreferrer">routing.openstreetmap.de</a>. Road data © OpenStreetMap contributors.{' '}
        <a className="underline" href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noreferrer">Fix the map</a>.
      </p>
      {driving && plan && <DriveMode route={plan.route} stops={batteryPlan(plan.route, plan.car, plan.stops).stops} car={plan.car} to={plan.to} onEnd={() => setDriving(false)} />}
    </Page>
  );
}

function Result({ plan, stuck, busy, onSkip, onReset, onDrive }: { plan: Planned; stuck: boolean; busy: boolean; onSkip: (id: string) => void; onReset: () => void; onDrive: () => void }) {
  const { route, car, from, to } = plan;
  const b = useMemo(() => batteryPlan(route, car, plan.stops), [route, car, plan.stops]);
  const low = Math.min(b.arrivalPct, ...b.stops.map((s) => s.atPct));
  const ferryKm = route.legs.reduce((a, l) => a + l.ferryKm, 0);
  return (
    <div className="flex flex-col gap-4">
      <Card className="overflow-hidden">
        <RouteMap className="h-[260px] w-full sm:h-[340px]" route={route} stops={b.stops} />
        <div className="p-4">
          <h2 className="flex flex-wrap items-center gap-x-2 text-[17px] font-bold">
            <span className="break-words">{from.label}</span> <ArrowRight className="h-4 w-4 shrink-0" aria-label="to" /> <span className="break-words">{to.label}</span>
          </h2>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Battery at end" value={b.arrivalPct < 0 ? 'Not enough' : `${Math.round(b.arrivalPct)}%`} mono={b.arrivalPct >= 0} tone={!stuck && b.arrivalPct >= car.reservePct - 1 ? 'green' : undefined} />
            <Stat label="Distance" value={fmtKm(route.km)} />
            <Stat label="Driving" value={hm(route.minutes)} />
            <Stat label="Charging" value={b.stops.length ? hm(b.chargeMin) : 'None'} mono={!!b.stops.length} />
          </div>
          {stuck ? (
            <Notice tone="warn" className="mt-4" title="No safe charging plan found">
              Your battery is too low for this trip, and no listed fast charger with your plug can be reached in time. Charge more before you leave, or{' '}
              {plan.skip.length > 0 ? <button type="button" className="underline" onClick={onReset}>bring back the stops you left out</button> : 'lower the battery you keep'}.
            </Notice>
          ) : low < car.reservePct - 1 ? (
            <Notice tone="warn" className="mt-4">The way to the chargers is longer than expected, so the battery drops to about {Math.max(0, Math.round(low))}%. Charge more before you leave.</Notice>
          ) : (
            !b.stops.length && <Notice tone="success" className="mt-4">Your battery is enough. No charging stop needed.</Notice>
          )}
          {ferryKm > 0 && <Notice className="mt-3">This route has a ferry ({fmtKm(ferryKm)}). Check its schedule. Waiting time is not counted.</Notice>}
        </div>
      </Card>

      {b.stops.length > 0 && (
        <div>
          <SectionTitle>Charging stops</SectionTitle>
          <ol className="mt-3 flex flex-col gap-3">
            {b.stops.map((s, i) => (
              <li key={s.station.id}><Card as="article" className="p-4">
                <div className="flex items-start gap-3">
                  <span className="num flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ax-green text-[14px] font-bold text-ax-navy">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-[16px] font-bold leading-snug">{s.station.name}</h3>
                    {s.station.place && <p className="text-[13px] text-ax-muted">{s.station.place}</p>}
                    <p className="mt-2 flex items-center gap-2 text-[14px]">
                      <BatteryCharging className="h-4 w-4 shrink-0 text-ax-green-text" aria-hidden />
                      <span>Charge from <b className="num">{Math.max(0, Math.round(s.atPct))}%</b> to <b className="num">{Math.ceil(s.chargeToPct)}%</b>, about {hm(s.minutes)}</span>
                    </p>
                    <p className="mt-1 text-[12px] text-ax-muted">
                      {s.stationKw ? `Listed at ${s.stationKw} kW` : `Power not listed, so counted as ${GUESS_KW} kW`}{(s.stationKw ?? GUESS_KW) > carKw(car) ? `, counted as ${carKw(car)} kW for your car` : ''}. {s.station.onAchargex ? 'On AChargeX.' : 'Not on AChargeX: call or check before you go.'}
                    </p>
                    <Button variant="secondary" size="sm" className="mt-3 min-h-[44px]" disabled={busy} onClick={() => onSkip(s.station.id)}>Use another station</Button>
                  </div>
                </div>
              </Card></li>
            ))}
          </ol>
        </div>
      )}

      <Card className="p-4">
        <Button variant="charge" size="lg" block icon={<Navigation className="h-5 w-5" aria-hidden />} onClick={onDrive}>Start driving</Button>
        <p className="mt-2 text-center text-[12px] text-ax-muted">Shows your car and the next turn. No voice and no live traffic.</p>
        <p className="mt-1 text-center text-[14px] font-semibold">
          <a className={mapsLink} href={googleRoute(from, to, plan.stops)} target="_blank" rel="noreferrer">
            Open this route in Google Maps <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        </p>
      </Card>

      <details className="rounded-card border border-ax-border bg-white px-4 py-1">
        <summary className="flex min-h-[44px] cursor-pointer items-center text-[14px] font-semibold">All turns ({route.steps.length})</summary>
        <ol className="divide-y divide-ax-border pb-3">
          {route.steps.map((s, i) => (
            <li key={i} className="flex justify-between gap-3 py-2 text-[13px]">
              <span className="min-w-0 break-words">{s.icon === 'arrive' ? `Arrive at ${plan.stops[route.steps.slice(0, i).filter((x) => x.icon === 'arrive').length]?.name ?? to.label}` : s.text}</span>
              <span className="num shrink-0 text-ax-muted">{fmtKm(s.at)}</span>
            </li>
          ))}
        </ol>
      </details>
      <p className="text-[12px] leading-relaxed text-ax-muted">
        On an expressway, check that the station is on your side of the road. All of this is an estimate from the numbers you entered. Hills, speed, air conditioning, rain and traffic use more battery, and a listed charger may be busy, closed or broken.
      </p>
    </div>
  );
}

function PlaceField({ label, value, onChange, stations, locate, here }: { label: string; value: Place | null; onChange: (p: Place | null) => void; stations: TripStation[]; locate?: () => Promise<void>; here?: Point }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Place[]>();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>();
  const text = q.trim().toLowerCase();
  const matches = text.length > 1 ? stations.filter((s) => s.name.toLowerCase().includes(text)).slice(0, 3) : [];
  const pick = (p: Place) => {
    onChange(p);
    setQ('');
    setFound(undefined);
    setMsg(undefined);
  };
  const search = async () => {
    if (!text || busy) return;
    setBusy(true);
    setMsg(undefined);
    try {
      const r = await geocode(q.trim());
      setFound(r);
      if (!r.length) setMsg(`No place found for “${q.trim()}”.`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // After "Use my location" the position arrives through the shared state.
  const waiting = useRef(false);
  useEffect(() => {
    if (!waiting.current || !here) return;
    waiting.current = false;
    pick({ lat: here.lat, lng: here.lng, label: 'My location' });
  }, [here]); // eslint-disable-line react-hooks/exhaustive-deps
  if (value) {
    return (
      <div>
        <p className="text-[13px] font-semibold">{label}</p>
        <div className="mt-1.5 flex min-h-[48px] items-center gap-2 rounded-[14px] border border-ax-border bg-ax-bg pl-3.5 pr-1">
          <MapPin className="h-4 w-4 shrink-0 text-ax-green-text" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{value.label}</span>
          <button type="button" aria-label={`Change ${label === 'To' ? 'destination' : 'start'}`} onClick={() => onChange(null)} className="min-h-[44px] px-3 text-[13px] font-semibold underline">Change</button>
        </div>
      </div>
    );
  }
  const options: (Place & { hint: string })[] = [...(found ?? []).map((p) => ({ ...p, hint: 'Place' })), ...matches.map((s) => ({ lat: s.lat, lng: s.lng, label: s.name, hint: 'Charging station' }))];
  return (
    <div>
      <div className="flex items-end gap-2">
        <Input
          className="min-w-0 flex-1"
          label={label}
          placeholder="City, address or station"
          value={q}
          autoComplete="off"
          enterKeyHint="search"
          onChange={(e) => {
            setQ(e.target.value);
            setFound(undefined);
            setMsg(undefined);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void search();
            }
          }}
        />
        <button type="button" aria-label={`Search ${label === 'To' ? 'destination' : 'start'}`} onClick={() => void search()} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-ax-navy text-white">
          {busy ? <Spinner className="text-white" /> : <Search className="h-5 w-5" aria-hidden />}
        </button>
      </div>
      {options.length > 0 && (
        <ul className="mt-2 divide-y divide-ax-border overflow-hidden rounded-[14px] border border-ax-border">
          {options.map((o, i) => (
            <li key={i}>
              <button type="button" onClick={() => pick({ lat: o.lat, lng: o.lng, label: o.label })} className="flex min-h-[48px] w-full flex-col justify-center px-3.5 py-1.5 text-left hover:bg-ax-bg">
                <span className="text-[14px] font-semibold">{o.label}</span>
                <span className="text-[12px] text-ax-muted">{o.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {locate && (
        <Chip
          className="mt-2 h-11"
          onClick={async () => {
            setMsg(undefined);
            waiting.current = true;
            try {
              await locate();
            } catch (e) {
              waiting.current = false;
              setMsg((e as Error).message);
            }
          }}
        >
          <LocateFixed className="h-4 w-4" aria-hidden /> Use my location
        </Chip>
      )}
      {msg && <p role="status" className="mt-2 text-[13px] text-ax-busy">{msg}</p>}
    </div>
  );
}
