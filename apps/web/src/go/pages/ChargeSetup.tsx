import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Info, ShieldCheck, Check, Calculator } from 'lucide-react';
import type { IdTag } from '@achargex/shared';
import { LIMIT_OPTIONS, kwhForLimit, canStartCharging, CONNECTOR_LABEL, FULL_CHARGE_CAP_PHP, ESTIMATE_CHARGING_EFFICIENCY, normalizeChargeLimit, estimateBatteryBudget, type ChargingSession } from '@achargex/shared';
import { Button, Card, DemoBadge, Notice, EmptyState } from '../../ui';
import { EmptyArt } from '../../assets/illustrations';
import { useGo } from '../data';
import { api, idempotencyKey } from '../../lib/api';
import { formatPhp, cx } from '../../lib/format';
import { APP_URL, CHARGING_API_URL } from '../../lib/config';
import { cardEnding } from '../RfidCards';
import { useAuth } from '../../auth/AuthProvider';
import { Page } from '../GoLayout';
import { Header } from './StationDetails';
import { useMyReservations } from '../Reservations';

export default function ChargeSetup() {
  const { connectorId = '' } = useParams();
  const nav = useNavigate();
  const { stations, config, offline, selectedVehicle } = useGo();
  const station = stations.find((s) => s.connectors.some((c) => c.id === connectorId));
  const connector = station?.connectors.find((c) => c.id === connectorId);
  const charger = station?.chargers.find((c) => c.id === connector?.chargerId);
  const tariff = station?.tariffs.find((t) => t.id === connector?.tariffId);
  const providers = (config?.paymentProviders ?? []).filter((p) => p.enabled);
  // Demo payments: simulated chargers, the DEMO test station, or a live charger when the owner enabled a DEMO pilot.
  // The server enforces the same rule; this only hides methods it would refuse.
  const demoOk = !!charger?.isSimulated || !!station?.testOnly || !!config?.demoOnLive;
  const usable = providers.filter((p) => (demoOk ? true : !p.isDemo));

  const [limitId, setLimitId] = useState<(typeof LIMIT_OPTIONS)[number]['id'] | 'custom'>('p500');
  const [customAmount, setCustomAmount] = useState('750');
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [currentSoc, setCurrentSoc] = useState('20');
  const [targetSoc, setTargetSoc] = useState('80');
  const [provider, setProvider] = useState<string | undefined>(usable[0]?.id);
  const [agree, setAgree] = useState(false);
  const [voucher, setVoucher] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const key = useRef(idempotencyKey());
  // RFID cards (Cloudflare backend, migration 0013). A card start needs a hold already in place,
  // so it is offered with the DEMO hold only; gateway payments start remotely once paid.
  const { user } = useAuth();
  const [cards, setCards] = useState<IdTag[]>([]);
  const [cardId, setCardId] = useState<string>();
  useEffect(() => {
    if (!CHARGING_API_URL || !user || user.role === 'guest' || offline) return;
    api<IdTag[]>('/api/id-tags').then((l) => setCards(l.filter((c) => c.status === 'active' && (!c.isTest || !!station?.testOnly)))).catch(() => setCards([]));
  }, [user, offline, station?.testOnly]);

  const presetLimit = LIMIT_OPTIONS.find((l) => l.id === limitId);
  const normalizedLimit = normalizeChargeLimit(limitId === 'custom' ? customAmount : presetLimit!.amountPhp);
  const validLimit = normalizedLimit !== null;
  const limitAmount = normalizedLimit ?? 0;
  const batteryKwh = selectedVehicle?.batteryKwh ?? 0;
  const estimate = estimateBatteryBudget(batteryKwh, Number(currentSoc), Number(targetSoc), tariff?.pricePerKwh ?? 0);
  const chosen = usable.find((p) => p.id === (provider ?? usable[0]?.id));
  const cardOk = chosen?.id === 'demo' && cards.length > 0;
  const tapCard = cardOk ? cards.find((c) => c.id === cardId) : undefined;
  const resv = useMyReservations();
  const heldForMe = resv.open?.state === 'active' && resv.open.connectorId === connectorId && !resv.open.cancelRequested;
  const elig = useMemo(() => {
    if (!station || !connector) return { ok: false as const, reason: 'Connector not found' };
    const e = canStartCharging(station, charger, connector);
    // A connector the charger holds for this driver (0015) is theirs to start on.
    return !e.ok && heldForMe && charger?.connected && connector.status === 'Reserved' ? ({ ok: true } as const) : e;
  }, [station, charger, connector, heldForMe]);

  if (!station || !connector || !tariff) {
    return (
      <Page>
        <Header title="Charge setup" onBack={() => nav(-1)} />
        <EmptyState art={<EmptyArt kind="stations" />} title="Connector not found" action={<Button onClick={() => nav('/find')}>Find stations</Button>} />
      </Page>
    );
  }

  const start = async () => {
    setErr(undefined);
    setBusy(true);
    try {
      const s = await api<ChargingSession & { checkoutUrl?: string }>('/api/sessions', {
        method: 'POST',
        // Gateway methods: the checkout sends the customer back to this session ({sessionId} is filled in by the server).
        body: {
          connectorId, limitPhp: limitAmount, provider: chosen?.id, idempotencyKey: key.current, returnUrl: `${APP_URL}/session/{sessionId}`,
          ...(tapCard ? { startMode: 'card', idTagId: tapCard.id } : {}),
          ...(voucher.trim() ? { voucher: voucher.trim() } : {}),
        },
      });
      if (s.state === 'authorizing' && s.checkoutUrl) {
        // Leave for the gateway's checkout. Coming back (or Back) lands on the live session, which shows the payment state.
        nav(`/session/${s.id}`, { replace: true });
        window.location.assign(s.checkoutUrl);
        return;
      }
      nav(`/session/${s.id}`, { replace: true });
    } catch (x) {
      setErr((x as Error).message);
      key.current = idempotencyKey();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pb-[calc(110px+var(--nav-h)+var(--safe-bottom))] lg:pb-32">
      <Page>
        <Header title="Start charging" onBack={() => nav(-1)} />
        {/* step bar */}
        <ol className="mt-1 grid grid-cols-3 gap-2" aria-label="Steps">
          {['Connector', 'Limit & payment', 'Charging'].map((s, i) => (
            <li key={s} className="flex flex-col gap-1.5">
              <span className={cx('h-1.5 rounded-full', i <= 1 ? 'bg-ax-green' : 'bg-ax-border')} />
              <span className={cx('text-[11px] font-semibold', i === 1 ? 'text-ax-navy' : 'text-ax-muted')}>{s}</span>
            </li>
          ))}
        </ol>

        <h2 className="mt-5 text-[24px] font-extrabold tracking-[-0.5px]">Set your limit</h2>
        <p className="mt-1 text-[14px] text-ax-muted">Charging stops automatically when it's reached.</p>

        <Card className="mt-4 flex items-center justify-between gap-3 p-4">
          <div className="min-w-0">
            <p className="flex items-center gap-2 truncate text-[15px] font-semibold">
              {station.name} {charger?.isSimulated && <DemoBadge />}
            </p>
            <p className="num truncate text-[12px] text-ax-muted">
              {connector.label} · {CONNECTOR_LABEL[connector.type]} · {connector.powerKw} kW
            </p>
          </div>
          <p className="shrink-0 text-right">
            <span className="num text-[18px] font-bold">{formatPhp(tariff.pricePerKwh)}</span>
            <span className="block text-[11px] text-ax-muted">/kWh</span>
          </p>
        </Card>

        {!elig.ok && (
          <Notice tone="error" className="mt-3" title="This connector can't start right now">
            {elig.reason}
          </Notice>
        )}

        <h3 className="eyebrow mt-6">Charging limit</h3>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Charging limit">
          {LIMIT_OPTIONS.map((l) => (
            <button
              key={l.id}
              type="button"
              role="radio"
              aria-checked={limitId === l.id}
              onClick={() => setLimitId(l.id)}
              className={cx('flex flex-col items-center gap-1 rounded-[16px] border p-3.5 transition-colors', limitId === l.id ? 'border-ax-navy bg-ax-navy text-white' : 'border-ax-border bg-white hover:border-ax-green')}
            >
              <span className={cx('text-[18px] font-bold', l.id !== 'full' && 'num')}>{l.label}</span>
              <span className={cx('text-[11px]', limitId === l.id ? 'text-ax-navy-sub' : 'text-ax-muted')}>
                {l.id === 'full' ? `up to ${formatPhp(FULL_CHARGE_CAP_PHP).replace('.00', '')}` : `~${Math.round(kwhForLimit(l.amountPhp, tariff.pricePerKwh))} kWh`}
              </span>
            </button>
          ))}
          <button
            type="button"
            role="radio"
            aria-checked={limitId === 'custom'}
            onClick={() => setLimitId('custom')}
            className={cx('flex flex-col items-center justify-center gap-1 rounded-[16px] border p-3.5 transition-colors', limitId === 'custom' ? 'border-ax-navy bg-ax-navy text-white' : 'border-ax-border bg-white hover:border-ax-green')}
          >
            <span className="text-[18px] font-bold">Custom</span>
            <span className={cx('text-[11px]', limitId === 'custom' ? 'text-ax-navy-sub' : 'text-ax-muted')}>₱1 to ₱1,500</span>
          </button>
        </div>
        {limitId === 'custom' && (
          <div className="mt-3 rounded-[16px] border border-ax-border bg-white p-4">
            <label htmlFor="custom-charge-amount" className="eyebrow">Enter amount (PHP)</label>
            <div className="mt-2 flex items-center gap-2">
              <span className="text-[22px] font-bold text-ax-muted">₱</span>
              <input
                id="custom-charge-amount"
                type="number"
                inputMode="decimal"
                min="1"
                max={FULL_CHARGE_CAP_PHP}
                step="0.01"
                value={customAmount}
                onChange={(e) => setCustomAmount(e.target.value)}
                className="num min-w-0 flex-1 rounded-xl border border-ax-border px-3 py-3 text-[20px] font-bold text-ax-navy outline-none focus:border-ax-green focus:ring-2 focus:ring-ax-green/20"
                aria-describedby="custom-charge-help"
              />
            </div>
            <p id="custom-charge-help" className="mt-2 text-[12px] text-ax-muted">
              Enter ₱1 to ₱{FULL_CHARGE_CAP_PHP.toLocaleString('en-PH')}. Estimated energy: {validLimit ? `~${kwhForLimit(limitAmount, tariff.pricePerKwh).toFixed(2)} kWh` : 'Enter a valid amount'}.
            </p>
            {!validLimit && <p className="mt-1 text-[12px] font-semibold text-ax-busy" role="alert">Amount must be between ₱1 and ₱{FULL_CHARGE_CAP_PHP.toLocaleString('en-PH')}.</p>}
          </div>
        )}

        <section className="mt-4 overflow-hidden rounded-[16px] border border-ax-border bg-white">
          <button type="button" aria-expanded={plannerOpen} onClick={() => setPlannerOpen((v) => !v)} className="flex w-full items-center gap-3 p-4 text-left">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-ax-mint text-ax-green-text"><Calculator className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-bold">Battery budget estimate</span>
              <span className="block text-[12px] text-ax-muted">Work out a budget from your battery level</span>
            </span>
            <span className="text-[13px] font-semibold text-ax-green-text">{plannerOpen ? 'Close' : 'Estimate'}</span>
          </button>
          {plannerOpen && (
            <div className="border-t border-ax-border p-4">
              {batteryKwh > 0 ? (
                <>
                  <p className="text-[12px] text-ax-muted">Using {selectedVehicle?.make} {selectedVehicle?.model} · {batteryKwh} kWh battery. Estimate assumes {Math.round(ESTIMATE_CHARGING_EFFICIENCY * 100)}% charging efficiency; the final cost comes from the charger's meter.</p>
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <label className="text-[12px] font-semibold text-ax-muted">Current battery (%)
                      <input type="number" min="0" max="99" value={currentSoc} onChange={(e) => setCurrentSoc(e.target.value)} className="mt-1 block w-full rounded-xl border border-ax-border p-3 text-[16px] font-bold text-ax-navy" />
                    </label>
                    <label className="text-[12px] font-semibold text-ax-muted">Target battery (%)
                      <input type="number" min="1" max="100" value={targetSoc} onChange={(e) => setTargetSoc(e.target.value)} className="mt-1 block w-full rounded-xl border border-ax-border p-3 text-[16px] font-bold text-ax-navy" />
                    </label>
                  </div>
                  {estimate ? (
                    <div className="mt-3 rounded-xl bg-ax-surface p-3">
                      <div className="flex justify-between text-[13px]"><span>Estimated energy</span><strong>{estimate.energyKwh.toFixed(2)} kWh</strong></div>
                      <div className="mt-1 flex justify-between text-[13px]"><span>Estimated budget</span><strong>{formatPhp(estimate.costPhp)}</strong></div>
                      {estimate.costPhp > FULL_CHARGE_CAP_PHP && <p className="mt-2 text-[12px] font-semibold text-ax-busy">This estimate exceeds the current maximum charging limit of {formatPhp(FULL_CHARGE_CAP_PHP)}.</p>}
                      <Button block className="mt-3" disabled={!estimate.fitsLimit} onClick={() => { setCustomAmount(estimate.costPhp.toFixed(2)); setLimitId('custom'); }}>
                        Use estimated budget
                      </Button>
                    </div>
                  ) : <p className="mt-2 text-[12px] text-ax-busy">Enter a target battery percentage greater than the current percentage, within 0–100%.</p>}
                </>
              ) : (
                <Notice tone="info">Add your vehicle's battery capacity in Garage to use the estimate.</Notice>
              )}
            </div>
          )}
        </section>

        <h3 className="eyebrow mt-6">Pay with</h3>
        <div className="mt-3 flex flex-col gap-2" role="radiogroup" aria-label="Payment method">
          {usable.length === 0 && (
            <Notice tone="warn" title="No payment method available">
              {charger?.isSimulated ? 'The service has no payment providers enabled.' : 'Live chargers need a real payment provider (GCash, Maya or card). None is configured yet.'}
            </Notice>
          )}
          {usable.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={chosen?.id === p.id}
              onClick={() => setProvider(p.id)}
              className={cx('flex items-center gap-3 rounded-[16px] border bg-white p-3.5 text-left', chosen?.id === p.id ? "border-ax-green ring-2 ring-ax-green/25" : "border-ax-border")}
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-ax-navy text-[12px] font-bold text-white">{p.short}</span>
              <span className="flex-1">
                <span className="flex items-center gap-2 text-[15px] font-semibold">
                  {p.name} {p.isDemo && <DemoBadge />}
                </span>
                <span className="text-[12px] text-ax-muted">
                  {p.id === 'demo' ? 'Simulated hold — no real money moves' : p.isDemo ? 'Sandbox checkout — no real money moves' : 'Secure provider checkout'}
                </span>
              </span>
              <span className={cx('flex h-5 w-5 items-center justify-center rounded-full border-2', chosen?.id === p.id ? "border-ax-green bg-ax-green" : "border-ax-border")}>
                {chosen?.id === p.id && <Check className="h-3 w-3 text-ax-navy" strokeWidth={3} />}
              </span>
            </button>
          ))}
          <p className="text-[12px] text-ax-muted">GCash, Maya, cards and QR Ph appear here once the operator enables them.</p>
        </div>

        {cardOk && (
          <>
            <h3 className="eyebrow mt-6">Start with</h3>
            <div className="mt-3 flex flex-col gap-2" role="radiogroup" aria-label="Start with">
              {[
                { id: undefined as string | undefined, title: 'The app', sub: 'The charger starts as soon as you press start' },
                ...cards.map((c) => ({ id: c.id as string | undefined, title: `Tap my card · ${c.label ?? 'Charging card'}`, sub: `${cardEnding(c)} · tap it on the charger within 5 minutes` })),
              ].map((o) => (
                <button key={o.id ?? 'app'} type="button" role="radio" aria-checked={cardId === o.id} onClick={() => setCardId(o.id)}
                  className={cx('flex items-center gap-3 rounded-[16px] border bg-white p-3.5 text-left', cardId === o.id ? 'border-ax-green ring-2 ring-ax-green/25' : 'border-ax-border')}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-semibold">{o.title}</span>
                    <span className="block text-[12px] text-ax-muted">{o.sub}</span>
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        <div className="mt-5 flex gap-2.5 rounded-[16px] bg-ax-surface p-3.5 text-[13px] leading-relaxed text-ax-muted">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-ax-navy" aria-hidden />
          <span>
            {chosen && chosen.id !== 'demo' && chosen.supportsHold === false ? (
              <>
                You pay <strong className="text-ax-navy">{formatPhp(limitAmount)}</strong> up front at checkout ({chosen.name.split(' (')[0]} can't hold money). You're only charged for energy delivered, measured by the charger's meter; the unused amount is refunded to the same account after the session ends.
              </>
            ) : (
              <>
                We place a <strong className="text-ax-navy">{formatPhp(limitAmount)}</strong> hold. You're only charged for energy delivered, measured by the charger's meter; the unused amount is released after the session ends.
              </>
            )}
          </span>
        </div>
        {CHARGING_API_URL && user && user.role !== 'guest' && !offline && (
          <label className="mt-3 flex flex-col gap-1 text-[13px] text-ax-muted">
            Voucher code (optional)
            <input value={voucher} onChange={(e) => setVoucher(e.target.value.toUpperCase())} maxLength={24} autoComplete="off" spellCheck={false}
              className="num h-11 rounded-[12px] border border-ax-border bg-white px-3 text-[15px] text-ax-navy" aria-describedby="voucher-hint" />
            <span id="voucher-hint" className="text-[12px]">Checked when you start. It lowers what you pay for the energy used, never the hold.</span>
          </label>
        )}
        <label className="mt-3 flex items-start gap-3 text-[13px] text-ax-muted">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 h-5 w-5 accent-[#00BF80]" />
          <span>I've plugged in my vehicle and agree to the hold and the station's tariff{station.tariffs.some((t) => t.idleFeePerMin) ? ', including overstay fees' : ''}.</span>
        </label>
        {err && (
          <Notice tone="error" className="mt-3">
            {err}
          </Notice>
        )}
        {offline && (
          <Notice tone="warn" className="mt-3">
            The service is unreachable. Charging can't start in preview mode.
          </Notice>
        )}
      </Page>

      <div className="fixed inset-x-0 bottom-[calc(var(--nav-h)+var(--safe-bottom))] z-[800] border-t border-ax-border bg-white/95 px-4 pb-7 pt-3 backdrop-blur lg:bottom-0 lg:left-[248px] lg:pb-3">
        <div className="mx-auto max-w-[680px]">
          <Button variant="charge" size="lg" block loading={busy} disabled={!elig.ok || !chosen || !agree || offline || !validLimit} onClick={start} icon={<ShieldCheck className="h-5 w-5" aria-hidden />}>
            {chosen && chosen.id !== 'demo' ? `Pay ${formatPhp(limitAmount).replace('.00', '')} & start` : `Authorize ${formatPhp(limitAmount).replace('.00', '')} & start`}
          </Button>
        </div>
      </div>
    </div>
  );
}
