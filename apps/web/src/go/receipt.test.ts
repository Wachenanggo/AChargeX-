import { describe, expect, it } from 'vitest';
import type { ChargingSession, PaymentTransaction } from '@achargex/shared';
import { receiptFileName, receiptFigures, receiptText } from './receipt';

const session = {
  id: '9f1c2d3e-0000-4000-8000-000000000001',
  userId: 'u',
  stationId: 'stn-1',
  connectorId: 'con-1',
  chargerIdentity: 'AX-1',
  state: 'completed',
  limitPhp: 300,
  pricePerKwh: 20,
  energyWh: 1500,
  powerW: 0,
  costPhp: 30,
  meterStartWh: 1000,
  meterStopWh: 2500,
  startedAt: '2026-12-18T02:00:00.000Z',
  stoppedAt: '2026-12-18T02:30:05.000Z',
  stopReason: 'Remote',
  isSimulated: false,
  createdAt: '2026-12-18T01:59:00.000Z',
} as unknown as ChargingSession;
const payment = { id: 'p', userId: 'u', sessionId: session.id, provider: 'demo', state: 'captured', holdAmount: 300, capturedAmount: 30, idempotencyKey: 'k', isDemo: true, createdAt: '', updatedAt: '' } as unknown as PaymentTransaction;

describe('receipt', () => {
  it('uses the captured amount and reports the released part of the hold', () => {
    expect(receiptFigures({ session, payment })).toMatchObject({ charged: 30, released: 270, isDemo: true, ms: 1_805_000, stopReason: 'Stopped in app' });
  });

  it('text receipt: DEMO first line, server values, Manila time, full reference', () => {
    const t = receiptText({ session, payment, station: { id: 'stn-1', name: 'Matina Hub', address: 'x', city: 'Davao City' } });
    expect(t.split('\n')[0]).toBe('DEMO RECEIPT · NO REAL PAYMENT WAS MADE');
    expect(t).toMatch(/Total charged\s+₱30\.00/);
    expect(t).toMatch(/Energy\s+1\.50 kWh/);
    expect(t).toMatch(/Duration\s+00:30:05/);
    expect(t).toMatch(/Released\s+₱270\.00/);
    expect(t).toMatch(/Meter\s+1000 → 2500 Wh/);
    expect(t).toMatch(/Started\s+Dec 18, 2026, 10:00/);
    expect(t).toContain(session.id);
    expect(receiptFileName({ session, payment })).toBe('achargex-receipt-2026-12-18-9f1c2d3e-DEMO.txt');
  });

  it('a real payment has no DEMO line and falls back to the session cost before capture', () => {
    const real = { ...payment, isDemo: false, provider: 'gcash', state: 'authorized', capturedAmount: undefined } as unknown as PaymentTransaction;
    const t = receiptText({ session: { ...session, isDemoPayment: false }, payment: real });
    expect(t.startsWith('AChargeX charging receipt')).toBe(true);
    expect(t).toMatch(/Total charged\s+₱30\.00/);
    expect(receiptFileName({ session, payment: real })).not.toContain('DEMO');
  });

  it('gateway payments: settlement pending, prepayment refund and admin refunds are shown', () => {
    const gw = { ...payment, provider: 'gcash', gateway: 'sandbox', isDemo: true, state: 'authorized', capturedAmount: undefined, settleAmount: 30 } as unknown as PaymentTransaction;
    const pending = receiptFigures({ session, payment: gw });
    expect(pending).toMatchObject({ settling: true, charged: 30, released: 270, prepaid: false });
    expect(receiptText({ session, payment: gw })).toMatch(/Released\s+₱270\.00 \(settling with the payment provider\)/);
    const done = {
      ...gw,
      state: 'partially_refunded',
      capturedAmount: 30,
      refunds: [
        { id: 'r1', amount: 270, state: 'succeeded', kind: 'unused_prepayment', createdAt: 'x' },
        { id: 'r2', amount: 10, state: 'succeeded', kind: 'refund', createdAt: 'x' },
        { id: 'r3', amount: 5, state: 'requested', kind: 'refund', createdAt: 'x' },
      ],
    } as unknown as PaymentTransaction;
    const t = receiptText({ session, payment: done });
    expect(t).toMatch(/Prepaid\s+₱300\.00/);
    expect(t).toMatch(/Unused\s+₱270\.00\n/);
    expect(t).toMatch(/Refund\s+Unused prepayment ₱270\.00 · refunded/);
    expect(t).toMatch(/Refund\s+Refund ₱10\.00 · refunded/);
    expect(t).toMatch(/Refund\s+Refund ₱5\.00 · in progress/);
    expect(t).toMatch(/Refunded total\s+₱10\.00/);
    expect(t).toMatch(/Payment\s+GCash \(sandbox\) · partially_refunded/);
  });
});
