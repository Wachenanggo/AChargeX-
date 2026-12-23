/**
 * RFID cards on the Worker (migration 0013): card routes, "tap my card" starts that send no
 * RemoteStart, Authorize statuses passed through, and the expiry sweep in the jobs.
 * Supabase is mocked (fetchMock); Durable Objects are real.
 */
import { fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runPaymentJobs } from '../../src/payments/jobs';
import { env } from 'cloudflare:test';
import { USER, api, asUser, connect, mirrorOk, sb, settle, withToken } from './support';

const SESSION = 'abababab-cccc-4ddd-8eee-ffffffffffff';
const CARD = 'cdcdcdcd-1111-4222-8333-444444444444';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const sessionRow = (state: string, extra: Record<string, unknown> = {}) => ({
  id: SESSION, user_id: USER, station_id: 'st-1', connector_id: 'co-1', charger_identity: 'CP-CARD', state, limit_php: 100, price_per_kwh: 25,
  payment_transaction_id: null, ocpp_transaction_id: null, meter_start_wh: null, meter_stop_wh: null, energy_wh: 0, power_w: 0, cost_php: 0,
  started_at: null, stopped_at: null, stop_reason: null, is_simulated: false, error: null, created_at: '2026-12-18T05:00:00Z', start_mode: 'remote',
  card_tap_expires_at: null, id_tag: 'AXSECRET01', ...extra,
});

describe('card routes', () => {
  it('list, link, block and delete go to the Worker-gated functions with the caller token', async () => {
    sb('POST', '/rest/v1/rpc/cf_id_tags', [{ id: CARD, tag: '04A23B9C', status: 'active' }], { headers: asUser, body: withToken });
    expect(await (await api('/api/id-tags')).json()).toEqual([{ id: CARD, tag: '04A23B9C', status: 'active' }]);

    sb('POST', '/rest/v1/rpc/cf_id_tag_add', { id: CARD, tag: '04A23B9C', created: true }, { headers: asUser, body: (b) => withToken(b) && b.p_tag === '04:a2:3b:9c' && b.p_label === 'Blue' });
    expect((await api('/api/id-tags', { method: 'POST', body: { tag: '04:a2:3b:9c', label: 'Blue' } })).status).toBe(200);

    sb('POST', '/rest/v1/rpc/cf_id_tag_update', { id: CARD, status: 'blocked' }, { headers: asUser, body: (b) => withToken(b) && b.p_id === CARD && b.p_status === 'blocked' });
    expect((await api(`/api/id-tags/${CARD}`, { method: 'PATCH', body: { status: 'blocked' } })).status).toBe(200);
    expect((await api(`/api/id-tags/${CARD}`, { method: 'PATCH', body: { status: 'expired' } })).status).toBe(400);

    sb('POST', '/rest/v1/rpc/cf_id_tag_delete', { deleted: true }, { headers: asUser, body: (b) => withToken(b) && b.p_id === CARD });
    expect((await api(`/api/id-tags/${CARD}`, { method: 'DELETE' })).status).toBe(200);
    expect((await api('/api/id-tags/not-a-uuid', { method: 'DELETE' })).status).toBe(404);
  });

  it('a card taken by another account is a 409 with the database message', async () => {
    sb('POST', '/rest/v1/rpc/cf_id_tag_add', { code: '23505', message: 'this card is already linked to another account' }, { status: 409 });
    const r = await api('/api/id-tags', { method: 'POST', body: { tag: '04A23B9C' } });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toContain('already linked');
  });

  it('needs a signed-in caller', async () => {
    expect((await api('/api/id-tags', { auth: false })).status).toBe(401);
  });
});

