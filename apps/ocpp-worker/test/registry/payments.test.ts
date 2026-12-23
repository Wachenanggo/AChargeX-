/**
 * Payments on the Worker (src/payments/*, customer-api.ts, operator-api.ts) against a mocked
 * Supabase (fetchMock, never real) and real Durable Objects with dev-mode chargers.
 */
import { SELF, createExecutionContext, createScheduledController, env, fetchMock, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import worker from '../../src/index';
import { runPaymentJobs } from '../../src/payments/jobs';
import { SANDBOX_SIGNATURE_HEADER, SandboxGateway } from '../../src/payments/sandbox';
import { ORIGIN, USER, api, asUser, connect, mirrorOk, sb, seen, settle, withToken } from './support';

const SESSION = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const PAYMENT = 'cccccccc-dddd-4eee-8fff-000000000000';
const RETURN = `${ORIGIN}/session/{sessionId}`;
const sandbox = new SandboxGateway(env.PAYMENT_SANDBOX_SECRET!);

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const row = (state: string, pay: Record<string, unknown> = {}) => ({
  id: SESSION, user_id: USER, station_id: 'st-1', connector_id: 'co-1', charger_identity: 'CP-PAY', state, limit_php: 100, price_per_kwh: 25,
  payment_transaction_id: PAYMENT, ocpp_transaction_id: null, meter_start_wh: null, meter_stop_wh: null, energy_wh: 0, power_w: 0, cost_php: 0,
  started_at: null, stopped_at: null, stop_reason: null, is_simulated: false, error: null, created_at: '2026-12-18T05:00:00Z',
  payment: { id: PAYMENT, user_id: USER, session_id: SESSION, provider: 'gcash', state: 'pending', hold_amount: 100, captured_amount: null, idempotency_key: 'u:x',
             is_demo: true, gateway: 'sandbox', created_at: 'x', updated_at: 'x', refunds: [], ...pay },
  station: { id: 'st-1', name: 'Test', address: 'A', city: 'C' },
  connector: { id: 'co-1', charger_id: 'ch-1', ocpp_connector_id: 1, label: 'A', type: 'Type2', current_type: 'AC', power_kw: 7.4, status: 'Preparing', status_updated_at: 'x', tariff_id: 't' },
});
const detail = (r: unknown) => sb('GET', `/rest/v1/charging_sessions?id=eq.${SESSION}`, [r], { headers: asUser });
const created = (identity: string, extra: Record<string, unknown> = {}) => ({
  created: true, sessionId: SESSION, state: 'authorizing', idTag: 'AXPAYTAG01', chargerIdentity: identity, ocppConnectorId: 1, paymentId: PAYMENT,
  gateway: 'sandbox', method: 'gcash', amount: '100.00', currency: 'PHP', checkoutExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), isDemo: true, ...extra,
});
const webhook = (ev: { rawBody: string; headers: Record<string, string> }, extra: Record<string, string> = {}) =>
  SELF.fetch('https://ocpp.test/api/payments/webhook/sandbox', { method: 'POST', headers: { ...ev.headers, ...extra }, body: ev.rawBody });

