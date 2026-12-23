import { useRef, useState, type ReactNode } from 'react';
import type { ControlSettlements, OwnerPayout } from '@achargex/shared';
import { useApi } from '../../lib/hooks';
import { api, idempotencyKey } from '../../lib/api';
import { ConfirmDialog, Notice, TableScroll } from '../../ui';
import { Panel, PageHead, CtlBadge, CtlButton, th, td } from '../ui';
import { cx, dateTime, formatPhp } from '../../lib/format';

type Owner = ControlSettlements['owners'][number];
type PayoutAction = 'approve' | 'paid' | 'cancel' | 'returned';
type Dialog = { kind: 'terms' | 'adjust'; owner: Owner } | { kind: 'payout'; payout: OwnerPayout; action: PayoutAction } | { kind: 'create' };

const TONE = { draft: 'amber', approved: 'blue', paid: 'green', cancelled: 'muted', returned: 'red' } as const;
const ACTION: Record<PayoutAction, { button: string; title: string; text?: string; body: string }> = {
  approve: { button: 'Approve', title: 'Approve payout?', body: 'Someone can then make the bank transfer.' },
  paid: { button: 'Record as paid', title: 'Record the bank transfer', text: 'Bank reference', body: 'AChargeX does not send money. Make the transfer in your bank first, then enter its reference.' },
  cancel: { button: 'Cancel payout', title: 'Cancel payout?', text: 'Reason', body: 'The amount goes back to the owner’s balance.' },
  returned: { button: 'Returned by bank', title: 'Record a returned transfer', text: 'Reason', body: 'Use this only after the money is back in the AChargeX account. The amount is owed to the owner again.' },
};
const NEXT: Record<OwnerPayout['state'], PayoutAction[]> = { draft: ['approve', 'cancel'], approved: ['paid', 'cancel'], paid: ['returned'], cancelled: [], returned: [] };
const signed = (n: number) => (n < 0 ? `−${formatPhp(-n)}` : formatPhp(n));
const input = 'rounded-[10px] border border-ctl-line bg-ctl-bg px-3 py-2 text-white';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-ctl-sub">{label}</span>
      {children}
    </label>
  );
}

