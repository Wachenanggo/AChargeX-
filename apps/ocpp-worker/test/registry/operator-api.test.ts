/**
 * Operator console API (src/operator-api.ts) against a mocked Supabase (fetchMock,
 * never real) and real charger Durable Objects. Roles and validation are SQL
 * (supabase/tests/control_test.sql); these tests check ordering and honesty:
 * the row exists before anything is sent, only the charger's answer is success,
 * offline and dispatch failures are recorded as such, reads catch up with the DO.
 */
import { env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import worker from '../../src/index';
import type { Env } from '../../src/env';
import { controlApiEnabled } from '../../src/operator-api';
import { ORIGIN, api, asUser, connect, mirrorOk, sb, settle, withToken } from './support';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const rpcPath = (name: string) => `/rest/v1/rpc/${name}`;
const sqlError = (code: string, message: string) => ({ code, message, details: null, hint: null });
const row = (id: string, identity: string, command: string, params: Record<string, unknown>, status = 'pending', created = true) => ({
  id,
  chargerIdentity: identity,
  command,
  params,
  status,
  detail: null,
  issuedAt: '2026-12-18T00:00:00Z',
  completedAt: null,
  requestedRole: 'admin',
  created,
});
/** Worker-token-only result write-back (no user JWT), as the DO and the API send it. */
const resultCall = (id: string, status: string, reply: unknown) =>
  sb('POST', rpcPath('ocpp_worker_command_result'), reply, {
    headers: (h) => !String(h.authorization ?? '').includes('.'),
    body: (b) => withToken(b) && b.p_command_id === id && b.p_status === status,
  });

describe('control API: flag and auth', () => {
  it('is off unless CONTROL_API is "true"', async () => {
    expect(controlApiEnabled({ CONTROL_API: 'true' } as Env)).toBe(true);
    expect(controlApiEnabled({} as Env)).toBe(false);
    const res = await worker.fetch(
      new Request('https://ocpp.test/api/control/overview', { headers: { Origin: ORIGIN } }) as Request<unknown, IncomingRequestCfProperties>,
      { ...env, CONTROL_API: 'false' } as Env,
    );
    expect(res.status).toBe(404);
  });

  it('needs a signed-in caller, and maps the SQL role refusal to 403', async () => {
    expect((await api('/api/control/overview', { auth: false })).status).toBe(401);
    sb('POST', rpcPath('cf_control_payments'), sqlError('42501', 'administrators only'), { status: 403, headers: asUser, body: withToken });
    const res = await api('/api/control/payments');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'administrators only', code: 'forbidden' });
  });
});