describe('config and checkout', () => {
  it('config lists enabled methods only when this Worker has the adapter', async () => {
    sb('POST', '/rest/v1/rpc/cf_public_config', { allowDemoOnLive: false });
    sb('POST', '/rest/v1/rpc/cf_payment_methods', [
      { method: 'gcash', gateway: 'sandbox', mode: 'sandbox', supportsHold: false },
      { method: 'card', gateway: 'paymongo', mode: 'live', supportsHold: true },
    ]);
    const r = await api('/api/config', { auth: false });
    const cfg = (await r.json()) as { paymentProviders: { id: string; isDemo: boolean; mode?: string }[] };
    expect(cfg.paymentProviders.map((p) => [p.id, p.isDemo, p.mode ?? null])).toEqual([['demo', true, null], ['gcash', true, 'sandbox']]);
  });

  it('start with a gateway method: checkout created and stored, checkoutUrl returned, no RemoteStart', async () => {
    const id = 'CP-PAY-CHECKOUT';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_session_create', created(id), { headers: asUser, body: (b) => withToken(b) && b.p_provider === 'gcash' });
    let attached: Record<string, unknown> = {};
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_attach', { ok: true, state: 'pending' }, {
      body: (b) => {
        attached = b;
        return withToken(b) && b.p_payment_id === PAYMENT && b.p_error === null;
      },
    });
    detail(row('authorizing'));
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'gcash', idempotencyKey: 'ik_pay_0001', returnUrl: RETURN } });
    expect(r.status).toBe(200);
    const s = (await r.json()) as { state: string; checkoutUrl: string };
    expect(s.state).toBe('authorizing');
    expect(s.checkoutUrl).toBe(attached.p_checkout_url);
    const u = new URL(s.checkoutUrl);
    expect(u.origin + u.pathname).toBe(`https://ocpp.test/pay/sandbox/${String(attached.p_provider_ref)}`);
    expect(u.searchParams.get('amount')).toBe('10000');
    expect(u.searchParams.get('ret')).toBe(`${ORIGIN}/session/${SESSION}`);
    await settle();
    expect(c.inbox).toEqual([]); // the charger is started only by the paid webhook
    c.ws.close(1000);
    await settle();
  });

  it('a return URL outside the allowed origins fails the payment instead of creating a checkout', async () => {
    sb('POST', '/rest/v1/rpc/cf_session_create', created('CP-PAY-BADRET'), { headers: asUser });
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_attach', { ok: true, state: 'failed' }, {
      body: (b) => b.p_provider_ref === null && b.p_checkout_url === null && b.p_error === 'return URL is not an allowed app origin',
    });
    detail(row('cancelled', { state: 'failed' }));
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'gcash', idempotencyKey: 'ik_pay_0002', returnUrl: 'https://evil.example/x' } });
    expect(await r.json()).toMatchObject({ state: 'cancelled' });
  });

  it('a gateway without an adapter on this Worker fails the payment', async () => {
    sb('POST', '/rest/v1/rpc/cf_session_create', created('CP-PAY-NOADAPTER', { gateway: 'paymongo' }), { headers: asUser });
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_attach', { ok: true, state: 'failed' }, { body: (b) => b.p_error === 'no adapter for gateway paymongo' });
    detail(row('cancelled', { state: 'failed' }));
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'card', idempotencyKey: 'ik_pay_0003', returnUrl: RETURN } });
    expect(await r.json()).toMatchObject({ state: 'cancelled' });
  });

  it('the live session shows the stored checkout link only while it can be paid, and refunds', async () => {
    detail(row('authorizing', { checkout_url: 'https://ocpp.test/pay/sandbox/sbx_x', checkout_expires_at: new Date(Date.now() + 60_000).toISOString() }));
    const a = (await (await api(`/api/sessions/${SESSION}`)).json()) as { payment: { checkoutUrl?: string } };
    expect(a.payment.checkoutUrl).toBe('https://ocpp.test/pay/sandbox/sbx_x');
    detail(row('cancelled', { checkout_url: 'https://ocpp.test/pay/sandbox/sbx_x', checkout_expires_at: new Date(Date.now() - 1).toISOString() }));
    expect(((await (await api(`/api/sessions/${SESSION}`)).json()) as { payment: { checkoutUrl?: string } }).payment.checkoutUrl).toBeUndefined();
    detail(row('completed', { state: 'captured', captured_amount: 40, refunds: [{ id: 'r1', amount: 60, state: 'succeeded', kind: 'unused_prepayment', created_at: 'x' }] }));
    const c = (await (await api(`/api/sessions/${SESSION}`)).json()) as { payment: { refunds: unknown[] } };
    expect(c.payment.refunds).toEqual([{ id: 'r1', amount: 60, state: 'succeeded', kind: 'unused_prepayment', createdAt: 'x' }]);
  });
});