describe('tap my card', () => {
  it('arms the session instead of sending RemoteStart; the session shows card mode, not the idTag', async () => {
    const id = 'CP-CARD-ARM';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_session_create', { created: true, sessionId: SESSION, state: 'starting', idTag: 'AXSECRET01', chargerIdentity: id, ocppConnectorId: 1 }, { headers: asUser });
    sb('POST', '/rest/v1/rpc/cf_session_arm_card', { sessionId: SESSION, startMode: 'card', armed: true }, { headers: asUser, body: (b) => withToken(b) && b.p_session_id === SESSION && b.p_id_tag_id === CARD });
    const expires = new Date(Date.now() + 300_000).toISOString();
    sb('GET', `/rest/v1/charging_sessions?id=eq.${SESSION}`, [sessionRow('starting', { start_mode: 'card', card_tap_expires_at: expires, id_tag: '04A23B9C' })], { headers: asUser });
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'card-key-0001', startMode: 'card', idTagId: CARD } });
    expect(r.status).toBe(200);
    const s = (await r.json()) as Record<string, unknown>;
    expect(s).toMatchObject({ state: 'starting', startMode: 'card', cardTapExpiresAt: expires });
    expect(JSON.stringify(s)).not.toContain('04A23B9C');
    await settle();
    expect(c.inbox.some((f) => f[2] === 'RemoteStartTransaction')).toBe(false);
    c.ws.close();
  });

  it('a card start without a card id is refused before any database call', async () => {
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'card-key-0002', startMode: 'card' } });
    expect(r.status).toBe(400);
  });

  it('if arming fails the session is failed and the hold released (start_failed), still no RemoteStart', async () => {
    const id = 'CP-CARD-ARMFAIL';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_session_create', { created: true, sessionId: SESSION, state: 'starting', idTag: 'AXSECRET02', chargerIdentity: id, ocppConnectorId: 1 }, { headers: asUser });
    sb('POST', '/rest/v1/rpc/cf_session_arm_card', { code: '55000', message: 'this card is blocked or expired' }, { status: 409 });
    sb('POST', '/rest/v1/rpc/ocpp_worker_start_failed', { ok: true }, { body: (b) => withToken(b) && b.p_session_id === SESSION && String(b.p_error).includes('blocked or expired') });
    sb('GET', `/rest/v1/charging_sessions?id=eq.${SESSION}`, [sessionRow('failed', { error: 'this card is blocked or expired' })], { headers: asUser });
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'card-key-0003', startMode: 'card', idTagId: CARD } });
    expect(((await r.json()) as { state: string }).state).toBe('failed');
    await settle();
    expect(c.inbox.some((f) => f[2] === 'RemoteStartTransaction')).toBe(false);
    c.ws.close();
  });
});

describe('charger side', () => {
  it('Authorize passes Blocked / Expired from the database to the charger', async () => {
    const id = 'CP-CARD-AUTH';
    mirrorOk(id);
    const c = await connect(id);
    for (const status of ['Blocked', 'Expired', 'Accepted']) {
      sb('POST', '/rest/v1/rpc/ocpp_worker_call', { status }, { body: (b) => b.p_kind === 'authorize' && (b.p_data as { idTag: string }).idTag === '04a23b9c' });
      c.ws.send(JSON.stringify([2, `a-${status}`, 'Authorize', { idTag: '04a23b9c' }]));
      const f = await c.next();
      expect(f).toEqual([3, `a-${status}`, { idTagInfo: { status } }]);
    }
    c.ws.close();
  });

  it('the jobs expire armed card sessions', async () => {
    sb('POST', '/rest/v1/rpc/ocpp_worker_payment_sweep', { cancelled: 0, failed: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_card_sweep', { expired: 2 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_reservation_sweep', { expired: 0, cancelled: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_settlements_due', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_refunds_due', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_gateway_checks', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_refunds_pending', []);
    sb('POST', '/rest/v1/rpc/ocpp_worker_ledger_post', { ok: true, posted: 0 });
    const report = await runPaymentJobs(env);
    expect(report.cardSweep).toEqual({ expired: 2 });
    expect(report.errors).toEqual([]);
  });
});