describe('control API: remote commands', () => {
  it('writes the row first, sends the CALL with the same id, and reports Accepted only after the charger answers', async () => {
    const ID = 'CP-CTL-RESET';
    const CMD = '5a1e0000-0000-4000-8000-000000000001';
    mirrorOk(ID);
    const c = await connect(ID);
    await settle();
    sb('POST', rpcPath('cf_control_command_create'), row(CMD, ID, 'reset', { kind: 'hard' }), {
      headers: asUser,
      body: (b) => withToken(b) && b.p_command_id === CMD && b.p_identity === ID && b.p_command === 'reset',
    });
    const res = await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'reset', params: { kind: 'hard' } } });
    expect(await res.json()).toMatchObject({ id: CMD, status: 'pending' });
    expect(await c.next()).toEqual([2, CMD, 'Reset', { type: 'Hard' }]);

    resultCall(CMD, 'Accepted', { ...row(CMD, ID, 'reset', { kind: 'hard' }, 'Accepted'), detail: { charger: 'Accepted' } });
    c.ws.send(JSON.stringify([3, CMD, { status: 'Accepted' }]));
    await settle();
    await settle();
    c.ws.close(1000);
  });

  it('copies a final DO answer into Supabase when a read finds the database still pending', async () => {
    const ID = 'CP-CTL-READ';
    const CMD = '5a1e0000-0000-4000-8000-000000000002';
    mirrorOk(ID);
    const c = await connect(ID);
    await settle();
    sb('POST', rpcPath('cf_control_command_create'), row(CMD, ID, 'getConfig', {}), { headers: asUser });
    await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'getConfig' } });
    expect((await c.next())[2]).toBe('GetConfiguration');
    // The DO's own write-back fails (database briefly down) ...
    sb('POST', rpcPath('ocpp_worker_command_result'), sqlError('XX000', 'down'), { status: 503, body: (b) => b.p_command_id === CMD });
    c.ws.send(JSON.stringify([3, CMD, { configurationKey: [{ key: 'HeartbeatInterval', readonly: false, value: '60' }] }]));
    await settle();
    // ... so the next read reconciles from the DO.
    sb('POST', rpcPath('cf_control_command'), row(CMD, ID, 'getConfig', {}, 'pending', false), { headers: asUser, body: (b) => b.p_command_id === CMD });
    resultCall(CMD, 'Accepted', row(CMD, ID, 'getConfig', {}, 'Accepted'));
    const read = await api(`/api/control/commands/${CMD}`);
    expect(await read.json()).toMatchObject({ id: CMD, status: 'Accepted' });
    c.ws.close(1000);
  });

  it('records offline when the charger has no socket, and never queues the command', async () => {
    const ID = 'CP-CTL-OFFLINE';
    const CMD = '5a1e0000-0000-4000-8000-000000000003';
    sb('POST', rpcPath('cf_control_command_create'), row(CMD, ID, 'unlock', { connectorId: 1 }), { headers: asUser });
    resultCall(CMD, 'offline', row(CMD, ID, 'unlock', { connectorId: 1 }, 'offline'));
    const res = await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'unlock', params: { connectorId: 1 } } });
    expect(await res.json()).toMatchObject({ status: 'offline' });
  });

  it('records dispatch_failed when the DO refuses the parameters, and sends nothing', async () => {
    const ID = 'CP-CTL-BADPARAMS';
    const CMD = '5a1e0000-0000-4000-8000-000000000004';
    mirrorOk(ID);
    const c = await connect(ID);
    await settle();
    sb('POST', rpcPath('cf_control_command_create'), row(CMD, ID, 'unlock', { connectorId: 0 }), { headers: asUser });
    resultCall(CMD, 'dispatch_failed', row(CMD, ID, 'unlock', { connectorId: 0 }, 'dispatch_failed'));
    const res = await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'unlock', params: { connectorId: 0 } } });
    expect(await res.json()).toMatchObject({ status: 'dispatch_failed' });
    expect(c.inbox).toEqual([]);
    c.ws.close(1000);
  });

  it('returns an existing command on a repeated id without sending it again', async () => {
    const ID = 'CP-CTL-DUP';
    const CMD = '5a1e0000-0000-4000-8000-000000000005';
    sb('POST', rpcPath('cf_control_command_create'), row(CMD, ID, 'getConfig', {}, 'timeout', false), { headers: asUser });
    const res = await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'getConfig' } });
    expect(await res.json()).toMatchObject({ id: CMD, status: 'timeout' });
  });

  it('stops a session through cf_session_stop and RemoteStop, leaving the row to be settled by the session', async () => {
    const ID = 'CP-CTL-STOP';
    const CMD = '5a1e0000-0000-4000-8000-000000000006';
    const SESSION = '5e550000-0000-4000-8000-000000000001';
    mirrorOk(ID);
    const c = await connect(ID);
    await settle();
    sb('POST', rpcPath('cf_control_command_create'), row(CMD, ID, 'stopSession', { sessionId: SESSION }), { headers: asUser });
    sb('POST', rpcPath('cf_session_stop'), { action: 'stop', transactionId: 4242, chargerIdentity: ID }, { headers: asUser, body: (b) => withToken(b) && b.p_session_id === SESSION });
    resultCall(CMD, 'Accepted', { ...row(CMD, ID, 'stopSession', { sessionId: SESSION }), detail: { dispatched: true } });
    const res = await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'stopSession', params: { sessionId: SESSION } } });
    expect(await res.json()).toMatchObject({ status: 'pending', detail: { dispatched: true }, queued: false });
    const call = await c.next();
    expect(call.slice(2)).toEqual(['RemoteStopTransaction', { transactionId: 4242 }]);
    c.ws.close(1000);
  });

  it('records an error when the session cannot be stopped, and sends nothing', async () => {
    const ID = 'CP-CTL-STOP2';
    const CMD = '5a1e0000-0000-4000-8000-000000000007';
    const SESSION = '5e550000-0000-4000-8000-000000000002';
    sb('POST', rpcPath('cf_control_command_create'), row(CMD, ID, 'stopSession', { sessionId: SESSION }), { headers: asUser });
    sb('POST', rpcPath('cf_session_stop'), sqlError('55000', 'session is completed'), { status: 400, headers: asUser });
    resultCall(CMD, 'error', row(CMD, ID, 'stopSession', { sessionId: SESSION }, 'error'));
    const res = await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'stopSession', params: { sessionId: SESSION } } });
    expect(res.status).toBe(409);
  });
});

