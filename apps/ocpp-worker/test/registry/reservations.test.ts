/**
 * Reservations on the Worker (migration 0015): ReserveNow and CancelReservation are sent only
 * after the database asked for them, with the correlation stored first; only the charger's
 * answer (or its absence) is reported back; the expiry alarm reports 'expired'; a paid fee
 * webhook sends ReserveNow; the browser never sees the idTag. Supabase is mocked, DOs are real.
 */
import { SELF, env, fetchMock, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChargerDO } from '../../src/charger-do';
import { runPaymentJobs } from '../../src/payments/jobs';
import { SandboxGateway } from '../../src/payments/sandbox';
import { ORIGIN, api, asUser, connect, mirrorOk, sb, settle, withToken } from './support';

const RES = 'eeeeeeee-1111-4222-8333-444444444444';
const PAYMENT = 'cccccccc-dddd-4eee-8fff-111111111111';
const TAG = 'AR0123456789AB';
const sandbox = new SandboxGateway(env.PAYMENT_SANDBOX_SECRET!);
const stub = (id: string) => env.CHARGER.get(env.CHARGER.idFromName(id));

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const resv = (state: string, extra: Record<string, unknown> = {}) => ({
  id: RES, state, stationId: 'st-1', stationName: 'Test', connectorId: 'co-1', ocppConnectorId: 2, minutes: 15, feePhp: 0,
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), cancelRequested: false, error: null, isTest: false, createdAt: 'x', endedAt: null, payment: null, ...extra,
});
const createdRow = (identity: string, extra: Record<string, unknown> = {}) => ({ ...resv('requested'), created: true, idTag: TAG, chargerIdentity: identity, ocppReservationId: 1001, ...extra });
const listed = (r: unknown) => sb('POST', '/rest/v1/rpc/cf_reservations', [r], { headers: asUser, body: withToken });
const event = (identity: string, kind: string, detail?: (d: unknown) => boolean) =>
  sb('POST', '/rest/v1/rpc/ocpp_worker_reservation_event', { ok: true, changed: true }, {
    headers: (h) => !String(h.authorization ?? '').includes('.'),
    body: (b) => withToken(b) && b.p_identity === identity && b.p_reservation_id === RES && b.p_kind === kind && (!detail || detail(b.p_detail)),
  });

