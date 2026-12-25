import { useMemo, useState, type FormEvent, type PointerEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Download, Pause, Play, Plus, Timer, Trash2 } from 'lucide-react';
import { can, type ChargingSession } from '@achargex/shared';
import { Button, Card, ConfirmDialog, EmptyState, IconButton, Input, LoadError, Notice, SectionTitle, Segmented, Sheet, Stat } from '../../ui';
import { useAuth } from '../../auth/AuthProvider';
import { downloadText, manilaStamp, toCsv } from '../../lib/csv';
import { dateTime, duration, formatPhp } from '../../lib/format';
import { useApi, useNow } from '../../lib/hooks';
import { useGo } from '../data';
import { Page } from '../GoLayout';
import { estimate, fromSessions, spending, useChargingLog, type Bucket, type ChargeEntry, type Period, type RunningCharge } from '../charging-log';

const localInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const round = (n: number, d = 2) => String(Number(n.toFixed(d)));
const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const PERIODS = [{ value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'year', label: 'Year' }] as const;

type Draft = { entry: Partial<ChargeEntry> & { at: string }; kind: 'new' | 'edit' | 'finish' };

export default function Costs() {
  const { user } = useAuth();
  const { stations, offline, selectedVehicle } = useGo();
  const log = useChargingLog();
  const [params] = useSearchParams();
  const at = params.get('at') ?? '';
  const canSessions = !!user && can(user.role, 'sessions:own') && !offline;
  const sessions = useApi<ChargingSession[]>(canSessions ? '/api/sessions' : null, [user?.id]);
  const [period, setPeriod] = useState<Period>('month');
  const [back, setBack] = useState(0);
  const [starting, setStarting] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [discard, setDiscard] = useState(false);

  const all = useMemo(() => [...log.entries, ...fromSessions(sessions.data ?? [], (id) => stations.find((s) => s.id === id)?.name)], [log.entries, sessions.data, stations]);
  const v = useMemo(() => spending(all, period, back), [all, period, back]);
  const hasDemo = (sessions.data ?? []).some((s) => s.state === 'completed' && (s.isSimulated || s.isDemoPayment));
  const car = selectedVehicle ? `${selectedVehicle.make} ${selectedVehicle.model}` : undefined;

  const download = () =>
    downloadText(
      toCsv(['Start (Manila time)', 'Place', 'kWh', 'Cost (PHP)', 'Minutes', 'Car', 'Estimate', 'Paid on AChargeX'], [...all].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((e) => [manilaStamp(e.at), e.place, round(e.kwh, 3), round(e.costPhp), e.minutes ?? '', e.car ?? '', e.estimated ? 'yes' : 'no', e.id.startsWith('ax:') ? 'yes' : 'no'])),
      `charging-costs-${manilaStamp(new Date().toISOString()).slice(0, 10)}.csv`,
    );

  return (
    <Page>
      <h1 className="pt-6 text-[26px] font-extrabold tracking-[-0.6px] lg:pt-8">Charging costs</h1>
      <p className="mt-1 text-[14px] text-ax-muted">Your own record of charging anywhere, at home or at any station.</p>

      {log.failed && <Notice tone="error" className="mt-4">This browser did not save the change. Its storage may be full, or this is a private window.</Notice>}

      {log.running ? (
        <Running
          r={log.running}
          onChange={log.setRunning}
          onDiscard={() => setDiscard(true)}
          onFinish={() => {
            const r = log.running!;
            const e = estimate(r, Date.now());
            setDraft({ kind: 'finish', entry: { at: r.at, place: r.place, kwh: e.kwh, costPhp: e.costPhp, minutes: Math.round(e.ms / 60_000), car: r.car } });
          }}
        />
      ) : (
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <Button block icon={<Timer className="h-5 w-5" aria-hidden />} onClick={() => setStarting(true)}>Time a charge</Button>
          <Button block variant="secondary" icon={<Plus className="h-5 w-5" aria-hidden />} onClick={() => setDraft({ kind: 'new', entry: { at: new Date().toISOString(), place: at, car } })}>Add a past charge</Button>
        </div>
      )}

      <div className="mt-7 flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Period" value={period} options={[...PERIODS]} onChange={(p) => { setPeriod(p); setBack(0); }} />
        <div className="flex items-center gap-1">
          <IconButton label={`Previous ${period}`} onClick={() => setBack(back + 1)}><ChevronLeft className="h-5 w-5" aria-hidden /></IconButton>
          <span className="min-w-[116px] text-center text-[14px] font-semibold" aria-live="polite">{v.title}</span>
          <IconButton label={`Next ${period}`} disabled={back === 0} className="disabled:opacity-40" onClick={() => setBack(back - 1)}><ChevronRight className="h-5 w-5" aria-hidden /></IconButton>
        </div>
      </div>
      <Card className="mt-3 p-4">
        <p className="text-[13px] text-ax-muted">Spent</p>
        <p className="num text-[32px] font-bold leading-tight">{formatPhp(v.costPhp)}</p>
        <div className="mt-3 grid grid-cols-3 gap-3">
          <Stat label="kWh" value={v.kwh.toFixed(1)} />
          <Stat label="Charges" value={v.entries.length} />
          <Stat label="Per kWh" value={v.perKwh === undefined ? '—' : formatPhp(v.perKwh)} />
        </div>
        {v.costPhp > 0 && <SpendChart key={`${period}${back}`} buckets={v.buckets} period={period} title={v.title} />}
      </Card>
      {hasDemo && <p className="mt-2 text-[12px] text-ax-muted">DEMO sessions are not counted, because no real money was paid.</p>}
      <LoadError what="your AChargeX sessions" of={[sessions]} className="mt-3" />

      <SectionTitle className="mt-7" action={all.length > 0 && <button type="button" onClick={download} className="inline-flex min-h-[44px] items-center gap-1.5 text-[13px] font-semibold text-ax-green-text"><Download className="h-4 w-4" aria-hidden /> Download all</button>}>
        Charges
      </SectionTitle>
      <Card className="mt-3 divide-y divide-ax-border">
        {v.entries.length === 0 && (
          <EmptyState title={all.length ? `No charges in ${v.title}` : 'No charges yet'}>{all.length ? 'Use the arrows to see another period.' : 'Time your next charge, or add a past one, to see what you spend.'}</EmptyState>
        )}
        {v.entries.map((e) => <Entry key={e.id} e={e} onEdit={() => setDraft({ kind: 'edit', entry: e })} />)}
      </Card>
      <p className="mt-4 pb-6 text-[12px] leading-relaxed text-ax-muted">
        What you add here stays on this device and is not in your AChargeX account. Clearing the browser deletes it, and an iPhone can delete it after a week without a visit unless AChargeX is on your Home Screen. Download a copy to keep it.
      </p>

      <StartSheet open={starting} at={at} onClose={() => setStarting(false)} onStart={(r) => { if (log.setRunning(r)) setStarting(false); }} />
      <EntrySheet
        draft={draft}
        onClose={() => setDraft(undefined)}
        onSave={(e) => {
          if (!log.put(e)) return;
          if (draft?.kind === 'finish') log.setRunning(null);
          setDraft(undefined);
        }}
        onDelete={(id) => { log.remove(id); setDraft(undefined); }}
      />
      <ConfirmDialog open={discard} title="Discard this charge?" body="The timer stops and nothing is added to your log." confirmLabel="Discard" danger onCancel={() => setDiscard(false)} onConfirm={() => { log.setRunning(null); setDiscard(false); }} />
    </Page>
  );
}