describe('control API: reads', () => {
  it('shows charger detail with live DO state and never Available for an offline charger', async () => {
    const ID = 'CP-CTL-DETAIL';
    sb('POST', rpcPath('cf_control_charger'), {
      charger: { id: 'chg-d', station_id: 'stn-1', ocpp_identity: ID, ocpp_version: '1.6', is_simulated: false, connected: true, commissioned: true },
      station: { id: 'stn-1', name: 'Hub', city: 'Davao City', listing_status: 'approved' },
      connectors: [{ id: 'con-d1', charger_id: 'chg-d', ocpp_connector_id: 1, label: 'D-1', type: 'Type2', current_type: 'AC', power_kw: 22, status: 'Available', status_updated_at: 'x' }],
      sessions: [],
      commands: [],
    }, { headers: asUser, body: (b) => b.p_identity === ID });
    const d = (await (await api(`/api/control/chargers/${ID}`)).json()) as { charger: { connected: boolean }; live: { connected: boolean }; connectors: { status: string }[] };
    // The registry row still says connected, but the DO has no socket: offline wins.
    expect(d.charger.connected).toBe(false);
    expect(d.live.connected).toBe(false);
    expect(d.connectors[0].status).toBe('Offline');
  });

  it('maps alerts and audit entries and bounds identities in paths', async () => {
    sb('POST', rpcPath('cf_control_alerts'), [{ id: 'a1', at: 'x', severity: 'warning', charger_identity: 'CP-1', station_id: null, message: 'm', acknowledged: false, acknowledged_at: null }], { headers: asUser });
    expect(await (await api('/api/control/alerts')).json()).toEqual([{ id: 'a1', at: 'x', severity: 'warning', chargerIdentity: 'CP-1', message: 'm', acknowledged: false }]);
    sb('POST', rpcPath('cf_control_audit'), [{ id: 'l1', at: 'x', actor_id: 'u', actor_role: 'admin', action: 'command.reset', target: 'CP-1', detail: null }], { headers: asUser });
    expect(await (await api('/api/control/audit')).json()).toEqual([{ id: 'l1', at: 'x', actorId: 'u', actorRole: 'admin', action: 'command.reset', target: 'CP-1' }]);
    expect((await api('/api/control/chargers/bad%20id%3Cscript%3E')).status).toBe(404);
    expect((await api('/api/control/alerts/not-a-uuid/ack', { method: 'POST' })).status).toBe(404);
  });
});

describe('control API: card blocking', () => {
  const post = (body: unknown) => api('/api/control/id-tags/block', { method: 'POST', body });
  it('validates before calling SQL, and passes the admin block through', async () => {
    expect((await post({ tag: '04<x>', blocked: true, reason: 'reported stolen' })).status).toBe(400);
    expect((await post({ tag: '04AD0001', blocked: 'yes', reason: 'reported stolen' })).status).toBe(400);
    expect((await post({ tag: '04AD0001', blocked: true, reason: 'x' })).status).toBe(400);
    sb('POST', rpcPath('cf_admin_id_tag_block'), { id: 'c1', cardEnding: '0001', status: 'blocked', adminBlocked: true }, {
      headers: asUser,
      body: (b) => withToken(b) && b.p_tag === '04:AD:00:01' && b.p_blocked === true && b.p_reason === 'reported stolen',
    });
    const r = await post({ tag: '04:AD:00:01', blocked: true, reason: ' reported stolen ' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ id: 'c1', cardEnding: '0001', status: 'blocked', adminBlocked: true });
  });
  it('maps the SQL refusals', async () => {
    sb('POST', rpcPath('cf_admin_id_tag_block'), sqlError('42501', 'administrators only'), { headers: asUser, status: 403 });
    expect((await post({ tag: '04AD0001', blocked: true, reason: 'reported stolen' })).status).toBe(403);
    sb('POST', rpcPath('cf_admin_id_tag_block'), sqlError('P0002', 'card not found'), { headers: asUser, status: 404 });
    expect((await post({ tag: 'FFFF9999', blocked: true, reason: 'reported stolen' })).status).toBe(404);
  });
});