describe('webhook', () => {
  it('refuses bad signatures with 401 and writes nothing', async () => {
    const ev = await sandbox.signEvent('payment.paid', 'sbx_ref_bad1', 10_000);
    expect((await webhook({ ...ev, rawBody: ev.rawBody.replace('10000', '1') })).status).toBe(401);
    expect((await webhook(ev, { [SANDBOX_SIGNATURE_HEADER]: 't=1,v1=' + '0'.repeat(64) })).status).toBe(401);
    const stale = await sandbox.signEvent('payment.paid', 'sbx_ref_bad1', 10_000, 'PHP', Date.now() - 301_000);
    expect((await webhook(stale)).status).toBe(401);
    const other = await new SandboxGateway('another-secret-0123456789abcdefghijkl').signEvent('payment.paid', 'sbx_ref_bad1', 10_000);
    expect((await webhook(other)).status).toBe(401);
    // No interceptor exists for ocpp_worker_payment_event: any database call would have failed the test (503, not 401).
  });

  it('size cap, method, unknown gateway, no CORS', async () => {
    const big = await SELF.fetch('https://ocpp.test/api/payments/webhook/sandbox', { method: 'POST', body: 'x'.repeat(65 * 1024) });
    expect(big.status).toBe(413);
    expect((await SELF.fetch('https://ocpp.test/api/payments/webhook/sandbox')).status).toBe(405);
    expect((await SELF.fetch('https://ocpp.test/api/payments/webhook/paymongo', { method: 'POST', body: '{}' })).status).toBe(404);
    const pre = await SELF.fetch('https://ocpp.test/api/payments/webhook/sandbox', { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    const ev = await sandbox.signEvent('payment.paid', 'sbx_ref_bad2', 10_000);
    const r = await webhook({ ...ev, rawBody: ev.rawBody + ' ' }, { Origin: ORIGIN });
    expect(r.status).toBe(401);
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('paid → the database says start → RemoteStart is sent through the charger DO', async () => {
    const id = 'CP-PAY-WEBHOOK';
    mirrorOk(id);
    const c = await connect(id);
    const ev = await sandbox.signEvent('payment.paid', 'sbx_ref_paid1', 10_000);
    const eventId = (JSON.parse(ev.rawBody) as { id: string }).id;
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', { result: 'start', action: 'start', identity: id, ocppConnectorId: 2, idTag: 'AXPAYTAG02', sessionId: SESSION }, {
      body: (b) => withToken(b) && b.p_gateway === 'sandbox' && b.p_event_id === eventId && b.p_type === 'paid' && b.p_provider_ref === 'sbx_ref_paid1' && b.p_amount === '100.00' && b.p_currency === 'PHP',
    });
    const r = await webhook(ev);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ received: true, result: 'start' });
    const f = await c.next();
    expect([f[0], f[2], f[3]]).toEqual([2, 'RemoteStartTransaction', { connectorId: 2, idTag: 'AXPAYTAG02' }]);
    c.ws.send(JSON.stringify([3, f[1], { status: 'Accepted' }]));
    c.ws.close(1000);
    await settle();
  });

  it('paid but the charger is offline → start_failed (payment queued for release)', async () => {
    const ev = await sandbox.signEvent('payment.paid', 'sbx_ref_paid2', 10_000);
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', { result: 'start', action: 'start', identity: 'CP-PAY-OFFLINE', ocppConnectorId: 1, idTag: 'AXPAYTAG03', sessionId: SESSION });
    sb('POST', '/rest/v1/rpc/ocpp_worker_start_failed', { ok: true, failed: true }, { body: (b) => b.p_identity === 'CP-PAY-OFFLINE' && b.p_session_id === SESSION && b.p_error === 'Charger is offline' });
    const r = await webhook(ev);
    expect(await r.json()).toEqual({ received: true, result: 'start_failed' });
  });

  it('database failure → 503 (gateway retries); unknown reference → 409; duplicate → 200', async () => {
    const ev = await sandbox.signEvent('payment.failed', 'sbx_ref_dbdown', 10_000);
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', { code: 'XX000', message: 'boom' }, { status: 500 });
    expect((await webhook(ev)).status).toBe(503);
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', { result: 'unknown_payment' });
    expect((await webhook(ev)).status).toBe(409);
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', { result: 'duplicate' });
    const d = await webhook(ev);
    expect([d.status, await d.json()]).toEqual([200, { received: true, result: 'duplicate' }]);
  });
});

