import type { OwnerEarnings, OwnerLedgerKind } from '@achargex/shared';
import { Card, DemoBadge, EmptyState, Notice, SectionTitle, Skeleton } from '../../ui';
import { EmptyArt } from '../../assets/illustrations';
import { useApi } from '../../lib/hooks';
import { cx, dateTime, formatPhp } from '../../lib/format';

const KIND: Record<OwnerLedgerKind, string> = {
  charging: 'Charging sale',
  reservation: 'Reservation fee',
  voucher: 'Voucher discount, paid by AChargeX',
  commission: 'AChargeX commission',
  gateway_fee: 'Payment provider fee',
  refund: 'Refund to customer',
  commission_reversal: 'Commission returned',
  payout: 'Payout',
  payout_reversal: 'Payout cancelled or returned',
  adjustment: 'Adjustment by AChargeX',
};
const PAYOUT = { draft: 'Being prepared', approved: 'Approved', paid: 'Paid', cancelled: 'Cancelled', returned: 'Returned by the bank' } as const;
const signed = (n: number) => (n < 0 ? `−${formatPhp(-n)}` : formatPhp(n));

/** Owner's own ledger: every figure comes from the server; nothing is estimated here. */
export default function Earnings() {
  const q = useApi<OwnerEarnings>('/api/owner/earnings');
  const d = q.data;
  return (
    <div>
      <h1 className="text-[26px] font-extrabold tracking-[-0.6px]">Earnings</h1>
      <p className="mt-1 text-[14px] text-ax-muted">What AChargeX owes you, after commission, fees and refunds.</p>
      {q.error && <Notice tone="warn" className="mt-4">Earnings are unavailable: {q.error.message}</Notice>}
      {!d ? (
        !q.error && <Skeleton className="mt-5 h-40" />
      ) : (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3">
            {[
              { label: 'Ready for payout', value: d.available, sub: d.terms ? `Paid out from ${formatPhp(d.terms.minPayout)}` : 'Terms not set yet' },
              { label: 'On hold', value: d.pending, sub: d.terms ? `Released ${d.terms.holdDays} days after each sale` : '' },
            ].map((k) => (
              <Card key={k.label} className="p-4">
                <p className="eyebrow">{k.label}</p>
                <p className="num mt-1 text-[17px] font-bold min-[390px]:text-[22px]">{signed(k.value)}</p>
                <p className="text-[12px] text-ax-muted">{k.sub}</p>
              </Card>
            ))}
            {d.demoBalance !== 0 && (
              <Card className="p-4">
                <p className="eyebrow flex items-center gap-2">Test sales <DemoBadge /></p>
                <p className="num mt-1 text-[17px] font-bold min-[390px]:text-[22px]">{signed(d.demoBalance)}</p>
                <p className="text-[12px] text-ax-muted">No real money. Never paid out.</p>
              </Card>
            )}
          </div>
          {d.terms ? (
            <p className="mt-3 text-[13px] text-ax-muted">
              Commission {d.terms.commissionPercent}%. Payment provider fees are paid by {d.terms.feeBearer === 'owner' ? 'you' : 'AChargeX'}.
              {d.terms.account ? ` Payouts go to ${d.terms.account}.` : ' No payout account is on file yet.'}
            </p>
          ) : (
            <Notice tone="info" className="mt-4">AChargeX has not set your commission terms yet. Sales are listed here once they are agreed.</Notice>
          )}

          {d.payouts.length > 0 && (
            <>
              <SectionTitle className="mt-8">Payouts</SectionTitle>
              <Card className="mt-3 divide-y divide-ax-border">
                {d.payouts.map((p) => (
                  <div key={p.id} className="flex items-start justify-between gap-3 p-4 text-[14px]">
                    <span className="min-w-0">
                      <span className="block font-semibold">{PAYOUT[p.state]}</span>
                      <span className="block break-words text-[12px] text-ax-muted">
                        {dateTime(p.paidAt ?? p.createdAt)} · {p.account}
                        {p.reference && ` · ref ${p.reference}`}
                      </span>
                    </span>
                    <span className="num font-bold">{formatPhp(p.amount)}</span>
                  </div>
                ))}
              </Card>
            </>
          )}

          <SectionTitle className="mt-8">Activity</SectionTitle>
          {d.lines.length === 0 ? (
            <EmptyState art={<EmptyArt kind="payments" />} title="No earnings yet">Paid charging sessions at your stations will show here.</EmptyState>
          ) : (
            <Card className="mt-3 divide-y divide-ax-border">
              {d.lines.map((l) => (
                <div key={l.id} className="flex items-start justify-between gap-3 p-4 text-[14px]">
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2 font-semibold">{KIND[l.kind]} {l.isDemo && <DemoBadge />}</span>
                    <span className="block break-words text-[12px] text-ax-muted">
                      {dateTime(l.at)}
                      {l.station && ` · ${l.station}`}
                      {l.kind === 'adjustment' && l.note && ` · ${l.note}`}
                    </span>
                  </span>
                  <span className={cx('num shrink-0 font-bold', l.amount > 0 && 'text-ax-green-text')}>{signed(l.amount)}</span>
                </div>
              ))}
            </Card>
          )}
        </>
      )}
    </div>
  );
}
