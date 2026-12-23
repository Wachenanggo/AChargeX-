import { ExternalLink } from 'lucide-react';
import type { RefundClaim } from '@achargex/shared';
import { DemoBadge, LoadError } from '../ui';
import { useApi } from '../lib/hooks';
import { useRefreshOn } from '../lib/live';
import { CHARGING_API_URL } from '../lib/config';
import { dateTime, formatPhp } from '../lib/format';

/** Refunds that wait for the customer to say where the money goes. Renders nothing when there are none. */
export function RefundClaims({ sessionId }: { sessionId?: string }) {
  const q = useApi<RefundClaim[]>(CHARGING_API_URL ? '/api/refund-claims' : null);
  useRefreshOn(['payment_transactions'], q.reload);
  const list = (q.data ?? []).filter((c) => !sessionId || c.sessionId === sessionId);
  if (!list.length) return <LoadError what="refunds you may need to claim" of={[q]} className="mt-5 print:hidden" />;
  return (
    <section aria-label="Refunds to claim" className="mt-5 flex flex-col gap-3 print:hidden">
      {list.map((c) => (
        <div key={c.refundId} className="rounded-[18px] border border-ax-border bg-ax-mint p-4">
          <p className="flex items-center gap-2 text-[15px] font-bold">
            Claim your <span className="num">{formatPhp(c.amount)}</span> refund {c.isDemo && <DemoBadge />}
          </p>
          <p className="mt-1 text-[13px] text-ax-muted">
            Choose where to receive it before {dateTime(c.expiresAt)}. The payment provider&apos;s page opens. AChargeX never asks for your PIN or OTP.
          </p>
          <a
            href={c.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-3 inline-flex h-12 w-full items-center justify-center gap-2 rounded-full bg-ax-navy px-5 text-[15px] font-bold text-white"
          >
            Claim refund <ExternalLink className="h-4 w-4" aria-hidden />
          </a>
        </div>
      ))}
    </section>
  );
}