function Running({ r, onChange, onFinish, onDiscard }: { r: RunningCharge; onChange: (r: RunningCharge) => void; onFinish: () => void; onDiscard: () => void }) {
  const now = useNow(1000);
  const e = estimate(r, now);
  const toggle = () => onChange(r.pausedAt ? { ...r, pausedAt: undefined, pausedMs: r.pausedMs + Date.now() - Date.parse(r.pausedAt) } : { ...r, pausedAt: new Date().toISOString() });
  return (
    <section aria-label="Charge being timed" className="mt-5 rounded-[20px] bg-ax-navy-deep p-4 text-white">
      <p className="text-[13px] font-semibold text-ax-green">{r.pausedAt ? 'Paused' : e.reached ? 'Target should be reached' : 'Timing your charge'}</p>
      <p className="truncate text-[17px] font-bold">{r.place}</p>
      <p className="num mt-2 text-[34px] font-bold leading-none">{duration(e.ms)}</p>
      <dl className="mt-4 grid grid-cols-3 gap-3">
        {[['Energy', `${e.kwh.toFixed(1)} kWh`], ['Cost', formatPhp(e.costPhp)], ['Battery', e.pct === undefined ? '—' : `${Math.round(e.pct)}%`]].map(([k, x]) => (
          <div key={k}>
            <dt className="text-[12px] text-ax-navy-sub">{k}</dt>
            <dd className="num text-[15px] font-bold">{x}</dd>
          </div>
        ))}
      </dl>
      {!!e.msLeft && <p className="mt-2 text-[13px] text-ax-navy-sub">About {Math.ceil(e.msLeft / 60_000)} min to {r.targetPct ?? 100}%</p>}
      <p className="mt-2 text-[12px] text-ax-navy-sub">Estimate from time and {r.powerKw} kW, not a reading. This timer does not start or stop a charger.</p>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button variant="dark" block icon={r.pausedAt ? <Play className="h-4 w-4" aria-hidden /> : <Pause className="h-4 w-4" aria-hidden />} onClick={toggle}>{r.pausedAt ? 'Resume' : 'Pause'}</Button>
        <Button variant="charge" block onClick={onFinish}>Finish</Button>
      </div>
      <button type="button" onClick={onDiscard} className="mt-1 min-h-[44px] w-full text-[13px] font-semibold text-ax-navy-sub underline">Discard</button>
    </section>
  );
}

