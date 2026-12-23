import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { ChevronDown, Headset, Info, X, Zap, CheckCircle2, AlertTriangle, Printer, Download, Loader2, BatteryMedium, CreditCard } from 'lucide-react';
import { CONNECTOR_LABEL, type ChargingSession } from '@achargex/shared';
import { Logo, Button, DemoBadge, ConfirmDialog, Notice } from '../../ui';
import { api } from '../../lib/api';
import { useLive, useRefreshOn } from '../../lib/live';
import { paymentName, paymentOutcome, receiptFigures, receiptFileName, receiptText, refundLine, type ReceiptData } from '../receipt';
import { RefundClaims } from '../RefundClaims';
import { useNow } from '../../lib/hooks';
import { duration, formatPhp, kwh, kw, dateTime, cx } from '../../lib/format';
import { ProgressRing } from '../components/ProgressRing';

type Detail = ReceiptData;

export default function LiveSession() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<Detail>();
  const [err, setErr] = useState<string>();
  const [confirmStop, setConfirmStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const now = useNow(1000);

  const load = () =>
    api<Detail>(`/api/sessions/${id}`)
      .then((x) => {
        setD(x);
        setErr(undefined);
      })
      .catch((e) => setErr((e as Error).message));

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000); // fallback if the live connection drops
    return () => clearInterval(t);
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cloudflare: the session row changes only on the charger's meter values, start and stop (SQL).
  useRefreshOn(['charging_sessions', 'payment_transactions'], () => void load(), (e) => (e.table === 'charging_sessions' ? e.id === id : e.sessionId === id));
  useLive((e) => {
    if (e.type === 'session' && e.session.id === id) setD((x) => (x ? { ...x, session: e.session } : x));
    if (e.type === 'payment' && e.payment.sessionId === id) setD((x) => (x ? { ...x, payment: e.payment } : x));
  });

  const s = d?.session;

  // Client-side history of charger-reported samples (kW over time) for the chart.
  const [hist, setHist] = useState<{ t: number; kw: number; kwh: number }[]>([]);
  useEffect(() => {
    if (!s || s.state !== 'charging') return;
    setHist((h) => {
      const last = h[h.length - 1];
      if (last && last.kwh === s.energyWh / 1000 && last.kw === s.powerW / 1000) return h;
      return [...h, { t: Date.now(), kw: s.powerW / 1000, kwh: s.energyWh / 1000 }].slice(-120);
    });
  }, [s?.energyWh, s?.powerW, s?.state]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!s) {
    return (
      <Shell>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-ax-navy-sub">
          {err ? (
            <>
              <AlertTriangle className="h-8 w-8 text-ax-deal" />
              <p>{err}</p>
              <Button variant="dark" onClick={() => nav('/')}>
                Go home
              </Button>
            </>
          ) : (
            <Loader2 className="h-8 w-8 animate-spin text-ax-green" />
          )}
        </div>
      </Shell>
    );
  }

  if (s.state === 'completed') return <Receipt d={d!} />;

  const stop = async () => {
    setStopping(true);
    try {
      const r = await api<ChargingSession>(`/api/sessions/${id}/stop`, { method: 'POST' });
      setD((x) => (x ? { ...x, session: r } : x));
      setConfirmStop(false);
    } catch (e) {
      setErr((e as Error).message);
      setConfirmStop(false);
    } finally {
      setStopping(false);
    }
  };

  const elapsed = s.startedAt ? now - new Date(s.startedAt).getTime() : 0;
  const frac = s.limitPhp ? s.costPhp / s.limitPhp : 0;
  const failed = s.state === 'failed' || s.state === 'cancelled';
  const waiting = s.state === 'authorizing' || s.state === 'authorized' || s.state === 'starting';
  // Gateway methods: the session waits for the signed payment confirmation before the charger is asked to start.
  const awaitingPayment = s.state === 'authorizing';
  // "Tap my card" (migration 0013): the hold is in place and the charger waits for the driver's RFID card.
  const awaitingCard = s.state === 'starting' && s.startMode === 'card';
  const tapLeftS = awaitingCard && s.cardTapExpiresAt ? Math.max(0, Math.round((Date.parse(s.cardTapExpiresAt) - now) / 1000)) : 0;
  const checkoutUrl = d?.payment?.checkoutUrl;

  return (
    <Shell>
      <div className="mx-4 flex items-start justify-between rounded-[16px] bg-ax-navy-card px-4 py-3.5">
        <span className="flex min-w-0 flex-col gap-0.5">
          <span aria-live="polite" aria-atomic="true" className={cx('text-[11px] font-bold tracking-[1.4px]', failed ? 'text-ax-deal' : 'text-ax-green')}>
            {awaitingPayment ? 'WAITING FOR PAYMENT' : awaitingCard ? 'TAP YOUR CARD' : waiting ? 'CONNECTING TO CHARGER' : s.state === 'charging' ? 'CHARGING IN PROGRESS' : s.state === 'stopping' ? 'STOPPING' : failed ? 'SESSION NOT STARTED' : s.state.toUpperCase()}
          </span>
          <span className="truncate text-[16px] font-semibold">{d?.station?.name}</span>
          <span className="num truncate text-[12px] text-ax-navy-sub">
            {d?.connector?.label} · {d?.connector && CONNECTOR_LABEL[d.connector.type]}
          </span>
        </span>
        {(s.isSimulated || s.isDemoPayment || d?.payment?.isDemo) && <DemoBadge dark />}
      </div>

      {failed ? (
        <div className="mx-4 mt-8 flex flex-1 flex-col items-center text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-ax-navy-card">
            <AlertTriangle className="h-8 w-8 text-ax-deal" />
          </span>
          <h1 className="mt-4 text-[22px] font-bold">{s.state === 'cancelled' ? 'Session cancelled' : "Charging didn't start"}</h1>
          <p className="mt-2 max-w-xs text-[14px] text-ax-navy-sub">{s.error}</p>
          {d?.payment && <p className="mt-4 rounded-[12px] bg-ax-navy-card px-4 py-3 text-[13px] text-ax-navy-sub">{paymentOutcome(d.payment)}</p>}
          <div className="mt-auto flex w-full gap-2 pb-6 pt-6">
            <Button variant="dark" size="lg" block onClick={() => nav('/')}>
              Home
            </Button>
            {d?.station && (
              <Button variant="charge" size="lg" block onClick={() => nav(`/station/${d.station!.id}`)}>
                Try again
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="flex justify-center py-3">
            <ProgressRing fraction={waiting ? 0 : frac} size={290} label={awaitingPayment ? 'Waiting for payment' : awaitingCard ? 'Waiting for your card' : waiting ? 'Waiting for charger' : `${Math.round(frac * 100)} percent of the ${formatPhp(s.limitPhp)} limit used`}>
              {awaitingPayment ? (
                <>
                  <CreditCard className="h-7 w-7 text-ax-green" aria-hidden />
                  <span className="mt-2 max-w-[180px] text-center text-[13px] text-ax-navy-sub">
                    Waiting for your {formatPhp(s.limitPhp)} payment. The charger starts once the payment is confirmed.
                  </span>
                </>
              ) : awaitingCard ? (
                <>
                  <CreditCard className="h-7 w-7 text-ax-green" aria-hidden />
                  <span className="mt-2 max-w-[190px] text-center text-[13px] text-ax-navy-sub">
                    {tapLeftS > 0
                      ? `Tap your card on the charger within ${Math.floor(tapLeftS / 60)}:${String(tapLeftS % 60).padStart(2, '0')}. Plug in first.`
                      : 'Time is up. This session will be cancelled and the hold released.'}
                  </span>
                </>
              ) : waiting ? (
                <>
                  <Loader2 className="h-7 w-7 animate-spin text-ax-green" aria-hidden />
                  <span className="mt-2 max-w-[170px] text-center text-[13px] text-ax-navy-sub">Waiting for the charger to confirm. Make sure the cable is plugged in.</span>
                </>
              ) : (
                <>
                  <Zap className="h-[22px] w-[22px] fill-ax-green text-ax-green" aria-hidden />
                  <span className="num text-[44px] font-bold tracking-[-1px]" aria-live="polite">
                    {kwh(s.energyWh)}
                  </span>
                  <span className="text-[13px] font-medium text-ax-navy-sub">kWh delivered</span>
                </>
              )}
            </ProgressRing>
          </div>

          {awaitingPayment && (
            <div className="mx-4 mb-3 flex flex-col gap-2">
              {checkoutUrl ? (
                <a href={checkoutUrl} className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-ax-green px-5 text-[16px] font-bold text-ax-navy">
                  <CreditCard className="h-5 w-5" aria-hidden />
                  Pay now · {paymentName(d?.payment)}
                </a>
              ) : (
                <Notice dark tone="warn">
                  The payment link is no longer available. Cancel this session and start again. You have not been charged.
                </Notice>
              )}
            </div>
          )}

          <div className="mx-4 flex flex-col gap-2.5 rounded-[20px] bg-ax-navy-card p-3.5">
            <div className="flex items-center justify-between px-0.5">
              <span className="text-[15px] font-semibold">
                {s.state === 'charging' ? (
                  <>
                    Charging at <span className="text-ax-green">{kw(s.powerW)} kW</span>
                  </>
                ) : s.state === 'stopping' ? (
                  'Waiting for final meter reading…'
                ) : awaitingPayment ? (
                  'Waiting for payment…'
                ) : awaitingCard ? (
                  'Waiting for your card…'
                ) : (
                  'Preparing…'
                )}
              </span>
              <span className="num text-[15px] text-[#DCE4EF]">{duration(elapsed)}</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1 rounded-[14px] bg-ax-navy-deep p-3">
                <span className="text-[10px] font-semibold tracking-[1.3px] text-ax-navy-sub">ESTIMATED COST</span>
                <span className="num text-[22px] font-bold">{formatPhp(s.costPhp)}</span>
              </div>
              <div className="flex flex-col gap-1 rounded-[14px] bg-ax-navy-deep p-3">
                <span className="text-[10px] font-semibold tracking-[1.3px] text-ax-navy-sub">SPENDING LIMIT</span>
                <span className="num text-[22px] font-bold">{formatPhp(s.limitPhp)}</span>
              </div>
            </div>
            {s.socPercent !== undefined && (
              <div className="flex items-center justify-between gap-2 rounded-[14px] bg-ax-navy-deep px-3 py-2.5 text-[13px]">
                <span className="flex items-center gap-2 text-ax-navy-sub">
                  <BatteryMedium className="h-4 w-4 text-ax-green" aria-hidden />
                  Battery
                </span>
                <span className="flex items-center gap-2">
                  <span className="num text-[16px] font-bold">{Math.round(s.socPercent)}%</span>
                  <span className="text-[11px] text-ax-navy-sub">{s.isSimulated ? 'simulated' : 'from charger'}</span>
                </span>
              </div>
            )}
            <PowerChart samples={hist} />
            <div className="flex items-start gap-2.5 p-0.5">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-ax-navy-sub" aria-hidden />
              <span className="text-[12px] leading-relaxed text-ax-navy-sub">
                Stops automatically at {formatPhp(s.limitPhp)}. Final total is confirmed by the charger after you stop.
                {s.isSimulated && ' Simulated session — energy is generated by the AChargeX simulator, no real charger is controlled.'}
              </span>
            </div>
          </div>
          {(s.error || err) && (
            <div className="mx-4 mt-3">
              <Notice dark tone="warn">
                {s.error ?? err}
              </Notice>
            </div>
          )}

          <div className="mt-auto px-4 pb-7 pt-4">
            <Button variant="dark" size="lg" block onClick={() => setConfirmStop(true)} disabled={s.state === 'stopping'} loading={s.state === 'stopping'} icon={<X className="h-[18px] w-[18px]" strokeWidth={2.4} aria-hidden />}>
              {waiting ? 'Cancel' : s.state === 'stopping' ? 'Stopping…' : 'Stop charging'}
            </Button>
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmStop}
        dark
        title={waiting ? 'Cancel this session?' : 'Stop charging?'}
        body={
          awaitingPayment
            ? 'The charger will not start. Nothing has been charged; if you already paid, the full amount is returned automatically.'
            : waiting
              ? 'The hold will be released and the charger will not start.'
              : `You'll be charged for ${kwh(s.energyWh)} kWh so far (about ${formatPhp(s.costPhp)}). Unplug after the charger confirms.`
        }
        confirmLabel={waiting ? 'Cancel session' : 'Stop charging'}
        danger
        busy={stopping}
        onCancel={() => setConfirmStop(false)}
        onConfirm={stop}
      />
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const nav = useNavigate();
  return (
    <div className="flex min-h-dvh justify-center bg-ax-navy-deep text-white">
      <div className="flex min-h-dvh w-full max-w-[520px] flex-col pt-safe" style={{ paddingBottom: 'var(--safe-bottom)' }}>
        <div className="flex h-16 items-center justify-between px-3">
          <button type="button" aria-label="Minimize" onClick={() => nav('/')} className="inline-flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/10">
            <ChevronDown className="h-[22px] w-[22px]" strokeWidth={2.2} />
          </button>
          <Logo dark />
          <Link to="/account#support" aria-label="Support" className="inline-flex h-11 w-11 items-center justify-center rounded-[12px] bg-white text-ax-navy">
            <Headset className="h-5 w-5" />
          </Link>
        </div>
        {children}
      </div>
    </div>
  );
}

function Receipt({ d }: { d: Detail }) {
  const s = d.session;
  const nav = useNavigate();
  const { ms, charged, released, isDemo, stopReason, settling, prepaid, refunds, refunded } = receiptFigures(d);
  const download = () => {
    const url = URL.createObjectURL(new Blob([receiptText(d)], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = receiptFileName(d);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="flex min-h-dvh justify-center bg-ax-bg">
      <div className="flex w-full max-w-[520px] flex-col px-4 pb-8 pt-safe">
        <div className="flex h-16 items-center justify-center print:hidden">
          <Logo />
        </div>
        <div className="flex flex-col items-center text-center">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-ax-mint">
            <CheckCircle2 className="h-9 w-9 text-ax-green-text" aria-hidden />
          </span>
          <h1 className="mt-3 text-[24px] font-extrabold tracking-[-0.5px]">Charging complete</h1>
          <p className="mt-1 text-[14px] text-ax-muted">You can unplug your vehicle.</p>
        </div>

        <section className="relative mt-6 overflow-hidden rounded-[22px] border border-ax-border bg-white" aria-label="Receipt">
          {isDemo && (
            <div className="bg-ax-navy px-4 py-2 text-center text-[11px] font-bold tracking-[1.2px] text-white">DEMO RECEIPT · NO REAL PAYMENT WAS MADE</div>
          )}
          <div className="p-5">
            <p className="eyebrow">Total charged</p>
            <p className="num mt-1 text-[36px] font-bold">{formatPhp(charged)}</p>
            <div className="mt-4 grid grid-cols-3 gap-3 border-y border-dashed border-ax-border py-4">
              <div>
                <p className="eyebrow">Energy</p>
                <p className="num mt-0.5 text-[16px] font-bold">{kwh(s.energyWh)} kWh</p>
              </div>
              <div>
                <p className="eyebrow">Duration</p>
                <p className="num mt-0.5 text-[16px] font-bold">{duration(ms)}</p>
              </div>
              <div>
                <p className="eyebrow">Rate</p>
                <p className="num mt-0.5 text-[16px] font-bold">{formatPhp(s.pricePerKwh)}</p>
              </div>
            </div>
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 text-[13px]">
              {s.discountPhp ? (
                <>
                  <dt className="text-ax-muted">Voucher</dt>
                  <dd className="num text-right font-semibold">−{formatPhp(s.discountPhp)} off {formatPhp(s.costPhp)} of energy</dd>
                </>
              ) : null}
              <dt className="text-ax-muted">Station</dt>
              <dd className="text-right font-semibold">{d.station?.name}</dd>
              <dt className="text-ax-muted">Connector</dt>
              <dd className="num text-right">{d.connector?.label}</dd>
              <dt className="text-ax-muted">Started</dt>
              <dd className="text-right">{dateTime(s.startedAt)}</dd>
              <dt className="text-ax-muted">Ended</dt>
              <dd className="text-right">{dateTime(s.stoppedAt)}</dd>
              <dt className="text-ax-muted">Stop reason</dt>
              <dd className="text-right">{stopReason}</dd>
              <dt className="text-ax-muted">Battery at stop</dt>
              <dd className="num text-right">{s.socPercent !== undefined ? `${Math.round(s.socPercent)}%${s.isSimulated ? ' (simulated)' : ' (from charger)'}` : 'Not reported'}</dd>
              <dt className="text-ax-muted">Meter</dt>
              <dd className="num text-right text-[12px]">
                {s.meterStartWh !== undefined && s.meterStopWh !== undefined ? `${s.meterStartWh.toLocaleString()} → ${s.meterStopWh.toLocaleString()} Wh` : 'Not reported'}
              </dd>
              <dt className="text-ax-muted">{prepaid ? 'Prepaid' : 'Hold'}</dt>
              <dd className="num text-right">{d.payment ? formatPhp(d.payment.holdAmount) : '—'}</dd>
              <dt className="text-ax-muted">{prepaid ? 'Unused' : 'Released'}</dt>
              <dd className="num text-right text-ax-green-text">
                {formatPhp(released)}
                {settling && <span className="block text-[11px] font-normal text-ax-muted">settling with the payment provider</span>}
              </dd>
              {refunds.map((r) => (
                <div key={r.id} className="contents">
                  <dt className="text-ax-muted">Refund</dt>
                  <dd className="text-right">{refundLine(r)}</dd>
                </div>
              ))}
              {refunded > 0 && (
                <>
                  <dt className="text-ax-muted">Refunded total</dt>
                  <dd className="num text-right">{formatPhp(refunded)}</dd>
                </>
              )}
              <dt className="text-ax-muted">Payment</dt>
              <dd className="text-right">
                {paymentName(d.payment)} · {d.payment?.state}
              </dd>
              <dt className="text-ax-muted">Reference</dt>
              <dd className="num truncate text-right text-[11px]">{s.id.slice(0, 18)}</dd>
            </dl>
          </div>
        </section>
        <RefundClaims sessionId={s.id} />
        <div className="mt-6 grid grid-cols-2 gap-2 print:hidden">
          <Button variant="secondary" size="lg" block onClick={() => window.print()} icon={<Printer className="h-4 w-4" aria-hidden />}>
            Print / PDF
          </Button>
          <Button variant="secondary" size="lg" block onClick={download} icon={<Download className="h-4 w-4" aria-hidden />}>
            Download
          </Button>
          <Button size="lg" block className="col-span-2" onClick={() => nav('/')}>
            Done
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Small power-over-time chart (kW) from charger-reported samples. */
function PowerChart({ samples }: { samples: { t: number; kw: number; kwh: number }[] }) {
  const W = 300;
  const H = 64;
  if (samples.length < 2) {
    return <p className="px-0.5 text-[12px] text-ax-navy-sub">Power history appears as the charger reports readings.</p>;
  }
  const max = Math.max(1, ...samples.map((x) => x.kw));
  const pts = samples.map((x, i) => `${(i / (samples.length - 1)) * W},${H - (x.kw / max) * (H - 6) - 3}`).join(' ');
  const last = samples[samples.length - 1];
  return (
    <figure className="flex flex-col gap-1 px-0.5" aria-label="Charging power over time">
      <div className="flex justify-between text-[10px] font-semibold tracking-[1.3px] text-ax-navy-sub">
        <span>POWER</span>
        <span className="num">peak {max.toFixed(1)} kW</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-16 w-full" preserveAspectRatio="none" role="img" aria-label={`Peak ${max.toFixed(1)} kilowatts, ${last.kwh.toFixed(2)} kilowatt-hours so far`}>
        <polyline points={pts} fill="none" stroke="#00BF80" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
    </figure>
  );
}
