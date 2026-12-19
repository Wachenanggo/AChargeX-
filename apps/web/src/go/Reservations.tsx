/**
 * Connector reservations (Cloudflare backend, migration 0015): the driver's open reservation,
 * the "Reserve" action and its terms. Every state shown comes from the server; a reservation is
 * "held" only after the charger confirmed it (state 'active').
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock } from 'lucide-react';
import type { Connector, Reservation, StationWithDetail } from '@achargex/shared';
import { Button, ButtonLink, Card, DemoBadge, Notice } from '../ui';
import { api, idempotencyKey } from '../lib/api';
import { APP_URL, CHARGING_API_URL } from '../lib/config';
import { useNow } from '../lib/hooks';
import { useAuth } from '../auth/AuthProvider';
import { useGo } from './data';
import { cx, formatPhp } from '../lib/format';

const OPEN = new Set<Reservation['state']>(['authorizing', 'requested', 'active']);

/** The signed-in driver's reservations, refreshed while one is waiting on the charger. */
export function useMyReservations() {
  const { user } = useAuth();
  const { offline } = useGo();
  const enabled = !!CHARGING_API_URL && !!user && user.role !== 'guest' && !offline;
  const [list, setList] = useState<Reservation[]>([]);
  const reload = useCallback(() => {
    if (!enabled) return;
    api<Reservation[]>('/api/reservations').then(setList).catch(() => undefined);
  }, [enabled]);
  useEffect(reload, [reload, user?.id]);
  const open = list.find((r) => OPEN.has(r.state));
  const waiting = !!open && (open.state !== 'active' || open.cancelRequested);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(reload, 2500);
    return () => clearInterval(t);
  }, [waiting, reload]);
  return { enabled, list, open, reload, setList };
}

