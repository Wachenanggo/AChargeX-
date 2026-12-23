/**
 * PayMongo adapter against a fake of the documented API (fetchMock, never the real service).
 * The fake encodes what the documentation says; it does not prove PayMongo behaves that way.
 */
import { fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkConfig, type Env } from '../../src/env';
import { gatewayAdapter } from '../../src/payments';
import { hmacHex } from '../../src/payments/hmac';
import { PayMongoGateway } from '../../src/payments/paymongo';
import { gatewayContract } from './contract';

const KEY = 'sk_test_unit_only';
const WHSEC = 'whsk_unit_only';
const REF = 'cs_unit0001';
const make = () => new PayMongoGateway(KEY, WHSEC);

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});


type Req = { headers: Record<string, string>; body: Record<string, unknown> };
/** One API call; records the request so tests can check it. */
function pm(method: 'GET' | 'POST', path: string, reply: unknown, status = 200): Req {
  const seen: Req = { headers: {}, body: {} };
  fetchMock.get('https://api.paymongo.com').intercept({ method, path: `/v1${path}` }).reply(status, (o) => {
    seen.headers = Object.fromEntries(Object.entries(o.headers as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    if (method === 'POST' && o.body) seen.body = ((JSON.parse(String(o.body)) as { data: { attributes: Record<string, unknown> } }).data.attributes);
    return JSON.stringify(reply);
  }, { headers: { 'content-type': 'application/json' } });
  return seen;
}
const session = (id: string, payments: unknown[] = [], status = 'active') => ({ data: { id, type: 'checkout_session', attributes: { status, checkout_url: `https://checkout.paymongo.com/${id}`, payments, metadata: { achargex_payment_id: 'p1' } } } });
const pay = (amount: number, status = 'paid', fee: number | null = 134) => ({ id: 'pay_unit0001', type: 'payment', attributes: { amount, currency: 'PHP', status, fee, net_amount: amount - (fee ?? 0), source: { type: 'qrph' } } });

async function signed(o: { ref?: string; amount?: number; type?: string; live?: boolean; nowMs?: number; secret?: string; metadata?: unknown; slot?: 'te' | 'li' } = {}) {
  const rawBody = JSON.stringify({ data: { id: `evt_${crypto.randomUUID().replace(/-/g, '')}`, type: 'event', attributes: {
    type: o.type ?? 'checkout_session.payment.paid', livemode: o.live ?? false,
    data: { id: o.ref ?? REF, type: 'checkout_session', attributes: { payments: [pay(5_000, 'failed'), pay(o.amount ?? 10_000)], metadata: 'metadata' in o ? o.metadata : { achargex_payment_id: 'p1' } } },
  } } });
  const t = String(Math.floor((o.nowMs ?? Date.now()) / 1000));
  const sig = await hmacHex(o.secret ?? WHSEC, `${t}.${rawBody}`);
  return { rawBody, headers: { 'Paymongo-Signature': o.slot === 'li' ? `t=${t},te=,li=${sig}` : `t=${t},te=${sig},li=` } };
}
const verify = (ev: { rawBody: string; headers: Record<string, string> }, g = make()) => g.verifyWebhook(ev.rawBody, new Headers(ev.headers));

describe('PayMongo checkout', () => {
  const req = { paymentId: 'pay-1', sessionId: 's-1', amountCentavos: 12_550, currency: 'PHP' as const, expiresAt: new Date(), method: 'qrph', returnUrl: 'https://app.test/session/s-1', workerOrigin: 'https://w.test' };
  it('asks for exactly the amount and method, with our reference and an idempotency key', async () => {
    const r = pm('POST', '/checkout_sessions', session(REF));
    expect(await make().createCheckout(req)).toEqual({ providerRef: REF, checkoutUrl: `https://checkout.paymongo.com/${REF}` });
    expect(r.headers.authorization).toBe(`Basic ${btoa(`${KEY}:`)}`);
    expect(r.headers['idempotency-key']).toBe('checkout:pay-1');
    expect(r.body).toMatchObject({ payment_method_types: ['qrph'], reference_number: 'pay-1', metadata: { achargex_payment_id: 'pay-1' }, success_url: req.returnUrl, line_items: [{ amount: 12_550, currency: 'PHP', quantity: 1 }] });
  });
  it('Maya uses the paymaya name; an unknown method never reaches the network', async () => {
    const r = pm('POST', '/checkout_sessions', session(REF));
    await make().createCheckout({ ...req, method: 'maya' });
    expect(r.body.payment_method_types).toEqual(['paymaya']);
    await expect(make().createCheckout({ ...req, method: 'demo' })).rejects.toThrow('unsupported method');
  });
  it('an HTTP error or a non-https link is an error that does not contain the key or the body', async () => {
    pm('POST', '/checkout_sessions', { errors: [{ code: 'parameter_invalid', detail: 'private detail' }] }, 400);
    const e = await make().createCheckout(req).catch((x: Error) => x);
    expect(String(e)).toContain('HTTP 400 parameter_invalid');
    expect(String(e)).not.toMatch(/private|sk_test/);
    pm('POST', '/checkout_sessions', { data: { id: REF, attributes: { checkout_url: 'http://x.test' } } });
    await expect(make().createCheckout(req)).rejects.toThrow('unexpected checkout answer');
  });
});

describe('PayMongo webhook', () => {
  it('takes the paid attempt, not the failed one', async () => {
    expect(await verify(await signed())).toMatchObject({ type: 'paid', providerRef: REF, amountCentavos: 10_000, currency: 'PHP' });
  });
  it('a live event never counts for a test key, nor the other way round', async () => {
    expect(await verify(await signed({ live: true }))).toBeNull();
    expect(await verify(await signed({ slot: 'li' }))).toBeNull();
    const live = new PayMongoGateway('sk_live_unit_only', WHSEC);
    expect(await verify(await signed(), live)).toBeNull();
    expect(await verify(await signed({ live: true, slot: 'li' }), live)).toMatchObject({ type: 'paid' });
  });
  it('other events, and checkouts not made by AChargeX, are accepted but not acted on', async () => {
    expect(await verify(await signed({ type: 'payment.refunded' }))).toMatchObject({ type: 'other' });
    expect(await verify(await signed({ metadata: null }))).toMatchObject({ type: 'other' });
  });
});

describe('PayMongo lookup, expiry and refunds', () => {
  it('lookup: open, expired, or paid with the fee PayMongo charged', async () => {
    pm('GET', `/checkout_sessions/${REF}`, session(REF, [pay(10_000, 'failed')]));
    expect(await make().lookup(REF)).toEqual({ state: 'open' });
    pm('GET', `/checkout_sessions/${REF}`, session(REF, [], 'expired'));
    expect(await make().lookup(REF)).toEqual({ state: 'expired' });
    pm('GET', `/checkout_sessions/${REF}`, session(REF, [pay(10_000)]));
    expect(await make().lookup(REF)).toEqual({ state: 'paid', paymentRef: 'pay_unit0001', amountCentavos: 10_000, currency: 'PHP', feeCentavos: 134 });
  });
  it('expireCheckout: false when PayMongo refuses (maybe paid), throws when it cannot tell', async () => {
    pm('POST', `/checkout_sessions/${REF}/expire`, session(REF, [], 'expired'));
    expect(await make().expireCheckout(REF)).toBe(true);
    pm('POST', `/checkout_sessions/${REF}/expire`, { errors: [{ code: 'x' }] }, 400);
    expect(await make().expireCheckout(REF)).toBe(false);
    pm('POST', `/checkout_sessions/${REF}/expire`, {}, 500);
    await expect(make().expireCheckout(REF)).rejects.toThrow('HTTP 500');
  });
  const refund = { providerRef: REF, amountCentavos: 6_000, idempotencyKey: 'prepay:p1', reason: 'unused_prepayment' as const };
  const answer = (a: Record<string, unknown>) => ({ data: { id: 'ref_unit0001', type: 'refund', attributes: a } });
  const paidLookup = () => pm('GET', `/checkout_sessions/${REF}`, session(REF, [pay(10_000)]));
  it('a QR Ph refund is pending with a claim link for 3 days', async () => {
    paidLookup();
    const r = pm('POST', '/refunds', answer({ status: 'processing', transfer_link: 'https://pay.test/claim/1' }));
    const out = await make().refund(refund);
    expect(out).toMatchObject({ ok: true, pending: true, providerRef: 'ref_unit0001', claimUrl: 'https://pay.test/claim/1' });
    const days = ((out as { claimExpiresAt: Date }).claimExpiresAt.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(2.9);
    expect(days).toBeLessThanOrEqual(3);
    expect(r.headers['idempotency-key']).toBe('prepay:p1');
    expect(r.body).toMatchObject({ payment_id: 'pay_unit0001', amount: 6_000, reason: 'others' });
  });
  it('pending without a link, succeeded, failed, and a link that is not https', async () => {
    paidLookup(); pm('POST', '/refunds', answer({ status: 'pending' }));
    expect(await make().refund(refund)).toEqual({ ok: true, pending: true, providerRef: 'ref_unit0001', claimUrl: undefined, claimExpiresAt: undefined });
    paidLookup(); pm('POST', '/refunds', answer({ status: 'succeeded' }));
    expect(await make().refund(refund)).toEqual({ ok: true, providerRef: 'ref_unit0001' });
    paidLookup(); pm('POST', '/refunds', answer({ status: 'failed' }));
    expect(await make().refund(refund)).toMatchObject({ ok: false, final: true });
    paidLookup(); pm('POST', '/refunds', answer({ status: 'processing', transfer_link: 'javascript:alert(1)' }));
    expect(await make().refund(refund)).toMatchObject({ pending: true, claimUrl: undefined });
  });
  it('a refusal is final, an outage is retried, and amounts under PHP 1.00 are not sent', async () => {
    paidLookup(); pm('POST', '/refunds', { errors: [{ code: 'refund_amount_exceeds_payment' }] }, 400);
    expect(await make().refund(refund)).toEqual({ ok: false, final: true, detail: 'PayMongo HTTP 400 refund_amount_exceeds_payment' });
    paidLookup(); pm('POST', '/refunds', {}, 503);
    expect(await make().refund(refund)).toMatchObject({ ok: false, final: false });
    expect(await make().refund({ ...refund, amountCentavos: 99 })).toMatchObject({ ok: false, final: true });
  });
  it('refundStatus maps anything unknown to pending', async () => {
    for (const [s, want] of [['succeeded', 'succeeded'], ['failed', 'failed'], ['processing', 'pending'], ['new_state', 'pending']]) {
      pm('GET', '/refunds/ref_unit0001', answer({ status: s }));
      expect(await make().refundStatus('ref_unit0001')).toBe(want);
    }
  });
});

describe('PayMongo configuration', () => {
  const env = (o: Partial<Env>) => ({ ENVIRONMENT: 'test', OCPP_DEV_MODE: 'false', HEARTBEAT_INTERVAL_S: '60', ...o }) as Env;
  const K = { PAYMONGO_WEBHOOK_SECRET: WHSEC };
  it('the key decides the gateway, so test money is never live', () => {
    const t = env({ ...K, PAYMONGO_SECRET_KEY: KEY });
    expect(gatewayAdapter(t, 'paymongo_test')?.name).toBe('paymongo_test');
    expect(gatewayAdapter(t, 'paymongo')).toBeNull();
    const l = env({ ...K, ENVIRONMENT: 'production', PAYMONGO_SECRET_KEY: 'sk_live_x' });
    expect(gatewayAdapter(l, 'paymongo')?.name).toBe('paymongo');
    expect(gatewayAdapter(l, 'paymongo_test')).toBeNull();
    expect(gatewayAdapter(env({ PAYMONGO_SECRET_KEY: KEY }), 'paymongo_test')).toBeNull();
  });
  it('checkConfig refuses live keys outside production, test keys in it, public keys and a missing webhook secret', () => {
    const ok = (o: Partial<Env>) => checkConfig(env({ ...K, ...o })).ok;
    expect(ok({ PAYMONGO_SECRET_KEY: KEY })).toBe(true);
    expect(ok({ PAYMONGO_SECRET_KEY: 'sk_live_x', ENVIRONMENT: 'production' })).toBe(true);
    for (const e of ['test', 'preview', 'development', 'staging']) expect(ok({ PAYMONGO_SECRET_KEY: 'sk_live_x', ENVIRONMENT: e })).toBe(false);
    for (const e of ['production', 'staging']) expect(ok({ PAYMONGO_SECRET_KEY: KEY, ENVIRONMENT: e })).toBe(false);
    expect(ok({ PAYMONGO_SECRET_KEY: 'pk_test_x' })).toBe(false);
    expect(ok({ PAYMONGO_SECRET_KEY: KEY, PAYMONGO_WEBHOOK_SECRET: undefined })).toBe(false);
  });
});

/** The shared contract, on a fake with working idempotency keys. */
gatewayContract('paymongo_test', () => {
  let n = 0;
  const mock = fetchMock.get('https://api.paymongo.com');
  mock.intercept({ method: 'POST', path: '/v1/checkout_sessions' }).reply(200, () => JSON.stringify(session(`cs_contract${++n}`))).times(2);
  mock.intercept({ method: 'GET', path: (p) => p.startsWith('/v1/checkout_sessions/cs_contract') }).reply(200, () => JSON.stringify(session('cs_contract1', [pay(10_000)]))).times(2);
  mock.intercept({ method: 'POST', path: '/v1/refunds' }).reply(200, () => JSON.stringify({ data: { id: 'ref_contract1', attributes: { status: 'succeeded' } } })).times(2);
  return {
    gateway: make(),
    workerOrigin: 'https://ocpp.test',
    otherEvents: [],
    sign: (_t, ref, amount, nowMs) => signed({ ref, amount, nowMs }),
    signWithWrongSecret: (_t, ref, amount) => signed({ ref, amount, secret: 'wrong' }),
  };
});