describe('reserve', () => {
  it('validates the body before any database call', async () => {
    expect((await api('/api/reservations', { method: 'POST', body: { idempotencyKey: 'resv-key-0001' } })).status).toBe(400);
    expect((await api('/api/reservations', { method: 'POST', body: { connectorId: 'co-1', idempotencyKey: 'x' } })).status).toBe(400);
    expect((await api('/api/reservations', { method: 'POST', body: { connectorId: 'co-1', provider: 'cash', idempotencyKey: 'resv-key-0001' } })).status).toBe(400);
    expect((await api('/api/reservations', { auth: false })).status).toBe(401);
  });

  it('sends ReserveNow with the stored correlation; Accepted → accepted; the browser never sees the idTag', async () => {
    const id = 'CP-RESV-OK';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_reservation_create', createdRow(id), { headers: asUser, body: (b) => withToken(b) && b.p_connector_id === 'co-1' && b.p_provider === null && b.p_idempotency_key === 'resv-key-0002' });
    listed(resv('requested'));
    const r = await api('/api/reservations', { method: 'POST', body: { connectorId: 'co-1', idempotencyKey: 'resv-key-0002' } });
    expect(r.status).toBe(200);
    const body = await r.text();
    expect(body).not.toContain(TAG);
    expect(body).not.toContain('1001');
    expect(JSON.parse(body)).toMatchObject({ id: RES, state: 'requested', feePhp: 0 });

    const f = await c.next();
    expect([f[0], f[2]]).toEqual([2, 'ReserveNow']);
    expect(f[3]).toMatchObject({ connectorId: 2, idTag: TAG, reservationId: 1001 });
    const pending = await stub(id).pendingCalls();
    expect(pending[`call:${f[1]}`]).toMatchObject({ action: 'ReserveNow', reservationId: RES });
    expect(pending[`resv:${RES}`]).toMatchObject({ reservationId: RES, ocppReservationId: 1001 });

    event(id, 'accepted');
    c.ws.send(JSON.stringify([3, f[1], { status: 'Accepted' }]));
    await settle();
    expect(Object.keys(await stub(id).pendingCalls())).toEqual([`resv:${RES}`]);
    c.ws.close(1000);
    await settle();
  });

  it('a charger that answers Occupied → rejected with the reason; the expiry record goes', async () => {
    const id = 'CP-RESV-OCC';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_reservation_create', createdRow(id), { headers: asUser });
    listed(resv('requested'));
    await api('/api/reservations', { method: 'POST', body: { connectorId: 'co-1', idempotencyKey: 'resv-key-0003' } });
    const f = await c.next();
    event(id, 'rejected', (d) => d === 'Charger replied Occupied');
    c.ws.send(JSON.stringify([3, f[1], { status: 'Occupied' }]));
    await settle();
    expect(await stub(id).pendingCalls()).toEqual({});
    c.ws.close(1000);
    await settle();
  });

  it('an offline charger: nothing sent, reported rejected at once', async () => {
    sb('POST', '/rest/v1/rpc/cf_reservation_create', createdRow('CP-RESV-OFF'), { headers: asUser });
    event('CP-RESV-OFF', 'rejected', (d) => d === 'Charger is offline');
    listed(resv('failed', { error: 'Charger is offline' }));
    const r = await api('/api/reservations', { method: 'POST', body: { connectorId: 'co-1', idempotencyKey: 'resv-key-0004' } });
    expect(await r.json()).toMatchObject({ state: 'failed' });
  });

  it('no answer: the alarm reports rejected; at expiry it reports expired', async () => {
    const id = 'CP-RESV-QUIET';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_reservation_create', createdRow(id), { headers: asUser });
    listed(resv('requested'));
    await api('/api/reservations', { method: 'POST', body: { connectorId: 'co-1', idempotencyKey: 'resv-key-0005' } });
    const f = await c.next();
    // Accept, then let time pass beyond the reservation expiry.
    event(id, 'accepted');
    c.ws.send(JSON.stringify([3, f[1], { status: 'Accepted' }]));
    await settle();
    await runInDurableObject(stub(id), async (_o: ChargerDO, state) => {
      const k = `resv:${RES}`;
      const r = await state.storage.get<{ expiresAt: number }>(k);
      await state.storage.put(k, { ...r, expiresAt: Date.now() - 1 });
    });
    event(id, 'expired');
    await runDurableObjectAlarm(stub(id));
    expect(await stub(id).pendingCalls()).toEqual({});

    // A second reservation whose ReserveNow is never answered.
    sb('POST', '/rest/v1/rpc/cf_reservation_create', createdRow(id), { headers: asUser });
    listed(resv('requested'));
    await api('/api/reservations', { method: 'POST', body: { connectorId: 'co-1', idempotencyKey: 'resv-key-0006' } });
    const g = await c.next();
    await runInDurableObject(stub(id), async (_o: ChargerDO, state) => {
      const k = `call:${g[1]}`;
      const p = await state.storage.get<{ expiresAt: number }>(k);
      await state.storage.put(k, { ...p, expiresAt: Date.now() - 1 });
    });
    event(id, 'rejected', (d) => d === 'Charger did not answer ReserveNow');
    await runDurableObjectAlarm(stub(id));
    expect(await stub(id).pendingCalls()).toEqual({});
    c.ws.close(1000);
    await settle();
  });
});

describe('cancel', () => {
  it('sends CancelReservation; only the answer ends it; no answer keeps it active', async () => {
    const id = 'CP-RESV-CAN';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_reservation_cancel', { ...resv('active', { cancelRequested: true }), action: 'cancel', chargerIdentity: id, ocppReservationId: 1007 }, { headers: asUser, body: (b) => withToken(b) && b.p_reservation_id === RES });
    listed(resv('active', { cancelRequested: true }));
    const r = await api(`/api/reservations/${RES}/cancel`, { method: 'POST' });
    expect(await r.json()).toMatchObject({ state: 'active', cancelRequested: true });
    const f = await c.next();
    expect([f[2], f[3]]).toEqual(['CancelReservation', { reservationId: 1007 }]);
    event(id, 'cancelled', (d) => d === 'Charger replied Accepted');
    c.ws.send(JSON.stringify([3, f[1], { status: 'Accepted' }]));
    await settle();

    sb('POST', '/rest/v1/rpc/cf_reservation_cancel', { ...resv('active', { cancelRequested: true }), action: 'cancel', chargerIdentity: id, ocppReservationId: 1008 }, { headers: asUser });
    listed(resv('active', { cancelRequested: true }));
    await api(`/api/reservations/${RES}/cancel`, { method: 'POST' });
    const g = await c.next();
    event(id, 'cancel_failed', (d) => d === 'Charger error InternalError');
    c.ws.send(JSON.stringify([4, g[1], 'InternalError', 'busy', {}]));
    await settle();
    c.ws.close(1000);
    await settle();
  });

  it('an offline charger: cancel not sent, reported cancel_failed', async () => {
    sb('POST', '/rest/v1/rpc/cf_reservation_cancel', { ...resv('active'), action: 'cancel', chargerIdentity: 'CP-RESV-GONE', ocppReservationId: 1009 }, { headers: asUser });
    event('CP-RESV-GONE', 'cancel_failed', (d) => d === 'Charger is offline');
    listed(resv('active', { error: 'Charger is offline' }));
    expect(await (await api(`/api/reservations/${RES}/cancel`, { method: 'POST' })).json()).toMatchObject({ state: 'active', error: 'Charger is offline' });
    expect((await api('/api/reservations/nope/cancel', { method: 'POST' })).status).toBe(404);
  });
});