export default function Settlements() {
  const q = useApi<ControlSettlements>('/api/control/settlements');
  const [dlg, setDlg] = useState<Dialog>();
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState<string>();
  const key = useRef('');
  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const open = (d: Dialog) => {
    setErr(undefined);
    setDone(undefined);
    key.current = idempotencyKey(); // one key per dialog: a retried confirm cannot adjust twice
    const t = d.kind === 'terms' ? d.owner.terms : null;
    // Commission has no suggested value: it must be agreed with the owner.
    setF({ commission: t ? String(t.commissionPercent) : '', bearer: t?.feeBearer ?? 'owner', hold: String(t?.holdDays ?? 7), min: String(t?.minPayout ?? 500), account: t?.account ?? '', amount: '', text: '' });
    setDlg(d);
  };
  const n = (k: string) => (f[k]?.trim() ? Number(f[k]) : NaN);

  const submit = async () => {
    if (!dlg || busy) return;
    setErr(undefined);
    setBusy(true);
    try {
      if (dlg.kind === 'terms') {
        if (![n('commission'), n('hold'), n('min')].every(Number.isFinite)) throw new Error('Enter the commission, hold days and minimum payout as numbers.');
        await api(`/api/control/owners/${dlg.owner.ownerId}/terms`, { method: 'POST', body: { commissionPercent: n('commission'), feeBearer: f.bearer, holdDays: n('hold'), minPayout: n('min'), account: f.account } });
        setDone(`Terms saved for ${dlg.owner.name}. They apply to new sales only.`);
      } else if (dlg.kind === 'adjust') {
        if (!Number.isFinite(n('amount'))) throw new Error('Enter an amount.');
        await api(`/api/control/owners/${dlg.owner.ownerId}/adjust`, { method: 'POST', body: { amount: n('amount'), reason: f.text, idempotencyKey: key.current } });
        setDone(`Adjustment recorded for ${dlg.owner.name}.`);
      } else if (dlg.kind === 'create') {
        const r = await api<{ created: number; totalPhp: number }>('/api/control/payouts', { method: 'POST', body: {} });
        setDone(r.created ? `${r.created} payout draft${r.created === 1 ? '' : 's'} made, ${formatPhp(r.totalPhp)} in total.` : 'No owner has enough money ready for a payout.');
      } else if (dlg.kind === 'payout') {
        await api(`/api/control/payouts/${dlg.payout.id}`, { method: 'POST', body: { action: dlg.action, text: f.text } });
        setDone(`Payout for ${dlg.payout.name ?? 'the owner'} updated.`);
      }
      setDlg(undefined);
      q.reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const d = q.data;
  const act = dlg?.kind === 'payout' ? ACTION[dlg.action] : undefined;
  const title = dlg?.kind === 'terms' ? `Terms for ${dlg.owner.name}` : dlg?.kind === 'adjust' ? `Adjust ${dlg.owner.name}` : dlg?.kind === 'create' ? 'Make payout drafts?' : (act?.title ?? '');
  const confirm = dlg?.kind === 'terms' ? 'Save terms' : dlg?.kind === 'adjust' ? 'Record adjustment' : dlg?.kind === 'create' ? 'Make drafts' : (act?.button ?? '');

  return (
    <div className="flex flex-col gap-5">
      <PageHead
        title="Owner settlements"
        sub="What AChargeX owes station owners. Bank transfers are made by hand and recorded here."
        action={d?.payoutsEnabled ? <CtlButton tone="primary" onClick={() => open({ kind: 'create' })}>Make payout drafts</CtlButton> : undefined}
      />
      {q.error && <Notice dark tone="warn">Settlements unavailable: {q.error.message}</Notice>}
      {d && !d.payoutsEnabled && <Notice dark>Payouts are switched off until collecting money for owners is legally approved. Balances are still recorded.</Notice>}
      {done && <Notice dark tone="success">{done}</Notice>}

      <Panel title="Owners" pad={false}>
        <TableScroll label="Owners">
          <table className="w-full min-w-[820px] text-[13px]">
            <thead>
              <tr className="border-b border-ctl-line">
                {['Owner', 'Terms', 'Available', 'On hold', 'Test sales', ''].map((h, i) => (
                  <th key={h || 'actions'} scope="col" className={cx(th, i >= 2 && 'text-right')}>{h || <span className="sr-only">Actions</span>}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-ctl-line">
              {(d?.owners ?? []).map((o) => (
                <tr key={o.ownerId}>
                  <td className={cx(td, 'font-semibold text-white')}>{o.name}</td>
                  <td className={td}>
                    {o.terms ? (
                      <>
                        <span className="num">{o.terms.commissionPercent}%</span> · fee paid by {o.terms.feeBearer === 'owner' ? 'owner' : 'AChargeX'} · {o.terms.holdDays} days
                        <span className="block text-[11px] text-ctl-sub">{o.terms.account ?? 'no payout account'}</span>
                      </>
                    ) : (
                      <CtlBadge tone={o.unposted > 0 ? 'red' : 'amber'}>{o.unposted > 0 ? `no terms · ${o.unposted} sales waiting` : 'no terms'}</CtlBadge>
                    )}
                  </td>
                  <td className={cx(td, 'num text-right', o.available < 0 && 'text-[#FF8F88]')}>{signed(o.available)}</td>
                  <td className={cx(td, 'num text-right')}>{signed(o.pending)}</td>
                  <td className={cx(td, 'num text-right')}>{o.demoBalance !== 0 ? <>{signed(o.demoBalance)} <CtlBadge tone="amber">demo</CtlBadge></> : '—'}</td>
                  <td className={cx(td, 'whitespace-nowrap text-right')}>
                    <span className="inline-flex gap-2">
                      <CtlButton aria-label={`Terms for ${o.name}`} onClick={() => open({ kind: 'terms', owner: o })}>Terms</CtlButton>
                      {o.terms && <CtlButton aria-label={`Adjust ${o.name}`} onClick={() => open({ kind: 'adjust', owner: o })}>Adjust</CtlButton>}
                    </span>
                  </td>
                </tr>
              ))}
              {d && d.owners.length === 0 && <tr><td colSpan={6} className={cx(td, 'text-ctl-sub')}>No station owners yet.</td></tr>}
            </tbody>
          </table>
        </TableScroll>
      </Panel>

      <Panel title="Payouts" pad={false}>
        <ul className="divide-y divide-ctl-line">
          {(d?.payouts ?? []).map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-[13px]">
              <CtlBadge tone={TONE[p.state]}>{p.state}</CtlBadge>
              <span className="num font-bold text-white">{formatPhp(p.amount)}</span>
              <span className="min-w-0 basis-full break-words text-ctl-sub md:flex-1 md:basis-0">
                {p.name ?? 'Deleted owner'} · {p.account} · {dateTime(p.paidAt ?? p.createdAt)}
                {p.reference && <span className="num"> · ref {p.reference}</span>}
                {p.note && ` · ${p.note}`}
                {p.state === 'draft' && p.mine && d?.secondApprover && ' · another administrator must approve'}
              </span>
              <span className="flex gap-2">
                {NEXT[p.state]
                  .filter((a) => !(a === 'approve' && ((p.mine && d?.secondApprover) || !d?.payoutsEnabled)) && !(a === 'paid' && !d?.payoutsEnabled))
                  .map((a) => (
                    <CtlButton key={a} tone={a === 'approve' || a === 'paid' ? 'primary' : 'default'} onClick={() => open({ kind: 'payout', payout: p, action: a })}>{ACTION[a].button}</CtlButton>
                  ))}
              </span>
            </li>
          ))}
          {d && d.payouts.length === 0 && <li className="p-4 text-[13px] text-ctl-sub">No payouts yet.</li>}
        </ul>
      </Panel>

      <ConfirmDialog
        open={!!dlg}
        dark
        busy={busy}
        title={title}
        confirmLabel={confirm}
        onCancel={() => setDlg(undefined)}
        onConfirm={submit}
        body={
          dlg && (
            <div className="flex flex-col gap-3 text-[13px]">
              {dlg.kind === 'create' && <p className="text-ctl-sub">One draft is made for each owner whose available balance has reached their minimum and who has a payout account. No money moves.</p>}
              {dlg.kind === 'terms' && (
                <>
                  <Field label="Commission (%)"><input inputMode="decimal" value={f.commission} onChange={set('commission')} className={cx(input, 'num')} /></Field>
                  <Field label="Payment provider fee is paid by">
                    <select value={f.bearer} onChange={set('bearer')} className={input}>
                      <option value="owner">Owner</option>
                      <option value="platform">AChargeX</option>
                    </select>
                  </Field>
                  <Field label="Hold each sale for (days)"><input inputMode="numeric" value={f.hold} onChange={set('hold')} className={cx(input, 'num')} /></Field>
                  <Field label="Minimum payout (PHP)"><input inputMode="decimal" value={f.min} onChange={set('min')} className={cx(input, 'num')} /></Field>
                  <Field label="Payout account label (last 4 digits only)"><input value={f.account} maxLength={60} placeholder="BPI 1234" onChange={set('account')} className={input} /></Field>
                  <p className="text-ctl-sub">New terms apply to new sales only.</p>
                </>
              )}
              {dlg.kind === 'adjust' && (
                <>
                  <Field label="Amount (PHP, minus to deduct)"><input inputMode="text" value={f.amount} onChange={set('amount')} className={cx(input, 'num')} /></Field>
                  <Field label="Reason (the owner sees this)"><input value={f.text} maxLength={200} onChange={set('text')} className={input} /></Field>
                </>
              )}
              {dlg.kind === 'payout' && act && (
                <>
                  <p className="text-ctl-sub"><span className="num text-white">{formatPhp(dlg.payout.amount)}</span> to {dlg.payout.name ?? 'the owner'} ({dlg.payout.account}). {act.body}</p>
                  {act.text && <Field label={act.text}><input value={f.text} maxLength={200} onChange={set('text')} className={input} /></Field>}
                </>
              )}
              {err && <p role="alert" className="text-ax-deal">{err}</p>}
            </div>
          )
        }
      />
    </div>
  );
}
