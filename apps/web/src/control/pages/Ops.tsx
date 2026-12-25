import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, X, BadgeCheck } from 'lucide-react';
import { ALL_ROLES, ROLE_LABEL, can, CONNECTOR_LABEL, type Alert, type AuditLog, type ChargingSession, type PaymentRefund, type PaymentTransaction, type StationWithDetail, type Permission, type Role } from '@achargex/shared';
import { useApi } from '../../lib/hooks';
import { useLive, useRefreshOn } from '../../lib/live';
import { api, idempotencyKey } from '../../lib/api';
import { CONTROL_API_ON_WORKER } from '../../lib/config';
import { useAuth } from '../../auth/AuthProvider';
import { ConfirmDialog, Notice, Segmented, Sheet, TableScroll, LoadError } from '../../ui';
import { Panel, PageHead, CtlBadge, CtlButton, th, td } from '../ui';
import { dateTime, formatPhp, kwh, timeAgo, cx } from '../../lib/format';

// ---------------------------------------------------------------- Sessions
export function ControlSessions() {
  const q = useApi<ChargingSession[]>('/api/control/sessions');
  const [f, setF] = useState<'all' | 'active' | 'completed' | 'failed'>('all');
  useRefreshOn(['charging_sessions'], q.reload);
  useLive((e) => {
    if (e.type === 'session') q.setData((l) => (l?.some((s) => s.id === e.session.id) ? l.map((s) => (s.id === e.session.id ? e.session : s)) : [e.session, ...(l ?? [])]));
  });
  const rows = (q.data ?? []).filter((s) =>
    f === 'all' ? true : f === 'active' ? ['starting', 'charging', 'stopping'].includes(s.state) : f === 'completed' ? s.state === 'completed' : ['failed', 'cancelled'].includes(s.state),
  );
  return (
    <div className="flex flex-col gap-5">
      <PageHead title="Sessions" sub="All charging sessions across the network" action={<Segmented dark label="Filter" value={f} onChange={setF} options={[{ value: 'all', label: 'All' }, { value: 'active', label: 'Active' }, { value: 'completed', label: 'Done' }, { value: 'failed', label: 'Failed' }]} />} />
      <LoadError dark what="sessions" of={[q]} />
      <Panel pad={false}>
        <TableScroll label="Sessions">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead>
              <tr className="border-b border-ctl-line">
                <th scope="col" className={th}>Created</th>
                <th scope="col" className={th}>Charger</th>
                <th scope="col" className={th}>Tx ID</th>
                <th scope="col" className={th}>State</th>
                <th scope="col" className={cx(th, 'text-right')}>Energy</th>
                <th scope="col" className={cx(th, 'text-right')}>Cost</th>
                <th scope="col" className={cx(th, 'text-right')}>Limit</th>
                <th scope="col" className={th}>Stop reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ctl-line">
              {rows.map((s) => (
                <tr key={s.id} className="hover:bg-ctl-raised/50">
                  <td className={td}>{dateTime(s.createdAt)}</td>
                  <td className={td}>
                    <Link to={`/control/chargers/${s.chargerIdentity}`} className="num hover:text-ax-green">
                      {s.chargerIdentity}
                    </Link>
                  </td>
                  <td className={cx(td, 'num text-ctl-sub')}>{s.ocppTransactionId ?? '—'}</td>
                  <td className={td}>
                    <CtlBadge tone={s.state === 'charging' ? 'green' : s.state === 'failed' ? 'red' : s.state === 'completed' ? 'muted' : 'blue'}>{s.state}</CtlBadge> {s.isSimulated && <CtlBadge tone="amber">SIM</CtlBadge>}
                  </td>
                  <td className={cx(td, 'num text-right')}>{kwh(s.energyWh)}</td>
                  <td className={cx(td, 'num text-right')}>{formatPhp(s.costPhp)}</td>
                  <td className={cx(td, 'num text-right text-ctl-sub')}>{formatPhp(s.limitPhp)}</td>
                  <td className={cx(td, 'text-ctl-sub')}>{s.error ?? s.stopReason ?? '—'}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className={cx(td, 'text-ctl-sub')}>
                    {q.data ? 'No sessions.' : q.error ? 'Not loaded.' : 'Loading…'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TableScroll>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Approvals
export function Approvals() {
  const q = useApi<StationWithDetail[]>('/api/stations?scope=all');
  const { user } = useAuth();
  const [err, setErr] = useState<string>();
  const [act, setAct] = useState<{ s: StationWithDetail; to: 'approved' | 'rejected' | 'suspended' } | null>(null);
  const [busy, setBusy] = useState(false);
  useRefreshOn(['stations', 'chargers'], q.reload);
  useLive((e) => {
    if (e.type === 'station') q.setData((l) => l?.map((s) => (s.id === e.station.id ? e.station : s)));
    if (e.type === 'charger') q.setData((l) => l?.map((s) => (s.id === e.stationId ? { ...s, chargers: s.chargers.map((c) => (c.id === e.charger.id ? { ...c, ...e.charger } : c)) } : s)));
  });
  if (!can(user?.role, 'admin:approve_stations')) return <Notice dark>Administrator access required.</Notice>;
  const pending = (q.data ?? []).filter((s) => s.listingStatus === 'pending');
  const approved = (q.data ?? []).filter((s) => s.listingStatus === 'approved');
  const needsCommission = approved.flatMap((s) => s.chargers.filter((c) => !c.commissioned).map((c) => ({ s, c })));

  const transition = async () => {
    if (!act) return;
    setBusy(true);
    setErr(undefined);
    try {
      await api(`/api/stations/${act.s.id}/status`, { method: 'POST', body: { to: act.to } });
      q.reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setAct(null);
    }
  };
  const commission = async (sid: string, cid: string) => {
    setErr(undefined);
    try {
      await api(`/api/stations/${sid}/chargers/${cid}/commission`, { method: 'POST' });
      q.reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHead title="Approvals & commissioning" sub="Review station listings and enable verified chargers for live charging" />
      <LoadError dark what="stations" of={[q]} />
      {err && <Notice dark tone="error">{err}</Notice>}
      <Panel title={q.data ? `Pending review · ${pending.length}` : 'Pending review'} pad={false}>
        <ul className="divide-y divide-ctl-line">
          {pending.map((s) => (
            <li key={s.id} className="flex flex-col gap-3 p-4 md:flex-row md:items-center">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-white">{s.name}</p>
                <p className="text-[12px] text-ctl-sub">
                  {s.address}, {s.city} · {s.lat.toFixed(4)}, {s.lng.toFixed(4)} · {s.access}
                </p>
                <p className="mt-1 text-[12px] text-ctl-sub">
                  {s.chargers.length} charger(s): {s.connectors.map((k) => `${CONNECTOR_LABEL[k.type]} ${k.powerKw}kW`).join(', ')} · ₱{s.tariffs.map((t) => t.pricePerKwh).join(' / ₱')}/kWh
                </p>
              </div>
              <div className="flex gap-2">
                <CtlButton tone="danger" onClick={() => setAct({ s, to: 'rejected' })}>
                  <X className="h-3.5 w-3.5" /> Reject
                </CtlButton>
                <CtlButton tone="primary" onClick={() => setAct({ s, to: 'approved' })}>
                  <Check className="h-3.5 w-3.5" /> Approve listing
                </CtlButton>
              </div>
            </li>
          ))}
          {pending.length === 0 && <li className="p-4 text-[13px] text-ctl-sub">{q.data ? 'Nothing waiting for review.' : q.error ? 'Not loaded.' : 'Loading…'}</li>}
        </ul>
      </Panel>

      <Panel title={q.data ? `Awaiting commissioning · ${needsCommission.length}` : 'Awaiting commissioning'} pad={false}>
        <ul className="divide-y divide-ctl-line">
          {needsCommission.map(({ s, c }) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <p className="num font-semibold text-white">{c.ocppIdentity}</p>
                <p className="text-[12px] text-ctl-sub">
                  {s.name} · {c.connected ? `connected · OCPP ${c.ocppVersion}` : 'not connected yet'}
                </p>
              </div>
              <CtlButton tone="primary" disabled={!c.connected} onClick={() => commission(s.id, c.id)} title={c.connected ? '' : 'The charger must connect (BootNotification) first'}>
                <BadgeCheck className="h-3.5 w-3.5" /> Commission
              </CtlButton>
            </li>
          ))}
          {needsCommission.length === 0 && <li className="p-4 text-[13px] text-ctl-sub">{q.data ? 'All approved chargers are commissioned.' : q.error ? 'Not loaded.' : 'Loading…'}</li>}
        </ul>
      </Panel>

      <Panel title={q.data ? `Approved stations · ${approved.length}` : 'Approved stations'} pad={false}>
        <ul className="divide-y divide-ctl-line">
          {approved.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
              <span className="min-w-0 flex-1 truncate">
                <span className="font-semibold text-white">{s.name}</span> <span className="text-ctl-sub">· {s.city}</span> {s.isDemo && <CtlBadge tone="amber">demo</CtlBadge>}
              </span>
              <CtlButton tone="danger" onClick={() => setAct({ s, to: 'suspended' })}>
                Suspend
              </CtlButton>
            </li>
          ))}
        </ul>
      </Panel>

      <ConfirmDialog
        dark
        open={!!act}
        busy={busy}
        title={act ? `${act.to === 'approved' ? 'Approve' : act.to === 'rejected' ? 'Reject' : 'Suspend'} ${act.s.name}?` : ''}
        body={
          act?.to === 'approved'
            ? 'The listing becomes visible to drivers. Live charging still requires each charger to be connected and commissioned.'
            : act?.to === 'suspended'
              ? 'The station is hidden from drivers and its chargers are decommissioned until reinstated.'
              : 'The owner can edit and resubmit.'
        }
        confirmLabel={act?.to === 'approved' ? 'Approve' : act?.to === 'rejected' ? 'Reject' : 'Suspend'}
        danger={act?.to !== 'approved'}
        onCancel={() => setAct(null)}
        onConfirm={transition}
      />
    </div>
  );
}

// ---------------------------------------------------------------- Alerts
export function Alerts() {
  const q = useApi<Alert[]>('/api/control/alerts');
  const [showAck, setShowAck] = useState(false);
  useRefreshOn(['alerts'], q.reload);
  useLive((e) => {
    if (e.type === 'alert') q.setData((l) => [e.alert, ...(l ?? [])]);
  });
  const rows = (q.data ?? []).filter((a) => showAck || !a.acknowledged);
  return (
    <div className="flex flex-col gap-5">
      <PageHead title="Alerts" action={<Segmented dark label="Show" value={showAck ? 'all' : 'open'} onChange={(v) => setShowAck(v === 'all')} options={[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All' }]} />} />
      <LoadError dark what="alerts" of={[q]} />
      {CONTROL_API_ON_WORKER && <AlertEmail />}
      <Panel pad={false}>
        <ul className="divide-y divide-ctl-line">
          {rows.map((a) => (
            <li key={a.id} className={cx('flex flex-wrap items-start gap-3 px-4 py-3', a.acknowledged && 'opacity-60')}>
              <CtlBadge tone={a.severity === 'critical' ? 'red' : a.severity === 'warning' ? 'amber' : 'muted'}>{a.severity}</CtlBadge>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-white">{a.message}</p>
                <p className="text-[11px] text-ctl-sub">
                  {a.chargerIdentity && (
                    <Link to={`/control/chargers/${a.chargerIdentity}`} className="num hover:text-ax-green">
                      {a.chargerIdentity}
                    </Link>
                  )}{' '}
                  · {timeAgo(a.at)}
                </p>
              </div>
              {!a.acknowledged && (
                <CtlButton
                  onClick={async () => {
                    await api(`/api/control/alerts/${a.id}/ack`, { method: 'POST' });
                    q.setData((l) => l?.map((x) => (x.id === a.id ? { ...x, acknowledged: true } : x)));
                  }}
                >
                  Acknowledge
                </CtlButton>
              )}
            </li>
          ))}
          {rows.length === 0 && <li className="p-4 text-[13px] text-ctl-sub">{q.data ? 'No alerts.' : q.error ? 'Not loaded.' : 'Loading…'}</li>}
        </ul>
      </Panel>
    </div>
  );
}

/** Which alerts this person gets by email (0034). Everyone chooses for themselves. */
function AlertEmail() {
  const q = useApi<{ level: 'critical' | 'all' | 'none'; emailOff: boolean; sending: boolean }>('/api/control/alert-email');
  const [err, setErr] = useState<string>();
  const set = async (level: 'critical' | 'all' | 'none') => {
    setErr(undefined);
    try {
      const r = await api<NonNullable<typeof q.data>>('/api/control/alert-email', { method: 'POST', body: { level } });
      q.setData(() => r);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const d = q.data;
  return (
    <Panel title="Alerts by email">
      <div className="flex flex-wrap items-center gap-3">
        {d && <Segmented dark label="Email me" value={d.level} onChange={set} options={[{ value: 'critical', label: 'Critical' }, { value: 'all', label: 'All' }, { value: 'none', label: 'None' }]} />}
        <p className="min-w-[200px] flex-1 text-[12px] text-ctl-sub">
          Only for you. Critical: a fault, a lost connection during a charge, or a charger offline for 10 minutes. All: warnings too.
        </p>
      </div>
      {d && d.level !== 'none' && !d.sending && <p className="mt-2 text-[12px] text-ax-deal">This server does not send email yet. Your choice is saved for when it does.</p>}
      {d?.emailOff && d.level !== 'none' && <p className="mt-2 text-[12px] text-ax-deal">Email is off in your account. Turn it on in Account, under Notifications.</p>}
      {(err || q.error) && <p className="mt-2 text-[12px] text-ax-deal">{err ?? q.error?.message}</p>}
    </Panel>
  );
}

// ---------------------------------------------------------------- Payments
/** Reconciliation rows from cf_control_reconciliation (migrations 0009 + 0012), Cloudflare backend only. */
interface ReconRow {
  kind: string;
  at?: string;
  sessionId?: string;
  paymentId?: string;
  refundId?: string;
  gateway?: string;
  isDemo?: boolean;
  costPhp?: number;
  capturedPhp?: number;
  holdPhp?: number;
  settlePhp?: number;
  amountPhp?: number;
  attempts?: number;
  error?: string;
  note?: string;
  refundKind?: string;
  paymentState?: string;
  chargerIdentity?: string;
}

const RECON_LABEL: Record<string, string> = {
  completed_not_captured: 'Completed, not captured',
  capture_differs_from_cost: 'Capture differs from cost',
  hold_open_over_24h: 'Hold open over 24 h',
  failed_session_hold_not_voided: 'Failed session, hold not released',
  charging_without_meter_30min: 'Charging, no meter values for 30 min',
  settlement_retrying: 'Settlement retrying',
  payment_review: 'Payment needs review',
  refund_failed: 'Refund failed',
  refund_pending_over_24h: 'Refund pending over 24 h',
  checkout_pending_expired: 'Checkout expired, still pending',
  paid_after_failure: 'Paid after failure',
  captured_without_completed_session: 'Money kept, session not completed',
  refunds_exceed_capture: 'Refunds exceed capture',
  demo_on_live_charger: 'DEMO payment on a real charger (nothing collected)',
};
const RECON_RED = new Set([
  'payment_review',
  'refund_failed',
  'paid_after_failure',
  'capture_differs_from_cost',
  'captured_without_completed_session',
  'refunds_exceed_capture',
]);

function reconDetail(r: ReconRow): string {
  const parts: string[] = [];
  if (r.paymentId) parts.push(`payment ${r.paymentId.slice(0, 8)}`);
  if (r.sessionId) parts.push(`session ${r.sessionId.slice(0, 8)}`);
  if (r.chargerIdentity) parts.push(r.chargerIdentity);
  if (r.gateway) parts.push(r.gateway);
  if (r.costPhp !== undefined) parts.push(`cost ${formatPhp(Number(r.costPhp))}`);
  if (r.capturedPhp !== undefined && r.capturedPhp !== null) parts.push(`captured ${formatPhp(Number(r.capturedPhp))}`);
  if (r.holdPhp !== undefined) parts.push(`hold ${formatPhp(Number(r.holdPhp))}`);
  if (r.settlePhp !== undefined && r.settlePhp !== null) parts.push(`settle ${formatPhp(Number(r.settlePhp))}`);
  if (r.amountPhp !== undefined && r.amountPhp !== null) parts.push(`${r.kind === 'refunds_exceed_capture' ? 'refunded' : r.refundKind === 'unused_prepayment' ? 'unused prepayment' : 'amount'} ${formatPhp(Number(r.amountPhp))}`);
  if (r.attempts) parts.push(`${r.attempts} attempt${r.attempts === 1 ? '' : 's'}`);
  if (r.note) parts.push(r.note);
  if (r.error) parts.push(`error: ${r.error}`);
  return parts.join(' · ');
}

const PROVIDER_LABEL: Record<string, string> = { demo: 'DEMO', gcash: 'GCash', maya: 'Maya', card: 'Card', qrph: 'QR Ph' };

export function Payments() {
  const q = useApi<PaymentTransaction[]>('/api/control/payments');
  // Reconciliation and refunds exist on the Cloudflare backend only (cf_control_reconciliation, cf_admin_refund).
  const recon = useApi<ReconRow[]>(CONTROL_API_ON_WORKER ? '/api/control/reconciliation' : null);
  useRefreshOn(['payment_transactions'], () => {
    q.reload();
    if (CONTROL_API_ON_WORKER) recon.reload();
  });
  useLive((e) => {
    if (e.type === 'payment') q.setData((l) => (l?.some((p) => p.id === e.payment.id) ? l.map((p) => (p.id === e.payment.id ? e.payment : p)) : [e.payment, ...(l ?? [])]));
  });
  const [refundFor, setRefundFor] = useState<PaymentTransaction>();
  const [stage, setStage] = useState<'edit' | 'confirm'>('edit');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [refundErr, setRefundErr] = useState<string>();
  const [done, setDone] = useState<string>();
  const key = useRef('');
  const [retryFor, setRetryFor] = useState<PaymentRefund>();
  const [checked, setChecked] = useState(false);

  const rows = q.data ?? [];
  const captured = rows.filter((p) => p.state === 'captured' || p.state === 'partially_refunded').reduce((a, p) => a + (p.capturedAmount ?? 0), 0);
  const held = rows.filter((p) => p.state === 'authorized').reduce((a, p) => a + p.holdAmount, 0);
  const awaiting = rows.filter((p) => p.state === 'pending').reduce((a, p) => a + p.holdAmount, 0);
  const refundsOpen = rows.flatMap((p) => p.refunds ?? []).filter((r) => r.state === 'requested' || r.state === 'processing').reduce((a, r) => a + r.amount, 0);
  const amt = Math.round(Number(amount) * 100) / 100;
  const amountOk = refundFor !== undefined && Number.isFinite(amt) && amt > 0 && amt <= (refundFor.refundable ?? 0);
  const reasonOk = reason.trim().length >= 3;

  const openRefund = (p: PaymentTransaction) => {
    setRefundFor(p);
    setStage('edit');
    setAmount(String(p.refundable ?? ''));
    setReason('');
    setRefundErr(undefined);
    key.current = idempotencyKey(); // one key per refund dialog: a retried confirm cannot refund twice
  };
  const submitRefund = async () => {
    if (!refundFor) return;
    setBusy(true);
    setRefundErr(undefined);
    try {
      const r = await api<{ state: string; amount: number; paymentState: string }>(`/api/control/payments/${refundFor.id}/refund`, {
        method: 'POST',
        body: { amount: amt, reason: reason.trim(), idempotencyKey: key.current },
      });
      setDone(`Refund of ${formatPhp(Number(r.amount))} ${r.state === 'succeeded' ? 'recorded (DEMO, no money moved)' : 'queued with the payment provider'}.`);
      setRefundFor(undefined);
      q.reload();
      if (CONTROL_API_ON_WORKER) recon.reload();
    } catch (e) {
      setRefundErr((e as Error).message);
      setStage('edit');
    } finally {
      setBusy(false);
    }
  };

  const submitRetry = async () => {
    if (!retryFor || !reasonOk || (!retryFor.gatewayFailed && !checked)) return;
    setBusy(true);
    setRefundErr(undefined);
    try {
      await api(`/api/control/refunds/${retryFor.id}/retry`, { method: 'POST', body: { reason: reason.trim(), checked } });
      setDone(`Refund of ${formatPhp(retryFor.amount)} queued again.`);
      setRetryFor(undefined);
      q.reload();
      recon.reload();
    } catch (e) {
      setRefundErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHead
        title="Payments & reconciliation"
        sub={CONTROL_API_ON_WORKER ? 'Holds, prepayments, captures, refunds and money checks.' : 'Holds, captures and releases. Real provider settlement appears once a provider is connected.'}
      />
      <LoadError dark what="payments" of={[q]} />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ['Captured', captured],
          ['Active holds', held],
          ['Awaiting payment', awaiting],
          ['Refunds in progress', refundsOpen],
        ].map(([label, v]) => (
          <div key={label as string} className="rounded-[14px] border border-ctl-line bg-ctl-panel px-4 py-3">
            <p className="text-[11px] font-semibold uppercase tracking-[1.2px] text-ctl-sub">{label}</p>
            <p className="num mt-1 text-[20px] font-bold text-white">{q.data ? formatPhp(v as number) : '—'}</p>
          </div>
        ))}
      </div>
      {rows.length > 0 && rows.every((p) => p.isDemo) && <Notice dark>All transactions shown are DEMO — no money moved.</Notice>}
      {done && (
        <Notice dark tone="success">
          {done}
        </Notice>
      )}

      {CONTROL_API_ON_WORKER && (
        <Panel title="Reconciliation" pad={false}>
          <ul className="divide-y divide-ctl-line">
            {(recon.data ?? []).map((r, i) => (
              <li key={`${r.kind}-${r.paymentId ?? r.sessionId ?? i}-${r.refundId ?? ''}`} className="flex flex-wrap items-start gap-3 px-4 py-3">
                <CtlBadge tone={RECON_RED.has(r.kind) ? 'red' : 'amber'}>{RECON_LABEL[r.kind] ?? r.kind}</CtlBadge>
                <p className="num min-w-0 flex-1 break-words text-[12px] text-ctl-sub">
                  {reconDetail(r)} {r.isDemo && <CtlBadge tone="amber">demo</CtlBadge>}
                </p>
                <span className="text-[11px] text-ctl-sub">{r.at ? timeAgo(r.at) : ''}</span>
              </li>
            ))}
            {recon.data && recon.data.length === 0 && <li className="p-4 text-[13px] text-ctl-sub">Nothing to reconcile.</li>}
            {recon.error && <li className="p-4 text-[13px] text-ctl-sub">Reconciliation unavailable: {recon.error.message}</li>}
          </ul>
        </Panel>
      )}

      <Panel pad={false}>
        <TableScroll label="Payments">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead>
              <tr className="border-b border-ctl-line">
                <th scope="col" className={th}>Created</th>
                <th scope="col" className={th}>Method</th>
                <th scope="col" className={th}>State</th>
                <th scope="col" className={cx(th, 'text-right')}>Hold</th>
                <th scope="col" className={cx(th, 'text-right')}>Captured</th>
                <th scope="col" className={th}>Refunds</th>
                <th scope="col" className={th}>Idempotency key</th>
                {CONTROL_API_ON_WORKER && <th scope="col" className={th}></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-ctl-line">
              {rows.map((p) => (
                <tr key={p.id}>
                  <td className={td}>{dateTime(p.createdAt)}</td>
                  <td className={td}>
                    {PROVIDER_LABEL[p.provider] ?? p.provider}
                    {p.gateway && <span className="text-ctl-sub"> · {p.gateway}</span>} {p.isDemo && <CtlBadge tone="amber">demo</CtlBadge>}
                  </td>
                  <td className={td}>
                    <CtlBadge tone={p.state === 'captured' ? 'green' : p.state === 'failed' ? 'red' : p.state === 'authorized' ? 'blue' : 'muted'}>{p.state}</CtlBadge>
                    {p.state === 'authorized' && p.settleRequestedAt && <span className="block text-[11px] text-ctl-sub">settling {formatPhp(p.settleAmount ?? 0)}</span>}
                    {p.reviewNote && <span className="block text-[11px] text-ax-deal">{p.reviewNote}</span>}
                  </td>
                  <td className={cx(td, 'num text-right')}>{formatPhp(p.holdAmount)}</td>
                  <td className={cx(td, 'num text-right')}>{p.capturedAmount !== undefined ? formatPhp(p.capturedAmount) : '—'}</td>
                  <td className={cx(td, 'text-[12px] text-ctl-sub')}>
                    {(p.refunds ?? []).length === 0
                      ? '—'
                      : (p.refunds ?? []).map((r) => (
                          <span key={r.id} className="block">
                            <span className="num">{formatPhp(r.amount)}</span> {r.kind === 'unused_prepayment' ? 'unused prepayment' : 'refund'} · {r.state}
                            {r.state === 'processing' && r.claimExpiresAt && ` · customer must claim by ${dateTime(r.claimExpiresAt)}`}
                            {r.state === 'failed' && CONTROL_API_ON_WORKER && (
                              <button
                                type="button"
                                className="ml-2 min-h-[24px] font-semibold text-ax-green underline"
                                onClick={() => {
                                  setRetryFor(r);
                                  setReason('');
                                  setChecked(false);
                                  setRefundErr(undefined);
                                }}
                              >
                                Send again
                              </button>
                            )}
                          </span>
                        ))}
                  </td>
                  <td className={cx(td, 'num truncate text-[11px] text-ctl-sub')}>{p.idempotencyKey}</td>
                  {CONTROL_API_ON_WORKER && (
                    <td className={cx(td, 'text-right')}>{(p.refundable ?? 0) > 0 && <CtlButton onClick={() => openRefund(p)}>Refund</CtlButton>}</td>
                  )}
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className={cx(td, 'text-ctl-sub')}>
                    {q.data ? 'No transactions yet.' : q.error ? 'Not loaded.' : 'Loading…'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TableScroll>
      </Panel>

      <ConfirmDialog
        open={!!retryFor}
        dark
        busy={busy}
        title="Send refund again"
        confirmLabel="Send again"
        onCancel={() => setRetryFor(undefined)}
        onConfirm={submitRetry}
        body={
          retryFor && (
            <div className="flex flex-col gap-3 text-[13px]">
              <p className="text-ctl-sub">
                <span className="num text-white">{formatPhp(retryFor.amount)}</span> failed: {retryFor.error ?? 'no reason given'}.
              </p>
              {!retryFor.gatewayFailed && (
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="mt-0.5 h-5 w-5" />
                  <span>I checked in the payment provider&apos;s dashboard that this refund was not paid.</span>
                </label>
              )}
              <label className="flex flex-col gap-1">
                <span className="text-ctl-sub">Reason (shown in the audit log)</span>
                <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} className="rounded-[10px] border border-ctl-line bg-ctl-bg px-3 py-2 text-white" aria-invalid={!reasonOk} />
              </label>
              {refundErr && <p className="text-ax-deal">{refundErr}</p>}
            </div>
          )
        }
      />
      <ConfirmDialog
        open={!!refundFor && stage === 'edit'}
        dark
        title="Refund payment"
        confirmLabel="Review refund"
        onCancel={() => setRefundFor(undefined)}
        onConfirm={() => amountOk && reasonOk && setStage('confirm')}
        body={
          refundFor && (
            <div className="flex flex-col gap-3 text-[13px]">
              <p className="text-ctl-sub">
                Captured <span className="num text-white">{formatPhp(refundFor.capturedAmount ?? 0)}</span>; refundable now{' '}
                <span className="num text-white">{formatPhp(refundFor.refundable ?? 0)}</span>.
                {refundFor.isDemo ? ' DEMO payment: the refund is recorded at once and no money moves.' : ' The refund is sent to the payment provider by the payment job.'}
              </p>
              <label className="flex flex-col gap-1">
                <span className="text-ctl-sub">Amount (PHP)</span>
                <input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="num rounded-[10px] border border-ctl-line bg-ctl-bg px-3 py-2 text-white"
                  aria-invalid={!amountOk}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-ctl-sub">Reason (shown in the audit log)</span>
                <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} className="rounded-[10px] border border-ctl-line bg-ctl-bg px-3 py-2 text-white" aria-invalid={!reasonOk} />
              </label>
              {!amountOk && amount !== '' && <p className="text-ax-deal">Enter an amount between ₱0.01 and {formatPhp(refundFor.refundable ?? 0)}.</p>}
              {refundErr && <p className="text-ax-deal">{refundErr}</p>}
            </div>
          )
        }
      />
      <ConfirmDialog
        open={!!refundFor && stage === 'confirm'}
        dark
        danger
        busy={busy}
        title={`Refund ${formatPhp(amt)}?`}
        confirmLabel={`Refund ${formatPhp(amt)}`}
        onCancel={() => setStage('edit')}
        onConfirm={submitRefund}
        body={
          refundFor && (
            <p className="text-[13px] text-ctl-sub">
              {PROVIDER_LABEL[refundFor.provider] ?? refundFor.provider} payment {refundFor.id.slice(0, 8)} · reason “{reason.trim()}”. Refunds cannot be undone.
            </p>
          )
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------- Audit
export function Audit() {
  const q = useApi<AuditLog[]>('/api/control/audit');
  return (
    <div className="flex flex-col gap-5">
      <PageHead title="Audit log" sub="Every privileged action, with actor and role" action={<CtlButton onClick={q.reload}>Refresh</CtlButton>} />
      <LoadError dark what="the audit log" of={[q]} />
      <Panel pad={false}>
        <TableScroll label="Audit log">
          <table className="w-full min-w-[720px] text-[13px]">
            <thead>
              <tr className="border-b border-ctl-line">
                <th scope="col" className={th}>Time</th>
                <th scope="col" className={th}>Actor</th>
                <th scope="col" className={th}>Action</th>
                <th scope="col" className={th}>Target</th>
                <th scope="col" className={th}>Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ctl-line">
              {(q.data ?? []).map((a) => (
                <tr key={a.id}>
                  <td className={cx(td, 'whitespace-nowrap')}>{dateTime(a.at)}</td>
                  <td className={td}>
                    <span className="num text-[12px]">{a.actorId}</span> <CtlBadge>{a.actorRole}</CtlBadge>
                  </td>
                  <td className={cx(td, 'num text-ax-green')}>{a.action}</td>
                  <td className={cx(td, 'num text-[12px]')}>{a.target}</td>
                  <td className={cx(td, 'max-w-[280px] truncate text-ctl-sub')}>{a.detail ?? ''}</td>
                </tr>
              ))}
              {!q.data?.length && (
                <tr>
                  <td colSpan={5} className={cx(td, 'text-ctl-sub')}>
                    {q.data ? 'No audited actions yet.' : q.error ? 'Not loaded.' : 'Loading…'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </TableScroll>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- Access
const PERMS: { p: Permission; label: string }[] = [
  { p: 'stations:browse', label: 'Browse stations' },
  { p: 'sessions:start', label: 'Start charging' },
  { p: 'network:manage_own_stations', label: 'Manage own stations' },
  { p: 'control:view', label: 'View CSMS' },
  { p: 'control:remote_commands', label: 'Remote start/stop, get config' },
  { p: 'control:reset', label: 'Reset / unlock' },
  { p: 'control:configure', label: 'Change configuration' },
  { p: 'admin:approve_stations', label: 'Approve & commission' },
  { p: 'admin:audit', label: 'Audit & payments' },
  { p: 'admin:super', label: 'Super admin' },
];

/** Admin hold on a reported card (cf_admin_id_tag_block, 0014). The Worker backend only. */
function CardBlock() {
  const [tag, setTag] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const ready = /^[A-Za-z0-9:.\s-]{4,40}$/.test(tag.trim()) && reason.trim().length >= 3;
  const send = async (blocked: boolean) => {
    setBusy(true);
    setMsg(undefined);
    try {
      const r = await api<{ cardEnding: string; status: string; adminBlocked: boolean }>('/api/control/id-tags/block', { method: 'POST', body: { tag: tag.trim(), blocked, reason: reason.trim() } });
      setMsg({
        ok: true,
        text: r.adminBlocked
          ? `Card ending ${r.cardEnding} is blocked. Chargers now refuse it; the driver cannot turn it back on.`
          : `Hold lifted on card ending ${r.cardEnding}. It stays ${r.status} until the driver turns it on in Account.`,
      });
      setTag('');
      setReason('');
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const field = 'rounded-[10px] border border-ctl-line bg-ctl-bg px-3 py-2 text-white';
  return (
    <Panel>
      <h2 className="text-[14px] font-semibold text-white">Charging cards</h2>
      <p className="mt-1 text-[12px] text-ctl-sub">Block a card reported lost or misused. Recorded in the audit log with the last four characters only.</p>
      <div className="mt-3 flex flex-wrap items-end gap-3 text-[12px]">
        <label className="flex flex-col gap-1">
          <span className="text-ctl-sub">Card number</span>
          <input value={tag} maxLength={40} autoComplete="off" onChange={(e) => setTag(e.target.value)} className={cx(field, 'num w-44')} />
        </label>
        <label className="flex min-w-[220px] flex-1 flex-col gap-1">
          <span className="text-ctl-sub">Reason (audit log)</span>
          <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} className={field} />
        </label>
        <CtlButton tone="danger" disabled={!ready || busy} onClick={() => send(true)}>
          Block card
        </CtlButton>
        <CtlButton disabled={!ready || busy} onClick={() => send(false)}>
          Lift block
        </CtlButton>
      </div>
      {msg && <p className={cx('mt-2 text-[12px]', msg.ok ? 'text-ax-green' : 'text-ax-deal')}>{msg.text}</p>}
    </Panel>
  );
}

/** Notification delivery health (0023): counts and recent failures, no message content. */
function NotificationHealth() {
  const q = useApi<{ counts: Record<string, number>; oldestQueuedAt: string | null; recentFailures: { id: string; event: string; attempts: number; error: string | null; emailDomain: string; createdAt: string }[] }>('/api/control/notifications');
  const c = q.data?.counts ?? {};
  return (
    <Panel>
      <h2 className="text-[14px] font-semibold text-white">Notification delivery</h2>
      {q.error && <p className="mt-2 text-[12px] text-ax-deal">{q.error.message}</p>}
      {q.data && (
        <>
          <p className="mt-1 text-[12px] text-ctl-sub">
            Sent {c.sent ?? 0} · queued {(c.queued ?? 0) + (c.sending ?? 0)} · failed {c.failed ?? 0} · email off {c.skipped ?? 0}
            {q.data.oldestQueuedAt && ` · oldest waiting since ${dateTime(q.data.oldestQueuedAt)}`}
          </p>
          {q.data.recentFailures.length > 0 && (
            <ul className="mt-2 divide-y divide-ctl-line text-[12px]">
              {q.data.recentFailures.map((f) => (
                <li key={f.id} className="py-1.5 text-ctl-sub">
                  <span className="font-semibold text-white">{f.event}</span> · {f.attempts} attempt{f.attempts === 1 ? '' : 's'} · @{f.emailDomain} · {f.error ?? 'no error recorded'} · {dateTime(f.createdAt)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}

interface Person { id: string; email: string; name: string | null; role: Role; you: boolean; confirmed: boolean }
const GIVEN: Role[] = ['driver', 'operator', 'admin', 'super_admin'];
const ROLE_MEANS: Partial<Record<Role, string>> = {
  driver: 'Can charge. No access to Control.',
  operator: 'Can see Control, stop or start a waiting charge, and take chargers out of service.',
  admin: 'Can also approve owners and stations, refund, and change charger settings.',
  super_admin: 'Can do everything, and can give or take any role.',
};

/** Give and take staff roles (0034). Super administrators only; the database checks every rule again. */
function People() {
  const [text, setText] = useState('');
  const [find, setFind] = useState('');
  const q = useApi<Person[]>(`/api/control/users?q=${encodeURIComponent(find)}`, [find]);
  const [edit, setEdit] = useState<{ p: Person; role: Role; reason: string }>();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>();
  const [err, setErr] = useState<string>();
  const field = 'min-h-[40px] rounded-[10px] border border-ctl-line bg-ctl-bg px-3 py-2 text-white';
  const save = async () => {
    if (!edit) return;
    setBusy(true);
    setErr(undefined);
    try {
      await api(`/api/control/users/${edit.p.id}/role`, { method: 'POST', body: { role: edit.role, reason: edit.reason.trim() } });
      setMsg(`${edit.p.email} is now ${ROLE_LABEL[edit.role]}. They must sign out and in again to see it.`);
      setEdit(undefined);
      q.reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Panel title="People and roles">
      <form className="flex flex-wrap items-end gap-3 text-[12px]" onSubmit={(e) => { e.preventDefault(); setMsg(undefined); setFind(text.trim()); }}>
        <label className="flex min-w-[200px] flex-1 flex-col gap-1">
          <span className="text-ctl-sub">Name or email (3 letters or more)</span>
          <input value={text} maxLength={100} autoComplete="off" onChange={(e) => setText(e.target.value)} className={field} />
        </label>
        <CtlButton type="submit" disabled={text.trim().length > 0 && text.trim().length < 3}>{text.trim() ? 'Find' : 'Show staff'}</CtlButton>
      </form>
      {msg && <p role="status" className="mt-3 text-[12px] text-ax-green">{msg}</p>}
      <LoadError dark what="people" of={[q]} className="mt-3" />
      <ul className="mt-3 divide-y divide-ctl-line text-[13px]">
        {(q.data ?? []).map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-3 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="break-words font-semibold text-white">{p.email}</p>
              <p className="text-[12px] text-ctl-sub">{[p.name, !p.confirmed && 'email not confirmed'].filter(Boolean).join(' · ') || 'No name'}</p>
            </div>
            <CtlBadge tone={p.role === 'super_admin' ? 'amber' : p.role === 'admin' ? 'blue' : p.role === 'operator' ? 'green' : 'muted'}>{ROLE_LABEL[p.role]}</CtlBadge>
            {p.you ? <span className="text-[12px] text-ctl-sub">You</span> : p.role === 'owner' ? <span className="text-[12px] text-ctl-sub">See Approvals</span> : (
              <CtlButton aria-label={`Change role: ${p.email}`} onClick={() => { setErr(undefined); setEdit({ p, role: p.role, reason: '' }); }}>Change role</CtlButton>
            )}
          </li>
        ))}
        {q.data?.length === 0 && <li className="py-2 text-[12px] text-ctl-sub">Nobody found.</li>}
      </ul>
      <Sheet dark open={!!edit} onClose={() => setEdit(undefined)} title="Change role">
        {edit && (
          <div className="flex flex-col gap-4 text-[13px]">
            <p className="break-words text-ctl-sub">{edit.p.email}</p>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-ctl-sub">New role</legend>
              {GIVEN.map((r) => (
                <label key={r} className={cx('flex min-h-[44px] cursor-pointer items-start gap-3 rounded-[10px] border px-3 py-2.5', edit.role === r ? 'border-ax-green' : 'border-ctl-line')}>
                  <input type="radio" name="role" checked={edit.role === r} onChange={() => setEdit({ ...edit, role: r })} className="mt-0.5 h-4 w-4 accent-ax-green" />
                  <span><span className="font-semibold text-white">{ROLE_LABEL[r]}</span><span className="block text-[12px] text-ctl-sub">{ROLE_MEANS[r]}</span></span>
                </label>
              ))}
            </fieldset>
            <label className="flex flex-col gap-1">
              <span className="text-ctl-sub">Reason (audit log)</span>
              <input value={edit.reason} maxLength={200} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} className={field} />
            </label>
            {err && <p role="alert" className="text-ax-deal">{err}</p>}
            <CtlButton tone="primary" className="h-11" disabled={busy || edit.role === edit.p.role || edit.reason.trim().length < 3} onClick={save}>
              Make {ROLE_LABEL[edit.role]}
            </CtlButton>
          </div>
        )}
      </Sheet>
    </Panel>
  );
}

const BLOCKER_LABEL: Record<string, string> = { active_session: 'active charging session', active_reservation: 'open reservation', owns_stations: 'still owns stations (suspend or transfer them first)', owner_balance: 'owner balance is not zero', open_payout: 'open owner payout' };

/** Account deletion requests (0018): admin completes; personal data removed, financial records kept. */
function AccountDeletions() {
  const q = useApi<{ id: string; email: string; name: string | null; requestedAt: string; reason: string | null; blockers: string[] }[]>('/api/control/account-deletions');
  const [confirm, setConfirm] = useState<{ id: string; email: string }>();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string }>();
  const complete = async () => {
    if (!confirm) return;
    setBusy(true);
    setMsg(undefined);
    try {
      await api(`/api/control/account-deletions/${confirm.id}/complete`, { method: 'POST' });
      setMsg({ ok: true, text: `Account ${confirm.email} deleted. Sessions and payments are kept without the name.` });
      q.reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  };
  return (
    <Panel>
      <h2 className="text-[14px] font-semibold text-white">Account deletion requests</h2>
      <p className="mt-1 text-[12px] text-ctl-sub">Completing removes name, email, vehicles, cards and notifications and blocks sign-in. Charging and payment records are kept for accounting.</p>
      {q.error && <p className="mt-2 text-[12px] text-ax-deal">{q.error.message}</p>}
      {q.data && q.data.length === 0 && <p className="mt-2 text-[12px] text-ctl-sub">No open requests.</p>}
      {q.data && q.data.length > 0 && (
        <ul className="mt-3 divide-y divide-ctl-line text-[12px]">
          {q.data.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-white">{d.email}{d.name ? ` · ${d.name}` : ''}</p>
                <p className="text-ctl-sub">Requested {dateTime(d.requestedAt)}{d.reason ? ` · “${d.reason}”` : ''}</p>
                {d.blockers.length > 0 && <p className="text-ax-deal">Cannot delete yet: {d.blockers.map((b) => BLOCKER_LABEL[b] ?? b).join(', ')}</p>}
              </div>
              <CtlButton tone="danger" disabled={d.blockers.length > 0 || busy} onClick={() => setConfirm({ id: d.id, email: d.email })}>
                Delete account
              </CtlButton>
            </li>
          ))}
        </ul>
      )}
      {msg && <p className={cx('mt-2 text-[12px]', msg.ok ? 'text-ax-green' : 'text-ax-deal')}>{msg.text}</p>}
      <ConfirmDialog dark danger open={!!confirm} busy={busy} title="Delete this account?" confirmLabel="Delete account"
        body={`${confirm?.email ?? ''}: personal data is removed and cannot be restored.`} onConfirm={complete} onCancel={() => setConfirm(undefined)} />
    </Panel>
  );
}

/** Create and switch off vouchers (cf_admin_voucher_*, 0016). The Worker backend only; the database validates everything. */
function Vouchers() {
  const q = useApi<{ id: string; code: string; kind: 'fixed' | 'percent'; amount: number; capPhp?: number; expiresAt: string; maxRedemptions?: number; active: boolean; redeemed: number }[]>('/api/control/vouchers');
  const [f, setF] = useState({ code: '', kind: 'fixed' as 'fixed' | 'percent', amount: '', cap: '', days: '30', max: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const field = 'rounded-[10px] border border-ctl-line bg-ctl-bg px-3 py-2 text-white';
  const create = async () => {
    setBusy(true);
    setErr(undefined);
    try {
      await api('/api/control/vouchers', {
        method: 'POST',
        body: {
          code: f.code, kind: f.kind, amount: Number(f.amount), expiresAt: new Date(Date.now() + Number(f.days) * 86_400_000).toISOString(),
          ...(f.kind === 'percent' ? { capPhp: Number(f.cap) } : {}), ...(f.max ? { maxRedemptions: Number(f.max) } : {}),
        },
      });
      setF({ ...f, code: '', amount: '', cap: '', max: '' });
      q.reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const off = async (code: string) => {
    await api('/api/control/vouchers/off', { method: 'POST', body: { code } }).catch((e) => setErr((e as Error).message));
    q.reload();
  };
  const ok = /^[A-Za-z0-9]{4,20}$/.test(f.code) && Number(f.amount) > 0 && Number(f.days) >= 1 && (f.kind === 'fixed' || Number(f.cap) > 0);
  return (
    <Panel>
      <h2 className="text-[14px] font-semibold text-white">Vouchers</h2>
      <p className="mt-1 text-[12px] text-ctl-sub">A voucher lowers the energy cost at the end of a session; one use per driver. Fixed up to ₱500; percent needs a cap.</p>
      <div className="mt-3 flex flex-wrap items-end gap-3 text-[12px]">
        <label className="flex flex-col gap-1"><span className="text-ctl-sub">Code</span><input value={f.code} maxLength={20} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} className={cx(field, 'num w-36')} /></label>
        <label className="flex flex-col gap-1"><span className="text-ctl-sub">Kind</span>
          <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as 'fixed' | 'percent' })} className={field}><option value="fixed">Fixed ₱</option><option value="percent">Percent %</option></select></label>
        <label className="flex flex-col gap-1"><span className="text-ctl-sub">{f.kind === 'fixed' ? 'Amount ₱' : 'Percent'}</span><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} className={cx(field, 'num w-20')} /></label>
        {f.kind === 'percent' && <label className="flex flex-col gap-1"><span className="text-ctl-sub">Cap ₱</span><input inputMode="decimal" value={f.cap} onChange={(e) => setF({ ...f, cap: e.target.value })} className={cx(field, 'num w-20')} /></label>}
        <label className="flex flex-col gap-1"><span className="text-ctl-sub">Valid days</span><input inputMode="numeric" value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })} className={cx(field, 'num w-20')} /></label>
        <label className="flex flex-col gap-1"><span className="text-ctl-sub">Max uses</span><input inputMode="numeric" value={f.max} placeholder="any" onChange={(e) => setF({ ...f, max: e.target.value })} className={cx(field, 'num w-20')} /></label>
        <CtlButton tone="primary" disabled={!ok || busy} onClick={create}>Create voucher</CtlButton>
      </div>
      {err && <p className="mt-2 text-[12px] text-ax-deal">{err}</p>}
      <LoadError dark what="vouchers" of={[q]} className="mt-3" />
      <ul className="mt-3 divide-y divide-ctl-line text-[12px]">
        {(q.data ?? []).map((v) => (
          <li key={v.id} className="flex flex-wrap items-center gap-3 py-2">
            <span className="num font-semibold text-white">{v.code}</span>
            <span className="text-ctl-sub">{v.kind === 'fixed' ? `₱${v.amount} off` : `${v.amount}% off, max ₱${v.capPhp}`} · until {dateTime(v.expiresAt)} · used {v.redeemed}{v.maxRedemptions ? `/${v.maxRedemptions}` : ''}</span>
            <span className="flex-1" />
            {v.active ? <CtlButton onClick={() => off(v.code)}>Switch off</CtlButton> : <CtlBadge tone="muted">off</CtlBadge>}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function Access() {
  const { mode, user } = useAuth();
  return (
    <div className="flex flex-col gap-5">
      <PageHead title="Access control" sub="Role permissions enforced by the OCPP service and Supabase row-level security" />
      <Panel pad={false}>
        <TableScroll label="Permissions by role">
          <table className="w-full min-w-[760px] text-[12px]">
            <thead>
              <tr className="border-b border-ctl-line">
                <th scope="col" className={th}>Permission</th>
                {ALL_ROLES.map((r) => (
                  <th key={r} scope="col" className={cx(th, 'text-center')}>
                    {ROLE_LABEL[r]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-ctl-line">
              {PERMS.map(({ p, label }) => (
                <tr key={p}>
                  <td className={td}>
                    <span className="text-white">{label}</span> <span className="num text-[10px] text-ctl-sub">{p}</span>
                  </td>
                  {ALL_ROLES.map((r) => (
                    <td key={r} className={cx(td, 'text-center')}>
                      {can(r, p) ? <Check className="mx-auto h-4 w-4 text-ax-green" aria-label="allowed" /> : <span className="text-ctl-line" aria-label="denied">—</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </Panel>
      {CONTROL_API_ON_WORKER && can(user?.role, 'admin:super') && <People />}
      {CONTROL_API_ON_WORKER && can(user?.role, 'admin:approve_stations') && <CardBlock />}
      {CONTROL_API_ON_WORKER && can(user?.role, 'admin:approve_stations') && <Vouchers />}
      {CONTROL_API_ON_WORKER && can(user?.role, 'admin:approve_stations') && <AccountDeletions />}
      {CONTROL_API_ON_WORKER && can(user?.role, 'control:view') && <NotificationHealth />}
      <Notice dark title="Assigning roles">
        {mode === 'demo'
          ? 'Demo mode: switch roles from Account → Demo mode in AChargeX Go.'
          : 'Roles live in auth.users.app_metadata.role and the profiles table. Only a super administrator can change them, here under People and roles. Every change is written to the audit log with its reason.'}
      </Notice>
    </div>
  );
}