describe('sandbox checkout page', () => {
  const make = async () =>
    sandbox.createCheckout({ paymentId: PAYMENT, sessionId: SESSION, amountCentavos: 12_550, currency: 'PHP', expiresAt: new Date(Date.now() + 600_000), method: 'gcash', returnUrl: `${ORIGIN}/session/${SESSION}`, workerOrigin: 'https://ocpp.test' });

  it('shows a DEMO page for a signed link and refuses a tampered one', async () => {
    const { checkoutUrl } = await make();
    const r = await SELF.fetch(checkoutUrl);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('DEMO');
    expect(html).toContain('No real money moves');
    expect(html).toContain('₱125.50');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
    // Browsers apply form-action to the 303 after Pay: the app origin must be allowed, nothing else.
    expect(r.headers.get('content-security-policy')).toContain(`form-action 'self' ${ORIGIN};`);
    expect((await SELF.fetch(checkoutUrl.replace('amount=12550', 'amount=100'))).status).toBe(404);
  });

  it('Pay sends a signed webhook through the normal verification, then returns to the app', async () => {
    const { checkoutUrl, providerRef } = await make();
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', { result: 'refund' }, {
      body: (b) => b.p_type === 'paid' && b.p_provider_ref === providerRef && b.p_amount === '125.50' && String(b.p_event_id).startsWith('sbx_ev_'),
    });
    const r = await SELF.fetch(checkoutUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'outcome=paid', redirect: 'manual' });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(`${ORIGIN}/session/${SESSION}`);
  });

  it('an expired link offers no payment', async () => {
    const { checkoutUrl } = await sandbox.createCheckout({ paymentId: PAYMENT, sessionId: SESSION, amountCentavos: 10_000, currency: 'PHP', expiresAt: new Date(Date.now() - 1000), method: 'gcash', returnUrl: `${ORIGIN}/x`, workerOrigin: 'https://ocpp.test' });
    const r = await SELF.fetch(checkoutUrl, { method: 'POST', body: 'outcome=paid' });
    expect(r.status).toBe(410);
  });
});

