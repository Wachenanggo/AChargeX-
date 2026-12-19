/**
 * Customer charging API (src/customer-api.ts) against a mocked Supabase
 * (fetchMock, never real) and real Durable Objects with dev-mode chargers.
 */
import { SELF, env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { JWT, ORIGIN, REGISTRY, USER, api, asUser, connect, mirrorOk, sb, settle, withToken } from './support';

const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const row = (state: string, extra: Record<string, unknown> = {}) => ({
  id: SESSION,
  user_id: USER,
  station_id: 'st-1',
  connector_id: 'co-1',
  charger_identity: 'CP-API',
  state,
  limit_php: 100,
  price_per_kwh: 25,
  payment_transaction_id: 'pay-1',
  ocpp_transaction_id: null,
  meter_start_wh: null,
  meter_stop_wh: null,
  energy_wh: 0,
  power_w: 0,
  cost_php: 0,
  started_at: null,
  stopped_at: null,
  stop_reason: null,
  is_simulated: false,
  error: null,
  created_at: '2026-12-18T05:00:00Z',
  payment: { id: 'pay-1', user_id: USER, session_id: SESSION, provider: 'demo', state: 'authorized', hold_amount: 100, captured_amount: null, idempotency_key: 'u:x', is_demo: true, created_at: 'x', updated_at: 'x' },
  station: { id: 'st-1', name: 'Test', address: 'A', city: 'C' },
  connector: { id: 'co-1', charger_id: 'ch-1', ocpp_connector_id: 1, label: 'A', type: 'Type2', current_type: 'AC', power_kw: 7.4, status: 'Charging', status_updated_at: 'x', tariff_id: 't' },
  ...extra,
});
const detail = (r: unknown) => sb('GET', `/rest/v1/charging_sessions?id=eq.${SESSION}`, [r], { headers: asUser });

describe('customer API: access control', () => {
  it('answers CORS preflight only for allowed origins', async () => {
    const ok = await SELF.fetch('https://ocpp.test/api/sessions', { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const bad = await SELF.fetch('https://ocpp.test/api/sessions', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('refuses state changes from other browser origins before touching the database', async () => {
    const r = await api('/api/sessions', { method: 'POST', origin: 'https://evil.example', body: {} });
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'Origin not allowed.', code: 'forbidden_origin' });
  });

  it('requires a signed-in customer for sessions and payments', async () => {
    for (const p of ['/api/sessions', `/api/sessions/${SESSION}`, '/api/payments']) {
      const r = await api(p, { auth: false });
      expect(r.status).toBe(401);
      expect(await r.json()).toMatchObject({ code: 'unauthenticated' });
    }
    const r = await api('/api/sessions', { method: 'POST', auth: false, body: {} });
    expect(r.status).toBe(401);
  });

  it('maps an expired token to 401 and hides unexpected database errors', async () => {
    sb('GET', `/rest/v1/charging_sessions?user_id=eq.${USER}`, { code: 'PGRST303', message: 'JWT expired' }, { status: 401 });
    expect((await api('/api/sessions')).status).toBe(401);
    sb('GET', `/rest/v1/payment_transactions?user_id=eq.${USER}`, { code: 'XX000', message: 'internal detail: relation secret_table' }, { status: 500 });
    const r = await api('/api/payments');
    expect(r.status).toBe(503);
    expect(JSON.stringify(await r.json())).not.toContain('secret_table');
  });

  it('reports the database being unreachable as 503, not as success', async () => {
    fetchMock.get(REGISTRY).intercept({ method: 'GET', path: (p) => p.startsWith('/rest/v1/payment_transactions') }).replyWithError(new Error('down'));
    const r = await api('/api/payments');
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ code: 'db_unavailable' });
  });
});

describe('customer API: catalog', () => {
  it('config offers only the DEMO method and passes the billing switch through', async () => {
    sb('POST', '/rest/v1/rpc/cf_public_config', { allowDemoOnLive: false, reservationFeePhp: '30.00', reservationMinutes: 15 });
    const r = await api('/api/config', { auth: false });
    const c = (await r.json()) as Record<string, unknown>;
    expect(c).toMatchObject({ backend: 'cloudflare', demoOnLive: false, ocppUrl: 'wss://ocpp.test/ocpp', reservation: { feePhp: 30, minutes: 15 } });
    expect(c.paymentProviders).toEqual([{ id: 'demo', name: 'DEMO payment (no real money)', short: 'DEMO', enabled: true, isDemo: true }]);
  });

  it('lists approved stations and never reports a disconnected charger as Available', async () => {
    sb('GET', '/rest/v1/stations?select=*,chargers(*),connectors(*),tariffs(*)&listing_status=eq.approved', [
      {
        id: 'st-1', owner_id: null, name: 'S', address: 'A', city: 'C', lat: 7, lng: 125, listing_status: 'approved', opening_hours: '24h',
        is_24h: true, access: 'public', amenities: [], deal: null, is_demo: false, source: 'ocpp', updated_at: 'x', photo_url: null,
        chargers: [{ id: 'ch-1', station_id: 'st-1', ocpp_identity: 'CP-1', is_simulated: false, connected: false, commissioned: true }],
        connectors: [{ id: 'co-1', charger_id: 'ch-1', ocpp_connector_id: 1, label: 'A', type: 'Type2', current_type: 'AC', power_kw: '7.4', status: 'Available', status_updated_at: 'x', tariff_id: 't-1' }],
        tariffs: [{ id: 't-1', price_per_kwh: '25.00', idle_fee_per_min: null, idle_grace_min: null, label: null }],
      },
    ], { headers: asUser });
    sb('POST', '/rest/v1/rpc/cf_test_stations', [{ id: 'st-cf-test-001', testOnly: true, isDemo: true }], { headers: asUser, body: withToken });
    const list = (await (await api('/api/stations')).json()) as Record<string, any>[];
    expect(list).toHaveLength(2);
    expect(list[0].connectors[0]).toMatchObject({ status: 'Offline', powerKw: 7.4 });
    expect(list[0].tariffs[0].pricePerKwh).toBe(25);
    expect(list[1]).toMatchObject({ id: 'st-cf-test-001', testOnly: true, isDemo: true });
  });
});

describe('customer API: charging lifecycle', () => {
  it('start: creates via the database as the customer, sends RemoteStart, then stop sends RemoteStop', async () => {
    const id = 'CP-API';
    mirrorOk(id);
    const c = await connect(id);

    sb('POST', '/rest/v1/rpc/cf_session_create', { created: true, sessionId: SESSION, state: 'starting', idTag: 'AXTAG0001', chargerIdentity: id, ocppConnectorId: 1 }, {
      headers: asUser,
      body: (b) => withToken(b) && b.p_connector_id === 'co-1' && b.p_limit_php === 100 && b.p_provider === 'demo' && b.p_idempotency_key === 'ik_test_0001' && !('price' in b) && !('p_price' in b),
    });
    detail(row('starting'));
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'ik_test_0001', pricePerKwh: 0.01 } });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ id: SESSION, state: 'starting', pricePerKwh: 25, limitPhp: 100, isDemoPayment: true });

    const start = await c.next();
    expect(start.slice(0, 1).concat(start.slice(2))).toEqual([2, 'RemoteStartTransaction', { connectorId: 1, idTag: 'AXTAG0001' }]);
    c.ws.send(JSON.stringify([3, start[1], { status: 'Accepted' }]));
    await settle();

    sb('POST', '/rest/v1/rpc/cf_session_stop', { action: 'stop', transactionId: 42, chargerIdentity: id }, { headers: asUser, body: (b) => withToken(b) && b.p_session_id === SESSION });
    detail(row('stopping', { ocpp_transaction_id: '42' }));
    const s = await api(`/api/sessions/${SESSION}/stop`, { method: 'POST' });
    expect(s.status).toBe(200);
    expect(await s.json()).toMatchObject({ state: 'stopping', ocppTransactionId: '42' });
    const stop = await c.next();
    expect([stop[0], stop[2], stop[3]]).toEqual([2, 'RemoteStopTransaction', { transactionId: 42 }]);
    c.ws.send(JSON.stringify([3, stop[1], { status: 'Accepted' }]));
    c.ws.close(1000);
    await settle();
  });

  it('start on an offline charger: fails the session and releases the hold, never reports a start', async () => {
    const id = 'CP-API-OFFLINE';
    sb('POST', '/rest/v1/rpc/cf_session_create', { created: true, sessionId: SESSION, state: 'starting', idTag: 'AXTAG0002', chargerIdentity: id, ocppConnectorId: 1 }, { headers: asUser });
    sb('POST', '/rest/v1/rpc/ocpp_worker_start_failed', { ok: true, failed: 1 }, { body: (b) => withToken(b) && b.p_identity === id && b.p_session_id === SESSION && b.p_error === 'Charger is offline' });
    detail(row('failed', { error: 'Charger is offline' }));
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'ik_test_0002' } });
    expect(await r.json()).toMatchObject({ state: 'failed', error: 'Charger is offline' });
  });

  it('a repeated request (same idempotency key) does not send a second RemoteStart', async () => {
    const id = 'CP-API-REPLAY';
    mirrorOk(id);
    const c = await connect(id);
    sb('POST', '/rest/v1/rpc/cf_session_create', { created: false, sessionId: SESSION, state: 'starting', idTag: 'AXTAG0003', chargerIdentity: id }, { headers: asUser });
    detail(row('starting'));
    expect((await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'ik_test_0003' } })).status).toBe(200);
    await settle();
    expect(c.inbox).toEqual([]);
    c.ws.close(1000);
    await settle();
  });

  it('passes the database refusal through with its status and message', async () => {
    sb('POST', '/rest/v1/rpc/cf_session_create', { code: '55000', message: 'connector is busy' }, { status: 400 });
    const r = await api('/api/sessions', { method: 'POST', body: { connectorId: 'co-1', limitPhp: 100, provider: 'demo', idempotencyKey: 'ik_test_0004' } });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'connector is busy', code: 'conflict' });
  });

  it("another customer's session: stop is refused as not found", async () => {
    sb('POST', '/rest/v1/rpc/cf_session_stop', { code: 'P0002', message: 'session not found' }, { status: 400, headers: asUser });
    const r = await api(`/api/sessions/${SESSION}/stop`, { method: 'POST' });
    expect(r.status).toBe(404);
  });

  it('validates input before calling the database', async () => {
    for (const body of [{ limitPhp: 100, idempotencyKey: 'ik_test_0005' }, { connectorId: 'co-1', limitPhp: 'x', idempotencyKey: 'ik_test_0005' }, { connectorId: 'co-1', limitPhp: 0.5, idempotencyKey: 'ik_test_0005' }, { connectorId: 'co-1', limitPhp: 1500.01, idempotencyKey: 'ik_test_0005' }, { connectorId: 'co-1', limitPhp: 100 }]) {
      expect((await api('/api/sessions', { method: 'POST', body })).status).toBe(400);
    }
    expect((await api('/api/sessions/not-a-uuid')).status).toBe(404);
  });

  it('stop while the charger is offline is queued and sent when it next talks', async () => {
    const id = 'CP-API-QUEUE';
    sb('POST', '/rest/v1/rpc/cf_session_stop', { action: 'stop', transactionId: 77, chargerIdentity: id }, { headers: asUser });
    detail(row('stopping', { ocpp_transaction_id: '77' }));
    expect((await api(`/api/sessions/${SESSION}/stop`, { method: 'POST' })).status).toBe(200);
    const stub = env.CHARGER.get(env.CHARGER.idFromName(id));
    expect(Object.values(await stub.pendingCalls())).toMatchObject([{ transactionId: 77 }]);

    mirrorOk(id);
    const c = await connect(id);
    c.ws.send(JSON.stringify([2, 'hb', 'Heartbeat', {}]));
    expect((await c.next())[0]).toBe(3);
    const stop = await c.next();
    expect([stop[0], stop[2], stop[3]]).toEqual([2, 'RemoteStopTransaction', { transactionId: 77 }]);
    const pending = Object.entries(await stub.pendingCalls());
    expect(pending.map(([k]) => k.split(':')[0])).toEqual(['call']);
    c.ws.send(JSON.stringify([3, stop[1], { status: 'Accepted' }]));
    c.ws.close(1000);
    await settle();
  });
});