function Entry({ e, onEdit }: { e: ChargeEntry; onEdit: () => void }) {
  const ours = e.id.startsWith('ax:');
  const inner = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-semibold">{e.place}</span>
        <span className="block text-[12px] text-ax-muted">{dateTime(e.at)} · {e.kwh.toFixed(1)} kWh{ours ? ' · on AChargeX' : ''}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end">
        <span className="num text-[14px] font-bold">{formatPhp(e.costPhp)}</span>
        {e.estimated && <span className="text-[12px] text-ax-muted">Estimate</span>}
      </span>
    </>
  );
  const cls = 'flex min-h-[60px] w-full items-center gap-3 px-4 py-3 text-left hover:bg-ax-bg';
  return ours ? <Link to={`/session/${e.id.slice(3)}`} className={cls}>{inner}</Link> : <button type="button" onClick={onEdit} className={cls}>{inner}</button>;
}

/** One bar for each day or month. The figures are also in the list below and in the label for screen readers. */
function SpendChart({ buckets, period, title }: { buckets: Bucket[]; period: Period; title: string }) {
  const [on, setOn] = useState<number>();
  const max = Math.max(...buckets.map((b) => b.costPhp));
  const shown = on === undefined ? undefined : buckets[on];
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setOn(Math.min(buckets.length - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * buckets.length))));
  };
  const label = `Spending in ${title}: ${buckets.filter((b) => b.costPhp > 0).map((b) => `${b.name} ${formatPhp(b.costPhp)}`).join(', ')}`;
  return (
    <div className="mt-5">
      <p className="flex h-5 justify-between gap-2 text-[12px] text-ax-muted" aria-hidden>
        {shown ? <><span className="font-semibold text-ax-navy">{shown.name}</span><span className="num text-ax-navy">{formatPhp(shown.costPhp)} · {shown.kwh.toFixed(1)} kWh</span></> : <><span>Spent each {period === 'year' ? 'month' : 'day'}</span><span className="num">Most {formatPhp(max)}</span></>}
      </p>
      <div role="img" aria-label={label} className="mt-2 flex h-32 touch-pan-y items-stretch border-b border-ax-muted/50" onPointerMove={move} onPointerDown={move} onPointerLeave={(e) => { if (e.pointerType === 'mouse') setOn(undefined); }}>
        {buckets.map((b, i) => (
          <div key={i} className={`flex min-w-0 flex-1 items-end justify-center px-px ${on === i ? 'bg-ax-surface' : ''}`}>
            {b.costPhp > 0 && <div className="w-full max-w-[24px] rounded-t-[4px] bg-ax-green-text" style={{ height: `${Math.max(3, (b.costPhp / max) * 100)}%` }} />}
          </div>
        ))}
      </div>
      <div className="mt-1 flex text-[11px] text-ax-muted" aria-hidden>
        {buckets.map((b, i) => <span key={i} className="flex min-w-0 flex-1 justify-center overflow-visible whitespace-nowrap">{period === 'month' && i % 7 ? '' : b.label}</span>)}
      </div>
    </div>
  );
}