describe('control API: vouchers', () => {
  const post = (path: string, body: unknown) => api(path, { method: 'POST', body });
  it('validates terms before calling SQL and passes a clean voucher through', async () => {
    const ok = { code: 'fix10off', kind: 'fixed', amount: 10, expiresAt: '2030-01-01T00:00:00Z' };
    expect((await post('/api/control/vouchers', { ...ok, code: 'a b' })).status).toBe(400);
    expect((await post('/api/control/vouchers', { ...ok, amount: 900 })).status).toBe(400);
    expect((await post('/api/control/vouchers', { ...ok, kind: 'percent', amount: 20 })).status).toBe(400); // no cap
    expect((await post('/api/control/vouchers', { ...ok, expiresAt: 'soon' })).status).toBe(400);
    expect((await post('/api/control/vouchers', { ...ok, maxRedemptions: 1.5 })).status).toBe(400);
    sb('POST', rpcPath('cf_admin_voucher_create'), { code: 'FIX10OFF', active: true }, {
      headers: asUser, body: (b) => withToken(b) && b.p_code === 'FIX10OFF' && b.p_kind === 'fixed' && b.p_amount === 10 && b.p_cap === null && b.p_max === null,
    });
    expect(await (await post('/api/control/vouchers', ok)).json()).toEqual({ code: 'FIX10OFF', active: true });
    sb('POST', rpcPath('cf_admin_voucher_off'), { code: 'FIX10OFF', active: false }, { headers: asUser, body: (b) => b.p_code === 'FIX10OFF' });
    expect((await post('/api/control/vouchers/off', { code: 'fix10off' })).status).toBe(200);
  });
  it('a non-admin gets the SQL refusal as 403', async () => {
    sb('POST', rpcPath('cf_admin_vouchers'), sqlError('42501', 'administrators only'), { headers: asUser, status: 403 });
    expect((await api('/api/control/vouchers')).status).toBe(403);
  });
});

describe('control API: account deletions (0018)', () => {
  const REQ = '88888888-9999-4aaa-8bbb-cccccccccccc';
  it('lists and completes with the admin token; bad ids never reach SQL; refusals mapped', async () => {
    sb('POST', rpcPath('cf_admin_account_deletions'), [], { headers: asUser, body: withToken });
    expect(await (await api('/api/control/account-deletions')).json()).toEqual([]);
    expect((await api('/api/control/account-deletions/nope/complete', { method: 'POST' })).status).toBe(404);
    sb('POST', rpcPath('cf_admin_account_delete_complete'), { id: REQ, status: 'completed' }, { headers: asUser, body: (b) => withToken(b) && b.p_request === REQ });
    expect((await api(`/api/control/account-deletions/${REQ}/complete`, { method: 'POST' })).status).toBe(200);
    sb('POST', rpcPath('cf_admin_account_delete_complete'), sqlError('55000', 'cannot delete yet: active_session'), { headers: asUser, status: 400 });
    const r = await api(`/api/control/account-deletions/${REQ}/complete`, { method: 'POST' });
    expect(r.status).toBe(409);
  });
});

describe('control API: notification health (0023)', () => {
  it('reads through the staff function with the token and the caller JWT', async () => {
    const h = { counts: { sent: 3, failed: 1 }, oldestQueuedAt: null, recentFailures: [] };
    sb('POST', rpcPath('cf_control_notification_health'), h, { headers: asUser, body: withToken });
    expect(await (await api('/api/control/notifications')).json()).toEqual(h);
  });
});
