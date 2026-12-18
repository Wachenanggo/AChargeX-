/**
 * Customer charging API (src/customer-api.ts) against a mocked Supabase
 * (fetchMock, never real) and real Durable Objects with dev-mode chargers.
 */
import { SELF, env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

const REGISTRY = 'https://registry.test';
const ORIGIN = 'http://localhost:5173';
const USER = '11111111-2222-4333-8444-555555555555';
const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

const b64url = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** Shape of a Supabase access token. The signature is not checked here: PostgREST (mocked) does that. */
const JWT = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: USER, role: 'authenticated' })}.c2lnbmF0dXJl`;

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

type Check = { headers?: (h: Record<string, string>) => boolean; body?: (b: Record<string, unknown>) => boolean };
const seen: Record<string, unknown>[] = [];

/** Same pathname, and every query parameter in `want` present with the same value (the mock layer sorts them). */
function pathMatches(actual: string, want: string): boolean {
  const a = new URL(actual, REGISTRY);
  const w = new URL(want, REGISTRY);
  return a.pathname === w.pathname && [...w.searchParams].every(([k, v]) => a.searchParams.get(k) === v);
}

/** One PostgREST call, matched by pathMatches. */
function sb(method: string, path: string, reply: unknown, opts: Check & { status?: number; persist?: boolean } = {}) {
  const scope = fetchMock
    .get(REGISTRY)
    .intercept({
      method,
      path: (p) => pathMatches(p, path),
      headers: (h) => h.apikey === env.SUPABASE_PUBLISHABLE_KEY && (!opts.headers || opts.headers(h)),
      ...(method === 'POST'
        ? {
            body: (raw: string) => {
              const b = JSON.parse(raw) as Record<string, unknown>;
              const hit = !opts.body || opts.body(b);
              if (hit) seen.push(b);
              return hit;
            },
          }
        : {}),
    })
    .reply(opts.status ?? 200, JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
  if (opts.persist) scope.persist();
}

const asUser = (h: Record<string, string>) => h.authorization === `Bearer ${JWT}`;
const withToken = (b: Record<string, unknown>) => b.p_token === env.OCPP_LOOKUP_TOKEN;

const mirrorOk = (identity: string) => {
  for (const k of ['connected', 'boot', 'heartbeat', 'status', 'disconnected']) {
    sb('POST', '/rest/v1/rpc/ocpp_worker_call', { ok: true }, { persist: true, body: (b) => b.p_identity === identity && b.p_kind === k });
  }
};

function api(path: string, init: { method?: string; body?: unknown; auth?: boolean; origin?: string } = {}) {
  const headers: Record<string, string> = { Origin: init.origin ?? ORIGIN };
  if (init.auth !== false) headers.Authorization = `Bearer ${JWT}`;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  return SELF.fetch(`https://ocpp.test${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

type Frame = unknown[];
async function connect(identity: string) {
  const res = await SELF.fetch(`https://ocpp.test/ocpp/${identity}`, { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'ocpp1.6' } });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const inbox: Frame[] = [];
  const waiters: ((f: Frame) => void)[] = [];
  ws.addEventListener('message', (e) => {
    const f = JSON.parse(e.data as string) as Frame;
    const w = waiters.shift();
    if (w) w(f);
    else inbox.push(f);
  });
  ws.accept();
  const next = () =>
    new Promise<Frame>((resolve, reject) => {
      const f = inbox.shift();
      if (f) return resolve(f);
      const t = setTimeout(() => reject(new Error('timed out waiting for a frame')), 3000);
      waiters.push((x) => {
        clearTimeout(t);
        resolve(x);
      });
    });
  return { ws, next, inbox };
}
const settle = () => new Promise((r) => setTimeout(r, 60));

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
    sb('POST', '/rest/v1/rpc/cf_public_config', { allowDemoOnLive: false });
    const r = await api('/api/config', { auth: false });
    const c = (await r.json()) as Record<string, unknown>;
    expect(c).toMatchObject({ backend: 'cloudflare', demoOnLive: false, ocppUrl: 'wss://ocpp.test/ocpp' });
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