function StartSheet({ open, at, onClose, onStart }: { open: boolean; at: string; onClose: () => void; onStart: (r: RunningCharge) => void }) {
  const { selectedVehicle: car } = useGo();
  const [f, setF] = useState({ place: at, powerKw: '', price: '', battery: '', start: '', target: '80' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const battery = f.battery || (car?.batteryKwh ? String(car.batteryKwh) : '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onStart({
      at: new Date().toISOString(),
      place: f.place.trim() || 'Charging',
      powerKw: Number(f.powerKw),
      pricePerKwh: Number(f.price),
      pausedMs: 0,
      car: car ? `${car.make} ${car.model}` : undefined,
      ...(f.start !== '' && battery ? { batteryKwh: Number(battery), startPct: Number(f.start), targetPct: Math.max(Number(f.start), Number(f.target) || 100) } : {}),
    });
  };
  return (
    <Sheet open={open} onClose={onClose} title="Time a charge" footer={<Button type="submit" form="start-charge" block>Start timer</Button>}>
      <form id="start-charge" onSubmit={submit} className="flex flex-col gap-4 pb-2">
        <p className="text-[13px] text-ax-muted">Start this when your car starts charging. It only keeps time and works out the cost. It does not control the charger.</p>
        <Input label="Place" value={f.place} onChange={set('place')} maxLength={80} placeholder="Home, or the name of the station" />
        <div className="grid grid-cols-2 gap-3">
          <Input label="Power (kW)" type="number" inputMode="decimal" step="any" min={0.5} max={500} required value={f.powerKw} onChange={set('powerKw')} />
          <Input label="Price per kWh (₱)" type="number" inputMode="decimal" step="any" min={0} max={200} required value={f.price} onChange={set('price')} />
        </div>
        <fieldset>
          <legend className="text-[13px] font-semibold">Battery, if you want a time to finish</legend>
          <div className="mt-2 grid grid-cols-3 gap-3">
            <Input label="Now (%)" type="number" inputMode="numeric" min={0} max={100} value={f.start} onChange={set('start')} />
            <Input label="Target (%)" type="number" inputMode="numeric" min={1} max={100} value={f.target} onChange={set('target')} />
            <Input label="Size (kWh)" type="number" inputMode="decimal" step="any" min={1} max={300} value={battery} onChange={set('battery')} />
          </div>
        </fieldset>
      </form>
    </Sheet>
  );
}

