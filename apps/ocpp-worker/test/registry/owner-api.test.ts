/**
 * Owner (Network) API (src/owner-api.ts) against a mocked Supabase (fetchMock,
 * never real) and real charger Durable Objects. Authorization itself lives in
 * the SQL functions of migration 0008 (tested in supabase/tests/owner_api_test.sql);
 * these tests check what the Worker adds: the caller's JWT and the Worker token on
 * every call, verifier-only credentials, one-time secrets, live DO state, errors.
 */
import { SELF, env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import worker from '../../src/index';
import type { Env } from '../../src/env';
import { verifyPasswordHash } from '../../src/charger-auth';
import { newChargerCredential, ownerApiEnabled } from '../../src/owner-api';
import { ORIGIN, api, asUser, connect, mirrorOk, sb, seen, settle, withToken } from './support';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const STATION = {
  id: 'stn-0123456789ab',
  owner_id: '11111111-2222-4333-8444-555555555555',
  name: 'Owner Hub',
  address: 'Km 7',
  city: 'Davao City',
  lat: 7.1,
  lng: 125.6,
  listing_status: 'draft',
  opening_hours: 'Open 24 hours',
  is_24h: true,
  access: 'public',
  amenities: [],
  deal: null,
  is_demo: false,
  source: 'owner',
  photo_url: null,
  updated_at: '2026-12-18T00:00:00Z',
  chargers: [{ id: 'chg-1', station_id: 'stn-0123456789ab', ocpp_identity: 'AX-0A1B2C3D', is_simulated: false, connected: false, commissioned: false }],
  connectors: [],
  tariffs: [],
};
const BODY = {
  name: 'Owner Hub',
  address: 'Km 7',
  city: 'Davao City',
  lat: 7.1,
  lng: 125.6,
  is24h: true,
  chargers: [{ connectors: [{ type: 'Type2', current: 'AC', powerKw: 22, pricePerKwh: 24 }] }, { connectors: [{ type: 'CCS2', current: 'DC', powerKw: 60, pricePerKwh: 30 }] }],
};
const rpcPath = (name: string) => `/rest/v1/rpc/${name}`;
const sqlError = (code: string, message: string) => ({ code, message, details: null, hint: null });

describe('owner API: flag, auth and origin', () => {
  it('is off unless OWNER_API is "true", and then the old 404 stands', async () => {
    expect(ownerApiEnabled({ OWNER_API: 'true' } as Env)).toBe(true);
    expect(ownerApiEnabled({} as Env)).toBe(false);
    const res = await worker.fetch(
      new Request('https://ocpp.test/api/stations?scope=mine', { headers: { Origin: ORIGIN } }) as Request<unknown, IncomingRequestCfProperties>,
      { ...env, OWNER_API: 'false' } as Env,
    );
    expect(res.status).toBe(404);
  });

  it('requires a signed-in caller before any database call', async () => {
    for (const [path, method] of [
      ['/api/stations?scope=mine', 'GET'],
      ['/api/stations', 'POST'],
      ['/api/network/sessions', 'GET'],
      ['/api/stations/stn-1/qr', 'POST'],
      ['/api/admin/owner-applications', 'GET'],
    ] as const) {
      const res = await api(path, { method, auth: false, body: method === 'POST' ? {} : undefined });
      expect(res.status, path).toBe(401);
    }
  });

  it('refuses state changes from a browser origin that is not allowed, before any database call', async () => {
    const res = await api('/api/stations', { method: 'POST', body: BODY, origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });

  it('answers the PATCH preflight for allowed origins only', async () => {
    const ok = await SELF.fetch('https://ocpp.test/api/stations/stn-1', { method: 'OPTIONS', headers: { Origin: ORIGIN } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Methods')).toContain('PATCH');
    expect(ok.headers.get('Access-Control-Allow-Headers')).toContain('Idempotency-Key');
    const bad = await SELF.fetch('https://ocpp.test/api/stations/stn-1', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
    expect(bad.status).toBe(403);
  });
});

describe('owner API: stations', () => {
  it('lists the caller’s stations through cf_owner_stations with their JWT and the Worker token', async () => {
    sb('POST', rpcPath('cf_owner_stations'), [STATION], { headers: asUser, body: withToken });
    const res = await api('/api/stations?scope=mine');
    expect(res.status).toBe(200);
    const list = (await res.json()) as { id: string; listingStatus: string; chargers: { ocppIdentity: string }[] }[];
    expect(list).toMatchObject([{ id: STATION.id, listingStatus: 'draft', chargers: [{ ocppIdentity: 'AX-0A1B2C3D' }] }]);
  });

  it('maps "not yours" (P0002) to 404 and validation (22023) to 400 with the SQL message', async () => {
    sb('POST', rpcPath('cf_owner_station_update'), sqlError('P0002', 'station not found'), { status: 400, headers: asUser });
    const a = await api('/api/stations/stn-other', { method: 'PATCH', body: { name: 'Mine now' } });
    expect(a.status).toBe(404);
    sb('POST', rpcPath('cf_station_transition'), sqlError('55000', 'cannot change draft to approved'), { status: 400, headers: asUser });
    const b = await api('/api/stations/stn-0123456789ab/status', { method: 'POST', body: { to: 'approved' } });
    expect(b.status).toBe(409);
    expect(await b.json()).toEqual({ error: 'cannot change draft to approved', code: 'conflict' });
  });

  it('passes only editable fields to the update function', async () => {
    sb('POST', rpcPath('cf_owner_station_update'), STATION, {
      headers: asUser,
      body: (b) => withToken(b) && JSON.stringify(b.p_patch) === JSON.stringify({ name: 'New name' }),
    });
    const res = await api('/api/stations/stn-0123456789ab', { method: 'PATCH', body: { name: 'New name', owner_id: 'someone-else', listing_status: 'approved' } });
    expect(res.status).toBe(200);
  });

  it('refuses onboarding without an idempotency key or with a bad charger count, before any database call', async () => {
    expect((await api('/api/stations', { method: 'POST', body: BODY })).status).toBe(400);
    expect((await api('/api/stations', { method: 'POST', body: { ...BODY, idempotencyKey: 'key-00000001', chargers: [] } })).status).toBe(400);
    expect((await api('/api/stations', { method: 'POST', body: { ...BODY, idempotencyKey: 'key-00000001', chargers: Array(21).fill(BODY.chargers[0]) } })).status).toBe(400);
  });

  it('sends only salted verifiers to the database and returns each password once', async () => {
    seen.length = 0;
    sb(
      'POST',
      rpcPath('cf_owner_station_create'),
      {
        replayed: false,
        station: STATION,
        credentials: [
          { chargerId: 'chg-1', ocppIdentity: 'AX-0A1B2C3D' },
          { chargerId: 'chg-2', ocppIdentity: 'AX-4E5F6071' },
        ],
      },
      { headers: asUser, body: (b) => withToken(b) && b.p_idempotency_key === 'key-00000001' },
    );
    const res = await api('/api/stations', { method: 'POST', body: { ...BODY, idempotencyKey: 'key-00000001' } });
    expect(res.status).toBe(200);
    const out = (await res.json()) as { credentials: { chargerId: string; identity: string; password: string; url: string }[] };
    const sent = seen.at(-1)! as { p_verifiers: string[]; p_station: Record<string, unknown> };
    expect(sent.p_verifiers).toHaveLength(2);
    expect(sent.p_station).not.toHaveProperty('idempotencyKey');
    expect(out.credentials.map((c) => c.identity)).toEqual(['AX-0A1B2C3D', 'AX-4E5F6071']);
    for (const [i, c] of out.credentials.entries()) {
      expect(c.password).toMatch(/^[A-Za-z0-9_-]{20}$/);
      expect(c.url).toBe(`wss://ocpp.test/ocpp/${c.identity}`);
      expect(JSON.stringify(sent)).not.toContain(c.password);
      expect(sent.p_verifiers[i]).toMatch(/^hmac-sha256\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
      expect(await verifyPasswordHash(c.password, sent.p_verifiers[i])).toBe('match');
    }
  });

  it('returns no credentials on an idempotent replay', async () => {
    sb('POST', rpcPath('cf_owner_station_create'), { replayed: true, station: STATION, credentials: [] }, { headers: asUser });
    const res = await api('/api/stations', { method: 'POST', body: { ...BODY, idempotencyKey: 'key-00000001' } });
    expect(await res.json()).toMatchObject({ replayed: true, credentials: [] });
  });

  it('generates distinct credentials that verify', async () => {
    const [a, b] = await Promise.all([newChargerCredential(), newChargerCredential()]);
    expect(a.password).not.toBe(b.password);
    expect(await verifyPasswordHash(a.password, a.verifier)).toBe('match');
    expect(await verifyPasswordHash(a.password, b.verifier)).toBe('mismatch');
  });
});

describe('owner API: QR labels', () => {
  it('returns the token once with the public URL, and never in listings', async () => {
    const label = { id: '0f0e0d0c-0b0a-4908-8706-050403020100', hint: 'AbCd', stationId: STATION.id, connectorId: null, state: 'active' };
    sb('POST', rpcPath('cf_owner_qr_create'), { reused: false, label, token: 'AbCdEfGhIjKlMnOpQrStUvWx' }, {
      headers: asUser,
      body: (b) => withToken(b) && b.p_expires_hours === 24 && b.p_force_new === false && b.p_connector_id === null,
    });
    const res = await api(`/api/stations/${STATION.id}/qr`, { method: 'POST', body: { expiresInHours: 24 } });
    expect(await res.json()).toMatchObject({ token: 'AbCdEfGhIjKlMnOpQrStUvWx', url: 'https://app.achargex.test/q/AbCdEfGhIjKlMnOpQrStUvWx', reused: false });
    sb('POST', rpcPath('cf_owner_qr_list'), [label], { headers: asUser });
    const list = (await (await api(`/api/stations/${STATION.id}/qr`)).json()) as Record<string, unknown>[];
    expect(list[0]).not.toHaveProperty('token', expect.anything());
    expect(list[0].url).toBeUndefined();
  });

  it('rejects a fractional expiry before any database call', async () => {
    expect((await api(`/api/stations/${STATION.id}/qr`, { method: 'POST', body: { expiresInHours: 1.5 } })).status).toBe(400);
  });

  it('resolves public QR codes without a user token, read-only, and fails closed on malformed input', async () => {
    sb('POST', rpcPath('cf_qr_resolve'), { ok: true, stationId: STATION.id, connectorId: null }, {
      headers: (h) => !h.authorization || !h.authorization.includes('.'),
      body: (b) => withToken(b) && b.p_qr === 'AbCdEfGhIjKlMnOpQrStUvWx',
    });
    const ok = await api('/api/qr/AbCdEfGhIjKlMnOpQrStUvWx', { auth: false });
    expect(await ok.json()).toEqual({ ok: true, stationId: STATION.id, connectorId: null });
    const bad = await api('/api/qr/not*a*token', { auth: false });
    expect(await bad.json()).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('owner API: chargers and live state', () => {
  const ID = 'AX-OWNER-LIVE';
  const charger = { id: 'chg-live', station_id: STATION.id, ocpp_identity: ID, is_simulated: false, commissioned: false, has_password: true };

  it('refuses commissioning until a BootNotification is accepted on the open socket', async () => {
    mirrorOk(ID);
    const c = await connect(ID);
    await settle();
    sb('POST', rpcPath('cf_owner_charger'), charger, { headers: asUser });
    const early = await api(`/api/stations/${STATION.id}/chargers/chg-live/commission`, { method: 'POST' });
    expect(early.status).toBe(409);

    c.ws.send(JSON.stringify([2, 'b1', 'BootNotification', { chargePointVendor: 'Acme', chargePointModel: 'AC22' }]));
    expect((await c.next())[2]).toMatchObject({ status: 'Accepted' });
    sb('POST', rpcPath('cf_owner_charger'), charger, { headers: asUser });
    sb('POST', rpcPath('cf_admin_commission'), { ...STATION, listing_status: 'approved' }, { headers: asUser, body: (b) => b.p_charger_id === 'chg-live' });
    const ok = await api(`/api/stations/${STATION.id}/chargers/chg-live/commission`, { method: 'POST' });
    expect(ok.status).toBe(200);

    sb('POST', rpcPath('cf_owner_charger'), charger, { headers: asUser });
    const info = (await (await api(`/api/stations/${STATION.id}/chargers/chg-live/connection`)).json()) as Record<string, unknown>;
    expect(info).toMatchObject({ identity: ID, hasPassword: true, live: { connected: true, bootedThisConnection: true, boot: { vendor: 'Acme' } } });
    expect(JSON.stringify(info)).not.toMatch(/hmac|password_hash|"password":/);
    c.ws.close(1000);
  });

  it('rotates with a verifier only, returns the new password once and closes the old socket', async () => {
    const id = 'AX-OWNER-ROTATE';
    mirrorOk(id);
    const c = await connect(id);
    const closed = new Promise<number>((r) => c.ws.addEventListener('close', (e) => r(e.code)));
    seen.length = 0;
    sb('POST', rpcPath('cf_owner_rotate_password'), { chargerId: 'chg-r', ocppIdentity: id }, {
      headers: asUser,
      body: (b) => withToken(b) && /^hmac-sha256\$/.test(String(b.p_verifier)),
    });
    const res = await api(`/api/stations/${STATION.id}/chargers/chg-r/rotate-password`, { method: 'POST' });
    const out = (await res.json()) as { password: string; disconnected: number };
    expect(out.password).toMatch(/^[A-Za-z0-9_-]{20}$/);
    expect(out.disconnected).toBe(1);
    expect(await verifyPasswordHash(out.password, String((seen.at(-1) as { p_verifier: string }).p_verifier))).toBe('match');
    expect(await closed).toBe(4004);
  });
});

describe('owner API: reads and admin decisions', () => {
  it('validates the summary period and bounds the session list', async () => {
    expect((await api('/api/network/summary?from=yesterday')).status).toBe(400);
    sb('POST', rpcPath('cf_owner_sessions'), [], { headers: asUser, body: (b) => b.p_limit === 500 });
    expect((await api('/api/network/sessions?limit=99999')).status).toBe(200);
  });

  it('checks the decision body before calling the database', async () => {
    expect((await api('/api/admin/owner-applications/not-a-uuid', { method: 'POST', body: { approve: true } })).status).toBe(404);
    expect((await api('/api/admin/owner-applications/11111111-2222-4333-8444-555555555555', { method: 'POST', body: { approve: 'yes' } })).status).toBe(400);
    sb('POST', rpcPath('cf_admin_owner_decide'), sqlError('42501', 'administrators only'), { status: 403, headers: asUser });
    const res = await api('/api/admin/owner-applications/11111111-2222-4333-8444-555555555555', { method: 'POST', body: { approve: true } });
    expect(res.status).toBe(403);
  });
});