describe('fee through the payment backbone', () => {
  it('a gateway fee creates a checkout and sends nothing to the charger', async () => {
    const id = 'CP-RESV-FEE';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_reservation_create', createdRow(id, {
      state: 'authorizing', expiresAt: null, feePhp: '30.00', paymentId: PAYMENT, gateway: 'sandbox', method: 'gcash', amount: '30.00', currency: 'PHP',
      checkoutExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }), { headers: asUser, body: (b) => b.p_provider === 'gcash' });
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_attach', { ok: true, state: 'pending' }, { body: (b) => withToken(b) && b.p_payment_id === PAYMENT && typeof b.p_provider_ref === 'string' && b.p_error === null });
    listed(resv('authorizing', { feePhp: '30.00', expiresAt: null }));
    const r = await api('/api/reservations', { method: 'POST', body: { connectorId: 'co-1', provider: 'gcash', idempotencyKey: 'resv-key-0010', returnUrl: `${ORIGIN}/station/st-1?reservation={reservationId}` } });
    const out = (await r.json()) as { state: string; checkoutUrl: string; feePhp: number };
    expect(out.state).toBe('authorizing');
    expect(out.feePhp).toBe(30);
    expect(out.checkoutUrl).toContain('/pay/sandbox/');
    expect(decodeURIComponent(out.checkoutUrl)).toContain(`reservation=${RES}`);
    await settle();
    expect(c.inbox).toEqual([]);
    c.ws.close(1000);
    await settle();
  });

  it('paid webhook → reserve → ReserveNow through the DO', async () => {
    const id = 'CP-RESV-PAID';
    mirrorOk(id);
    const c = await connect(id);
    const ev = await sandbox.signEvent('payment.paid', 'sbx_ref_resv1', 3_000);
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_event', {
      result: 'reserve', action: 'reserve', identity: id, ocppConnectorId: 1, idTag: TAG, reservationId: RES, ocppReservationId: 1011,
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    });
    const r = await SELF.fetch('https://ocpp.test/api/payments/webhook/sandbox', { method: 'POST', headers: ev.headers, body: ev.rawBody });
    expect(await r.json()).toEqual({ received: true, result: 'reserve' });
    const f = await c.next();
    expect([f[2], f[3]]).toMatchObject(['ReserveNow', { connectorId: 1, idTag: TAG, reservationId: 1011 }]);
    event(id, 'accepted');
    c.ws.send(JSON.stringify([3, f[1], { status: 'Accepted' }]));
    await settle();
    c.ws.close(1000);
    await settle();
  });

  it('the payment job runs the reservation sweep', async () => {
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_sweep', { cancelled: 0, failed: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_card_sweep', { expired: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_reservation_sweep', { expired: 1, cancelled: 2 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_settlements_due', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_refunds_due', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_gateway_checks', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_refunds_pending', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_ledger_post', { ok: true, posted: 0 });
    const report = await runPaymentJobs(env);
    expect(report.reservationSweep).toEqual({ expired: 1, cancelled: 2 });
    expect(report.errors).toEqual([]);
  });
});

describe('voucher on session start', () => {
  it('only the code is sent; a malformed code is refused before the database', async () => {
    expect((await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'vch-key-0001', voucher: '<script>' } })).status).toBe(400);
    sb('POST', '/rest/v1/rpc/cf_session_create', { code: '22023', message: 'voucher has expired' }, { headers: asUser, status: 400, body: (b) => b.p_voucher === 'FIX10OFF' });
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'vch-key-0002', voucher: 'FIX10OFF' } });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toContain('voucher has expired');
  });
});