function EntrySheet({ draft, onClose, onSave, onDelete }: { draft?: Draft; onClose: () => void; onSave: (e: ChargeEntry) => void; onDelete: (id: string) => void }) {
  const edit = draft?.kind === 'edit';
  return (
    <Sheet
      open={!!draft}
      onClose={onClose}
      title={draft?.kind === 'finish' ? 'Finish charge' : edit ? 'Edit charge' : 'Add a past charge'}
      footer={
        <div className="flex gap-2">
          {edit && <Button variant="secondary" icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => onDelete(draft!.entry.id!)}>Delete</Button>}
          <Button type="submit" form="charge-entry" block>Save</Button>
        </div>
      }
    >
      {draft && <EntryForm key={`${draft.kind}${draft.entry.id ?? draft.entry.at}`} draft={draft} onSave={onSave} />}
    </Sheet>
  );
}

function EntryForm({ draft: { entry: e, kind }, onSave }: { draft: Draft; onSave: (e: ChargeEntry) => void }) {
  const first = { kwh: e.kwh === undefined ? '' : round(e.kwh), cost: e.costPhp === undefined ? '' : round(e.costPhp) };
  const [f, setF] = useState({ place: e.place ?? '', at: localInput(e.at), ...first, price: e.kwh && e.costPhp !== undefined ? round(e.costPhp / e.kwh) : '', minutes: e.minutes === undefined ? '' : String(e.minutes) });
  // The total follows kWh and price; a total typed in by hand sets the price instead.
  const amounts = (next: Partial<typeof f>) => {
    const n = { ...f, ...next };
    if ('cost' in next) n.price = Number(n.kwh) > 0 && n.cost !== '' ? round(Number(n.cost) / Number(n.kwh)) : n.price;
    else if (n.kwh !== '' && n.price !== '') n.cost = round(Number(n.kwh) * Number(n.price));
    setF(n);
  };
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    const same = f.kwh === first.kwh && f.cost === first.cost;
    onSave({
      id: e.id ?? newId(),
      at: new Date(f.at).toISOString(),
      place: f.place.trim() || 'Charging',
      kwh: same ? e.kwh! : Number(f.kwh),
      costPhp: same ? e.costPhp! : Number(f.cost),
      minutes: f.minutes === '' ? undefined : Number(f.minutes),
      car: e.car,
      estimated: (same && (kind === 'finish' || e.estimated)) || undefined,
    });
  };
  return (
    <form id="charge-entry" onSubmit={submit} className="flex flex-col gap-4 pb-2">
      {kind === 'finish' && <Notice>These are estimates. Replace them with the kWh and amount on the charger or your receipt.</Notice>}
      <Input label="Place" value={f.place} maxLength={80} placeholder="Home, or the name of the station" onChange={(x) => setF({ ...f, place: x.target.value })} />
      <div className="grid grid-cols-2 gap-3">
        <Input label="Energy (kWh)" type="number" inputMode="decimal" step="any" min={0} max={500} required value={f.kwh} onChange={(x) => amounts({ kwh: x.target.value })} />
        <Input label="Price per kWh (₱)" type="number" inputMode="decimal" step="any" min={0} value={f.price} onChange={(x) => amounts({ price: x.target.value })} />
      </div>
      <Input label="Total paid (₱)" type="number" inputMode="decimal" step="any" min={0} max={100000} required value={f.cost} onChange={(x) => amounts({ cost: x.target.value })} hint="Include parking or service fees if you want them counted" />
      <div className="grid grid-cols-[minmax(0,1fr)_96px] gap-3">
        <Input label="Started" type="datetime-local" required max={localInput(new Date().toISOString())} value={f.at} onChange={(x) => setF({ ...f, at: x.target.value })} />
        <Input label="Minutes" type="number" inputMode="numeric" min={0} max={10000} value={f.minutes} onChange={(x) => setF({ ...f, minutes: x.target.value })} />
      </div>
    </form>
  );
}