describe('customer API: garage (migration 0011)', () => {
  const VEHICLE = '66666666-7777-4888-8999-aaaaaaaaaaaa';

  it('needs a signed-in driver and allows DELETE from the app origin', async () => {
    expect((await api('/api/vehicles', { auth: false })).status).toBe(401);
    const pre = await SELF.fetch('https://ocpp.test/api/vehicles/x', { method: 'OPTIONS', headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'DELETE' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('Access-Control-Allow-Methods')).toContain('DELETE');
  });

  it('lists, adds, selects and deletes through the invoker functions with the driver token only', async () => {
    const list = [{ id: VEHICLE, userId: USER, make: 'BYD', model: 'Dolphin', connectors: ['CCS2'], bodyType: 'hatch', isSelected: true }];
    sb('POST', '/rest/v1/rpc/cf_vehicles', list, { headers: asUser, body: (b) => Object.keys(b).length === 0 });
    expect(await (await api('/api/vehicles')).json()).toEqual(list);

    const input = { make: 'BYD', model: 'Dolphin', connectors: ['CCS2'], userId: 'someone-else', isSelected: false };
    sb('POST', '/rest/v1/rpc/cf_vehicle_add', list[0], { headers: asUser, body: (b) => JSON.stringify(b.p_vehicle) === JSON.stringify(input) && !('p_token' in b) });
    expect((await api('/api/vehicles', { method: 'POST', body: input })).status).toBe(200);

    sb('POST', '/rest/v1/rpc/cf_vehicle_update', list[0], { headers: asUser, body: (b) => b.p_vehicle_id === VEHICLE && (b.p_patch as { isSelected?: boolean }).isSelected === true });
    expect((await api(`/api/vehicles/${VEHICLE}`, { method: 'PATCH', body: { isSelected: true } })).status).toBe(200);

    sb('POST', '/rest/v1/rpc/cf_vehicle_delete', { ok: true }, { headers: asUser, body: (b) => b.p_vehicle_id === VEHICLE });
    expect(await (await api(`/api/vehicles/${VEHICLE}`, { method: 'DELETE' })).json()).toEqual({ ok: true });
  });

  it('maps SQL refusals and rejects bad ids and oversized bodies before the database', async () => {
    sb('POST', '/rest/v1/rpc/cf_vehicle_add', { code: '55000', message: 'Vehicle limit reached' }, { status: 400, headers: asUser });
    const full = await api('/api/vehicles', { method: 'POST', body: { make: 'X', model: 'Y', connectors: ['CCS2'] } });
    expect(full.status).toBe(409);
    sb('POST', '/rest/v1/rpc/cf_vehicle_delete', { code: 'P0002', message: 'Vehicle not found' }, { status: 400, headers: asUser });
    expect((await api(`/api/vehicles/${VEHICLE}`, { method: 'DELETE' })).status).toBe(404);
    expect((await api('/api/vehicles/not-a-uuid', { method: 'DELETE' })).status).toBe(404);
    expect((await api('/api/vehicles', { method: 'POST', body: { make: 'x'.repeat(5000) } })).status).toBe(413);
  });
});

describe('customer API: notification inbox (migration 0017)', () => {
  const N1 = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';

  it('needs a signed-in user', async () => {
    expect((await api('/api/notifications', { auth: false })).status).toBe(401);
    expect((await api('/api/notifications/read', { method: 'POST', body: {}, auth: false })).status).toBe(401);
  });

  it('lists, marks read and sets the email preference with the user token only', async () => {
    const inbox = { items: [], unread: 0, email: true };
    sb('POST', '/rest/v1/rpc/cf_notifications', inbox, { headers: asUser, body: (b) => Object.keys(b).length === 0 });
    expect(await (await api('/api/notifications')).json()).toEqual(inbox);

    sb('POST', '/rest/v1/rpc/cf_notifications_read', { marked: 1 }, { headers: asUser, body: (b) => JSON.stringify(b.p_ids) === JSON.stringify([N1]) && !('p_token' in b) });
    expect(await (await api('/api/notifications/read', { method: 'POST', body: { ids: [N1] } })).json()).toEqual({ marked: 1 });
    sb('POST', '/rest/v1/rpc/cf_notifications_read', { marked: 3 }, { headers: asUser, body: (b) => b.p_ids === null });
    expect(await (await api('/api/notifications/read', { method: 'POST', body: {} })).json()).toEqual({ marked: 3 });

    sb('POST', '/rest/v1/rpc/cf_notification_prefs_set', { email: false }, { headers: asUser, body: (b) => b.p_email === false });
    expect(await (await api('/api/notifications/preferences', { method: 'POST', body: { email: false } })).json()).toEqual({ email: false });
  });

  it('refuses bad input before any database call', async () => {
    expect((await api('/api/notifications/read', { method: 'POST', body: { ids: ['not-a-uuid'] } })).status).toBe(400);
    expect((await api('/api/notifications/read', { method: 'POST', body: { ids: Array(101).fill(N1) } })).status).toBe(400);
    expect((await api('/api/notifications/preferences', { method: 'POST', body: { email: 'yes' } })).status).toBe(400);
  });
});

describe('customer API: account deletion request (0018)', () => {
  it('needs sign-in, validates, and passes the action with the user token only', async () => {
    expect((await api('/api/account/deletion', { auth: false })).status).toBe(401);
    expect((await api('/api/account/deletion', { method: 'POST', body: { action: 'complete' } })).status).toBe(400);
    sb('POST', '/rest/v1/rpc/cf_account_deletion', { status: 'requested', blockers: [] }, { headers: asUser, body: (b) => b.p_action === 'request' && b.p_reason === 'bye' && !('p_token' in b) });
    expect(await (await api('/api/account/deletion', { method: 'POST', body: { action: 'request', reason: 'bye' } })).json()).toEqual({ status: 'requested', blockers: [] });
    sb('POST', '/rest/v1/rpc/cf_account_deletion', { status: 'none', blockers: [] }, { headers: asUser, body: (b) => b.p_action === 'status' });
    expect((await api('/api/account/deletion')).status).toBe(200);
  });
});

describe('customer API: profile (0020)', () => {
  it('normalises PH mobile numbers before SQL and refuses others', async () => {
    expect((await api('/api/profile', { auth: false })).status).toBe(401);
    expect((await api('/api/profile', { method: 'PATCH', body: { mobile: '+1 415 555 0100' } })).status).toBe(400);
    expect((await api('/api/profile', { method: 'PATCH', body: { fullName: 'A' } })).status).toBe(400);
    sb('POST', '/rest/v1/rpc/cf_profile_update', { fullName: 'Ana', mobile: '+639171234567' }, { headers: asUser, body: (b) => b.p_mobile === '+639171234567' && b.p_full_name === 'Ana' });
    expect((await api('/api/profile', { method: 'PATCH', body: { fullName: ' Ana ', mobile: '0917 123 4567' } })).status).toBe(200);
    sb('POST', '/rest/v1/rpc/cf_profile_update', { fullName: 'Ana', mobile: null }, { headers: asUser, body: (b) => b.p_mobile === '' && b.p_full_name === null });
    expect((await api('/api/profile', { method: 'PATCH', body: { mobile: '' } })).status).toBe(200);
  });
});
