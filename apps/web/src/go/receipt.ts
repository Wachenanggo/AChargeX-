/** Receipt figures and the downloadable text receipt. Every value comes from the server's session and payment. */
import type { ChargingSession, Connector, PaymentTransaction } from '@achargex/shared';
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
  const charged = d.payment?.capturedAmount ?? s.costPhp;
  const released = d.payment ? Math.max(0, d.payment.holdAmount - charged) : 0;
  const isDemo = Boolean(s.isSimulated || s.isDemoPayment || d.payment?.isDemo);
  const stopReason = s.stopReason === 'LimitReached' ? 'Limit reached' : s.stopReason === 'Remote' ? 'Stopped in app' : (s.stopReason ?? '—');
  return { ms, charged, released, isDemo, stopReason };
}

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }) : '—');

/** Plain-text receipt (UTF-8). Demo receipts say so on the first line. */
export function receiptText(d: ReceiptData): string {
  const s = d.session;
  const f = receiptFigures(d);
  const rows: [string, string][] = [
    ['Total charged', formatPhp(f.charged)],
    ['Energy', `${kwh(s.energyWh)} kWh`],
    ['Duration', duration(f.ms)],
    ['Rate', `${formatPhp(s.pricePerKwh)} per kWh`],
    ['Station', [d.station?.name, d.station?.city].filter(Boolean).join(', ') || '—'],
    ['Connector', d.connector?.label ?? '—'],
    ['Started', when(s.startedAt)],
    ['Ended', when(s.stoppedAt)],
    ['Stop reason', f.stopReason],
    ['Meter', s.meterStartWh !== undefined && s.meterStopWh !== undefined ? `${s.meterStartWh} → ${s.meterStopWh} Wh` : 'Not reported'],
    ['Hold', d.payment ? formatPhp(d.payment.holdAmount) : '—'],
    ['Released', formatPhp(f.released)],
    ['Payment', d.payment ? `${d.payment.provider === 'demo' ? 'Demo wallet' : d.payment.provider} · ${d.payment.state}` : '—'],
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