describe('payment jobs', () => {
  it('sweep, settle through the adapter, report a missing adapter as a failure, run refunds', async () => {
    sb('POST', '/rest/v1/rpc/ocpp_worker_gateway_checks', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_refunds_pending', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_ledger_post', { ok: true, posted: 0 });
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_sweep', { cancelled: 1, failed: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_card_sweep', { expired: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_reservation_sweep', { expired: 0, cancelled: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_settlements_due', [
      { paymentId: 'p-sbx', gateway: 'sandbox', providerRef: 'sbx_ref_j1', hold: 100, amount: 40, supportsHold: false, attempt: 1 },
      { paymentId: 'p-live', gateway: 'paymongo', providerRef: 'pm_ref_j2', hold: 200, amount: 0, supportsHold: true, attempt: 3 },
    ]);
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_settled', { ok: true, state: 'captured' }, { body: (b) => b.p_payment_id === 'p-sbx' && b.p_ok === true && b.p_detail === null });
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_settled', { ok: true, state: 'authorized' }, { body: (b) => b.p_payment_id === 'p-live' && b.p_ok === false && b.p_detail === 'no adapter for gateway paymongo' });
    sb('POST', '/rest/v1/rpc/ocpp_worker_refunds_due', [{ refundId: 'r-1', paymentId: 'p-sbx', gateway: 'sandbox', providerRef: 'sbx_ref_j1', amount: '60.00', kind: 'unused_prepayment', idempotencyKey: 'prepay:p-sbx', attempt: 1 }]);
    sb('POST', '/rest/v1/rpc/ocpp_worker_refund_result', { ok: true, state: 'succeeded' }, { body: (b) => b.p_refund_id === 'r-1' && b.p_ok === true && /^sbx_rf_[0-9a-f]{24}$/.test(String(b.p_provider_ref)) });
    const rep = await runPaymentJobs(env);
    expect(rep).toMatchObject({ ran: true, sweep: { cancelled: 1, failed: 0 }, settled: 1, settleFailed: 1, refunded: 1, refundFailed: 0, errors: [] });
  });

  it('the scheduled() handler runs the jobs; with PAYMENT_JOBS off it does nothing', async () => {
    sb('POST', '/rest/v1/rpc/ocpp_worker_gateway_checks', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_refunds_pending', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_ledger_post', { ok: true, posted: 0 });
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_sweep', { cancelled: 0, failed: 0 });
    sb('POST', '/rest/v1/rpc/ocpp_worker_settlements_due', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_refunds_due', []);
    const ctx = createExecutionContext();
    await worker.scheduled!(createScheduledController({ cron: '*/5 * * * *' }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect(await runPaymentJobs({ ...env, PAYMENT_JOBS: 'false' })).toMatchObject({ ran: false });
  });
});

/** Only the lists named in `due` hold rows; every other job list is empty. */
function jobQueues(due: Record<string, unknown[]>) {
  for (const fn of ['payment_sweep', 'card_sweep', 'reservation_sweep', 'ledger_post']) sb('POST', `/rest/v1/rpc/ocpp_worker_${fn}`, {});
  for (const fn of ['gateway_checks', 'settlements_due', 'refunds_due', 'refunds_pending']) sb('POST', `/rest/v1/rpc/ocpp_worker_${fn}`, due[fn] ?? [], { body: withToken });
}
const pmEnv = { ...env, PAYMONGO_SECRET_KEY: 'sk_test_unit_only', PAYMONGO_WEBHOOK_SECRET: 'whsk_unit_only' };
const pm = (method: string, path: string, status: number, reply: unknown) =>
  fetchMock.get('https://api.paymongo.com').intercept({ method, path: `/v1${path}` }).reply(status, JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
const pmSession = (id: string, amount?: number) => ({ data: { id, attributes: { status: 'active', payments: amount ? [{ id: 'pay_job1', attributes: { amount, currency: 'PHP', status: 'paid', fee: 134 } }] : [] } } });

describe('payment jobs with a gateway that answers later (PayMongo, mocked)', () => {
  it('a paid checkout whose webhook was lost starts the charger', async () => {
    const id = 'CP-PAY-LOOKUP';
    mirrorOk(id);
    const c = await connect(id);
    jobQueues({ gateway_checks: [{ paymentId: PAYMENT, gateway: 'paymongo_test', providerRef: 'cs_job1', open: true, overdue: false }] });
    pm('GET', '/checkout_sessions/cs_job1', 200, pmSession('cs_job1', 10_000));
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', { result: 'start', action: 'start', identity: id, ocppConnectorId: 1, idTag: 'AXLOOKUP01', sessionId: SESSION }, {
      body: (b) => b.p_gateway === 'paymongo_test' && b.p_event_id === 'lookup:pay_job1' && b.p_type === 'paid' && b.p_amount === '100.00' && b.p_currency === 'PHP',
    });
    expect(await runPaymentJobs(pmEnv)).toMatchObject({ recovered: 1, closed: 0, errors: [] });
    const f = await c.next();
    expect([f[2], f[3]]).toEqual(['RemoteStartTransaction', { connectorId: 1, idTag: 'AXLOOKUP01' }]);
    c.ws.send(JSON.stringify([3, f[1], { status: 'Accepted' }]));
    c.ws.close(1000);
    await settle();
  });

  it('an overdue unpaid checkout is closed at the gateway first; if it cannot be closed, nothing is recorded', async () => {
    const overdue = (ref: string) => ({ gateway_checks: [{ paymentId: PAYMENT, gateway: 'paymongo_test', providerRef: ref, open: true, overdue: true }] });
    jobQueues(overdue('cs_job2'));
    pm('GET', '/checkout_sessions/cs_job2', 200, pmSession('cs_job2'));
    pm('POST', '/checkout_sessions/cs_job2/expire', 200, pmSession('cs_job2'));
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', { result: 'failed' }, { body: (b) => b.p_type === 'expired' && b.p_event_id === 'expired:cs_job2' });
    expect(await runPaymentJobs(pmEnv)).toMatchObject({ closed: 1, errors: [] });
    jobQueues(overdue('cs_job3'));
    pm('GET', '/checkout_sessions/cs_job3', 200, pmSession('cs_job3'));
    pm('POST', '/checkout_sessions/cs_job3/expire', 400, { errors: [{ code: 'ongoing_payment' }] });
    expect(await runPaymentJobs(pmEnv)).toMatchObject({ closed: 0, recovered: 0, errors: [] });
  });

  it('a finished payment gets its fee; a gateway outage is reported, not guessed', async () => {
    jobQueues({ gateway_checks: [{ paymentId: PAYMENT, gateway: 'paymongo_test', providerRef: 'cs_job4', open: false, overdue: false }, { paymentId: PAYMENT, gateway: 'paymongo_test', providerRef: 'cs_job5', open: true, overdue: true }] });
    pm('GET', '/checkout_sessions/cs_job4', 200, pmSession('cs_job4', 10_000));
    pm('GET', '/checkout_sessions/cs_job5', 500, {});
    sb('POST', '/rest/v1/rpc/ocpp_worker_gateway_report', { ok: true }, { body: (b) => b.p_payment_id === PAYMENT && b.p_paid === '100.00' && b.p_fee === '1.34' });
    expect(await runPaymentJobs(pmEnv)).toMatchObject({ recovered: 0, closed: 0, errors: ['lookup paymongo_test: PayMongoError'] });
  });

  it('a refund accepted now is finished later; a refusal is final', async () => {
    const due = (refundId: string, ref: string) => ({ refundId, gateway: 'paymongo_test', providerRef: ref, amount: '60.00', kind: 'unused_prepayment', idempotencyKey: `k-${refundId}` });
    jobQueues({ refunds_due: [due('r-a', 'cs_job6'), due('r-b', 'cs_job7')], refunds_pending: [{ refundId: 'r-c', gateway: 'paymongo_test', refundRef: 'ref_c' }, { refundId: 'r-d', gateway: 'paymongo_test', refundRef: 'ref_d' }] });
    pm('GET', '/checkout_sessions/cs_job6', 200, pmSession('cs_job6', 10_000));
    pm('POST', '/refunds', 200, { data: { id: 'ref_a', attributes: { status: 'processing', transfer_link: 'https://pay.test/claim/a' } } });
    sb('POST', '/rest/v1/rpc/ocpp_worker_refund_accepted', { ok: true }, { body: (b) => b.p_refund_id === 'r-a' && b.p_provider_ref === 'ref_a' && b.p_claim_url === 'https://pay.test/claim/a' && Date.parse(String(b.p_claim_expires_at)) > Date.now() });
    pm('GET', '/checkout_sessions/cs_job7', 200, pmSession('cs_job7', 10_000));
    pm('POST', '/refunds', 400, { errors: [{ code: 'payment_not_refundable' }] });
    sb('POST', '/rest/v1/rpc/ocpp_worker_refund_final', { ok: true }, { body: (b) => b.p_refund_id === 'r-b' && b.p_ok === false && b.p_error === 'PayMongo HTTP 400 payment_not_refundable' });
    pm('GET', '/refunds/ref_c', 200, { data: { id: 'ref_c', attributes: { status: 'succeeded' } } });
    sb('POST', '/rest/v1/rpc/ocpp_worker_refund_final', { ok: true }, { body: (b) => b.p_refund_id === 'r-c' && b.p_ok === true });
    pm('GET', '/refunds/ref_d', 200, { data: { id: 'ref_d', attributes: { status: 'failed' } } });
    sb('POST', '/rest/v1/rpc/ocpp_worker_refund_final', { ok: true }, { body: (b) => b.p_refund_id === 'r-d' && b.p_ok === false });
    expect(await runPaymentJobs(pmEnv)).toMatchObject({ refundPending: 1, refunded: 1, refundFailed: 2, errors: [] });
  });
});

describe('owner settlement routes', () => {
  const O = `/api/control/owners/${PAYMENT}`;
  it('pass validated values to the database with the caller token', async () => {
    sb('POST', '/rest/v1/rpc/cf_admin_owner_terms', { ok: true }, { headers: asUser, body: (b) => withToken(b) && b.p_owner === PAYMENT && b.p_commission === 12.5 && b.p_fee_bearer === 'owner' && b.p_hold_days === 7 && b.p_min_payout === 500 && b.p_payout_label === 'BPI 1234' });
    expect((await api(`${O}/terms`, { method: 'POST', body: { commissionPercent: 12.5, feeBearer: 'owner', holdDays: 7, minPayout: 500, account: 'BPI 1234' } })).status).toBe(200);
    // Not a number: sent as null, which the database refuses. Never guessed.
    sb('POST', '/rest/v1/rpc/cf_admin_owner_terms', { ok: true }, { body: (b) => b.p_commission === null && b.p_hold_days === null });
    await (await api(`${O}/terms`, { method: 'POST', body: { commissionPercent: '12', holdDays: 1.5 } })).arrayBuffer();
    sb('POST', '/rest/v1/rpc/cf_admin_payout_set', { ok: true, state: 'paid' }, { headers: asUser, body: (b) => b.p_payout === PAYMENT && b.p_action === 'paid' && b.p_text === 'REF-1' });
    expect((await api(`/api/control/payouts/${PAYMENT}`, { method: 'POST', body: { action: 'paid', text: 'REF-1' } })).status).toBe(200);
    expect((await api('/api/control/payouts/not-an-id', { method: 'POST', body: {} })).status).toBe(404);
  });
});

describe('admin refund route', () => {
  it('re-issue needs a reason and passes the confirmation through', async () => {
    const path = `/api/control/refunds/${PAYMENT}/retry`;
    expect((await api(path, { method: 'POST', body: { reason: '' } })).status).toBe(400);
    sb('POST', '/rest/v1/rpc/cf_admin_refund_retry', { state: 'requested' }, { headers: asUser, body: (b) => withToken(b) && b.p_refund_id === PAYMENT && b.p_reason === 'Not claimed' && b.p_checked === false });
    expect((await api(path, { method: 'POST', body: { reason: ' Not claimed ', checked: 'yes' } })).status).toBe(200);
  });


  it('validates before the database and passes the admin token and key through', async () => {
    const path = `/api/control/payments/${PAYMENT}/refund`;
    for (const body of [{ amount: 0, reason: 'x', idempotencyKey: 'rk_000001' }, { amount: 5, reason: '', idempotencyKey: 'rk_000001' }, { amount: 5, reason: 'Duplicate charge', idempotencyKey: 'x' }]) {
      expect((await api(path, { method: 'POST', body })).status).toBe(400);
    }
    expect((await api('/api/control/payments/not-a-uuid/refund', { method: 'POST', body: {} })).status).toBe(404);
    sb('POST', '/rest/v1/rpc/cf_admin_refund', { created: true, refundId: 'r-9', state: 'requested', amount: 5.25, paymentState: 'captured' }, {
      headers: asUser,
      body: (b) => withToken(b) && b.p_payment_id === PAYMENT && b.p_amount === 5.25 && b.p_reason === 'Duplicate charge' && b.p_idempotency_key === 'rk_000001',
    });
    const r = await api(path, { method: 'POST', body: { amount: 5.249, reason: ' Duplicate charge ', idempotencyKey: 'rk_000001' } });
    expect([r.status, await r.json()]).toEqual([200, { created: true, refundId: 'r-9', state: 'requested', amount: 5.25, paymentState: 'captured' }]);
    sb('POST', '/rest/v1/rpc/cf_admin_refund', { code: '42501', message: 'administrators only' }, { status: 403 });
    expect((await api(path, { method: 'POST', body: { amount: 1, reason: 'Duplicate charge', idempotencyKey: 'rk_000002' } })).status).toBe(403);
    expect(seen.length).toBeGreaterThan(0);
  });
});