function left(expiresAt: string | undefined, now: number): string {
  const ms = expiresAt ? Date.parse(expiresAt) - now : 0;
  if (ms <= 0) return '0:00';
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const time = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' }) : '');

/** The open reservation at this station (or the one that just ended), with Cancel and Charge now. */
export function ReservationCard({ r, onChange }: { r: Reservation; onChange: (r: Reservation) => void }) {
  const now = useNow(1000);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const cancel = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      onChange(await api<Reservation>(`/api/reservations/${r.id}/cancel`, { method: 'POST' }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const fee = r.feePhp > 0 ? formatPhp(r.feePhp) : '';
  const demo = r.isTest || r.payment?.isDemo;
  const open = OPEN.has(r.state);
  return (
    <Card className="mt-3 p-4" aria-live="polite">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow flex items-center gap-1.5">
            <CalendarClock className="h-4 w-4" aria-hidden /> Reservation · connector -{r.ocppConnectorId}
          </p>
          <p className="mt-1 text-[15px] font-semibold">
            {r.state === 'authorizing' && `Waiting for your ${fee} payment`}
            {r.state === 'requested' && 'Asking the charger to hold it…'}
            {r.state === 'active' && (r.cancelRequested ? 'Cancelling… waiting for the charger' : `Held for you until ${time(r.expiresAt)}`)}
            {r.state === 'used' && 'Used: your session started'}
            {r.state === 'expired' && 'Expired'}
            {r.state === 'cancelled' && 'Cancelled'}
            {r.state === 'failed' && 'Not reserved'}
          </p>
          {r.state === 'active' && !r.cancelRequested && <p className="num mt-0.5 text-[13px] text-ax-muted">{left(r.expiresAt, now)} left</p>}
          {r.error && (r.state === 'failed' || r.state === 'cancelled' || open) && <p className="mt-1 text-[13px] text-ax-muted">{r.error}</p>}
          {fee && open && (
            <p className="mt-1 text-[12px] text-ax-muted">
              Fee {fee}: {r.state === 'active' ? 'kept now that the charger confirmed.' : 'charged only if the charger confirms.'}
            </p>
          )}
          {fee && !open && r.payment && (
            <p className="mt-1 text-[12px] text-ax-muted">
              Fee {r.payment.state === 'captured' ? `${formatPhp(r.payment.capturedAmount ?? r.feePhp)} paid` : r.payment.state === 'voided' || r.payment.state === 'failed' ? 'not charged' : `payment ${r.payment.state}`}
              {' · '}
              <Link to="/wallet" className="font-semibold text-ax-green-text">Payments</Link>
            </p>
          )}
        </div>
        {demo && <DemoBadge />}
      </div>
      {open && (
        <div className="mt-3 flex gap-2">
          {r.state === 'active' && !r.cancelRequested && (
            <ButtonLink to={`/charge/${r.connectorId}`} variant="charge" className="flex-1">
              Charge now
            </ButtonLink>
          )}
          {!r.cancelRequested && (
            <Button variant="secondary" className="flex-1" disabled={busy} onClick={cancel}>
              {busy ? 'Cancelling…' : 'Cancel reservation'}
            </Button>
          )}
        </div>
      )}
      {err && <p className="mt-2 text-[13px] text-ax-deal">{err}</p>}
    </Card>
  );
}

/** "Reserve for N min": shows the terms (fee rule) and the payment method before reserving. */
export function ReserveAction({ station, connector, onReserved }: { station: StationWithDetail; connector: Connector; onReserved: (r: Reservation) => void }) {
  const { config } = useGo();
  const terms = config?.reservation;
  const charger = station.chargers.find((c) => c.id === connector.chargerId);
  const demoOk = !!station.testOnly || !!config?.demoOnLive;
  const usable = (config?.paymentProviders ?? []).filter((p) => p.enabled && (demoOk || !p.isDemo));
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const key = useRef(idempotencyKey());
  if (!terms || charger?.isSimulated) return null;
  const fee = terms.feePhp > 0;
  const chosen = fee ? usable.find((p) => p.id === (provider ?? usable[0]?.id)) : undefined;

  const reserve = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      const r = await api<Reservation>('/api/reservations', {
        method: 'POST',
        body: { connectorId: connector.id, provider: chosen?.id, idempotencyKey: key.current, returnUrl: `${APP_URL}/station/${station.id}` },
      });
      key.current = idempotencyKey();
      if (r.state === 'authorizing' && r.checkoutUrl) {
        window.location.assign(r.checkoutUrl);
        return;
      }
      setOpen(false);
      onReserved(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Button variant="secondary" block className="mt-3" onClick={() => setOpen(true)} icon={<CalendarClock className="h-4 w-4" aria-hidden />}>
        Reserve -{connector.ocppConnectorId} for {terms.minutes} min · {fee ? formatPhp(terms.feePhp) : 'free'}
      </Button>
    );
  }
  return (
    <Card className="mt-3 p-4">
      <p className="text-[15px] font-semibold">
        Reserve connector -{connector.ocppConnectorId} for {terms.minutes} minutes
      </p>
      <p className="mt-1 text-[13px] text-ax-muted">
        The charger holds it for you once it confirms. Only you can start on it until the time runs out.
        {fee
          ? ` Fee ${formatPhp(terms.feePhp)}: nothing is charged unless the charger confirms; once it does, the fee is kept even if you cancel or don't arrive. It is not part of your charging cost.`
          : ' No fee.'}
      </p>
      {fee && (
        usable.length === 0 ? (
          <Notice tone="warn" className="mt-3">No payment method is available for the reservation fee here.</Notice>
        ) : (
          <fieldset className="mt-3 flex flex-col gap-2">
            <legend className="sr-only">Pay the fee with</legend>
            {usable.map((p) => (
              <label key={p.id} className={cx('flex items-center gap-3 rounded-[14px] border p-3 text-[14px]', chosen?.id === p.id ? 'border-ax-green' : 'border-ax-border')}>
                <input type="radio" name="resv-provider" checked={chosen?.id === p.id} onChange={() => setProvider(p.id)} />
                <span className="flex-1 font-semibold">{p.name}</span>
                {p.isDemo && <DemoBadge />}
              </label>
            ))}
          </fieldset>
        )
      )}
      {err && <p className="mt-2 text-[13px] text-ax-deal">{err}</p>}
      <div className="mt-3 flex gap-2">
        <Button variant="secondary" className="flex-1" onClick={() => setOpen(false)} disabled={busy}>
          Not now
        </Button>
        <Button className="flex-1" onClick={reserve} disabled={busy || (fee && !chosen)}>
          {busy ? 'Reserving…' : fee ? `Pay ${formatPhp(terms.feePhp)} & reserve` : 'Reserve'}
        </Button>
      </div>
    </Card>
  );
}
