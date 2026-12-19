/** Receipt figures and the downloadable text receipt. Every value comes from the server's session and payment. */
import type { ChargingSession, Connector, PaymentRefund, PaymentTransaction } from '@achargex/shared';
import { duration, formatPhp, kwh } from '../lib/format';

export interface ReceiptData {
  session: ChargingSession;
  payment?: PaymentTransaction;
  station?: { id: string; name: string; address: string; city: string };
  connector?: Connector;
}

export function receiptFigures(d: ReceiptData) {
  const s = d.session;
  const ms = s.startedAt && s.stoppedAt ? new Date(s.stoppedAt).getTime() - new Date(s.startedAt).getTime() : 0;
  // Gateway payments are captured by a background job after the session ends ('authorized' until then).
  const settling = Boolean(d.payment?.gateway && d.payment.state === 'authorized');
  const charged = d.payment?.capturedAmount ?? (settling ? (d.payment?.settleAmount ?? s.costPhp - (s.discountPhp ?? 0)) : s.costPhp - (s.discountPhp ?? 0));
  const released = d.payment ? Math.max(0, d.payment.holdAmount - charged) : 0;
  const isDemo = Boolean(s.isSimulated || s.isDemoPayment || d.payment?.isDemo);
  const stopReason = s.stopReason === 'LimitReached' ? 'Limit reached' : s.stopReason === 'Remote' ? 'Stopped in app' : (s.stopReason ?? '—');
  const refunds: PaymentRefund[] = d.payment?.refunds ?? [];
  // Prepaid (no-hold) methods return the unused part as a refund instead of releasing a hold.
  const prepaid = refunds.some((r) => r.kind === 'unused_prepayment');
  const refunded = refunds.filter((r) => r.kind === 'refund' && r.state === 'succeeded').reduce((a, r) => a + r.amount, 0);
  return { ms, charged, released, isDemo, stopReason, settling, prepaid, refunds, refunded };
}

export function refundLine(r: PaymentRefund): string {
  const state = r.state === 'succeeded' ? 'refunded' : r.state === 'failed' ? 'failed, support will contact you' : 'in progress';
  return `${r.kind === 'unused_prepayment' ? 'Unused prepayment' : 'Refund'} ${formatPhp(r.amount)} · ${state}`;
}

export function paymentName(p?: PaymentTransaction): string {
  if (!p) return '—';
  const names: Record<string, string> = { demo: 'Demo wallet', gcash: 'GCash', maya: 'Maya', card: 'Card', qrph: 'QR Ph' };
  return `${names[p.provider] ?? p.provider}${p.gateway && p.isDemo ? ' (sandbox)' : ''}`;
}

/** What happened to the money of a session that never charged. */
export function paymentOutcome(p: PaymentTransaction): string {
  const amt = formatPhp(p.holdAmount);
  const refund = p.refunds?.find((r) => r.kind === 'unused_prepayment');
  if (refund) return `${refundLine(refund)}.`;
  if (p.state === 'pending') return `Payment of ${amt} was not completed. You were not charged.`;
  if (p.state === 'failed') return 'Payment did not go through. You were not charged.';
  if (p.state === 'authorized' && p.gateway) return `Payment of ${amt} received; it is being returned in full.`;
  if (p.state === 'voided') return `Hold of ${amt} released. You were not charged.`;
  return `Payment status: ${p.state}.`;
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** Plain-text receipt (UTF-8). Demo receipts say so on the first line. */
export function receiptText(d: ReceiptData): string {
  const s = d.session;
  const f = receiptFigures(d);
  const rows: [string, string][] = [
    ['Total charged', formatPhp(f.charged)],
    ['Energy', `${kwh(s.energyWh)} kWh`],
    ...(s.discountPhp ? ([['Voucher', `−${formatPhp(s.discountPhp)}`]] as [string, string][]) : []),
    ['Duration', duration(f.ms)],
    ['Rate', `${formatPhp(s.pricePerKwh)} per kWh`],
    ['Station', [d.station?.name, d.station?.city].filter(Boolean).join(', ') || '—'],
    ['Connector', d.connector?.label ?? '—'],
    ['Started', when(s.startedAt)],
    ['Ended', when(s.stoppedAt)],
    ['Stop reason', f.stopReason],
    ['Meter', s.meterStartWh !== undefined && s.meterStopWh !== undefined ? `${s.meterStartWh} → ${s.meterStopWh} Wh` : 'Not reported'],
    [f.prepaid ? 'Prepaid' : 'Hold', d.payment ? formatPhp(d.payment.holdAmount) : '—'],
    [f.prepaid ? 'Unused' : 'Released', f.settling ? `${formatPhp(f.released)} (settling with the payment provider)` : formatPhp(f.released)],
    ...f.refunds.map((r): [string, string] => ['Refund', refundLine(r)]),
    ...(f.refunded > 0 ? [['Refunded total', formatPhp(f.refunded)] as [string, string]] : []),
    ['Payment', d.payment ? `${paymentName(d.payment)} · ${d.payment.state}` : '—'],
    ['Reference', s.id],
  ];
  const width = Math.max(...rows.map(([k]) => k.length));
  return [
    ...(f.isDemo ? ['DEMO RECEIPT · NO REAL PAYMENT WAS MADE', ''] : []),
    'AChargeX charging receipt',
    '',
    ...rows.map(([k, v]) => `${k.padEnd(width)}  ${v}`),
    '',
    'Times are Philippine time (Asia/Manila).',
    '',
  ].join('\n');
}

export function receiptFileName(d: ReceiptData): string {
  const day = (d.session.stoppedAt ?? d.session.createdAt).slice(0, 10);
  return `achargex-receipt-${day}-${d.session.id.slice(0, 8)}${receiptFigures(d).isDemo ? '-DEMO' : ''}.txt`;
}
