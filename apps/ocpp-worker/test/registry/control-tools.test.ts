/** Migration 0034 on the Worker: start from Control, diagnostic files, alert emails, roles. Supabase is mocked, the charger objects are real. */
import { SELF, env, fetchMock, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChargerDO } from '../../src/charger-do';
import { MAX_FILE_BYTES, safeFileName } from '../../src/diagnostics';
import { render } from '../../src/notifications';
import { api, asUser, connect, mirrorOk, sb, settle, withToken } from './support';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  expect(fetchMock.pendingInterceptors().filter((i) => !i.persist).map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const rpc = (n: string) => `/rest/v1/rpc/${n}`;
const refused = { code: '42501', message: 'administrators only', details: null, hint: null };
const SESSION = '5e550000-0000-4000-8000-000000000034';
const row = (id: string, identity: string, command: string, params: object, more: object = {}) => ({
  id, chargerIdentity: identity, command, params, status: 'pending', detail: null, issuedAt: 'x', completedAt: null, requestedRole: 'admin', created: true, ...more,
});
const stub = (id: string) => env.CHARGER.get(env.CHARGER.idFromName(id));

describe('start from Control', () => {
  const send = { sessionId: SESSION, idTag: 'CARDSECRET', ocppConnectorId: 2 };

  it('sends the start, keeps the row pending and never shows the card number', async () => {
    const ID = 'CP-TOOL-START', CMD = '34000000-0000-4000-8000-000000000001';
    mirrorOk(ID);
    const c = await connect(ID);
    await settle();
    sb('POST', rpc('cf_control_command_create'), row(CMD, ID, 'startSession', { sessionId: SESSION }, { send }), { headers: asUser, body: (b) => withToken(b) && b.p_command === 'startSession' });
    const text = await (await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'startSession', params: { sessionId: SESSION } } })).text();
    expect(JSON.parse(text)).toMatchObject({ id: CMD, status: 'pending' });
    expect(text).not.toContain('CARDSECRET');
    expect((await c.next()).slice(2)).toEqual(['RemoteStartTransaction', { connectorId: 2, idTag: 'CARDSECRET' }]);
    // The charger says no: the session fails in the registry, which settles the command there.
    sb('POST', rpc('ocpp_worker_start_failed'), { ok: true, failed: true }, { body: (b) => withToken(b) && b.p_session_id === SESSION && b.p_error === 'Charger replied Rejected' });
    c.ws.send(JSON.stringify([3, Object.keys(await stub(ID).pendingCalls())[0].slice(5), { status: 'Rejected' }]));
    await settle();
    await settle();
    c.ws.close(1000);
  });

  it('a start that cannot be sent fails the session at once', async () => {
    const ID = 'CP-TOOL-OFF', CMD = '34000000-0000-4000-8000-000000000002';
    sb('POST', rpc('cf_control_command_create'), row(CMD, ID, 'testCharge', { sessionId: SESSION }, { send }), { headers: asUser });
    sb('POST', rpc('ocpp_worker_start_failed'), { ok: true, failed: true }, { body: (b) => b.p_error === 'Charger is offline' });
    sb('POST', rpc('cf_control_command'), row(CMD, ID, 'testCharge', { sessionId: SESSION }, { status: 'Rejected', detail: { message: 'Charger is offline' } }), { headers: asUser });
    const res = await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'testCharge', params: { connectorId: 1, limitPhp: 50 } } });
    expect(await res.json()).toMatchObject({ status: 'Rejected' });
  });
});

describe('diagnostic files', () => {
  async function ask(ID: string, CMD: string) {
    mirrorOk(ID);
    const c = await connect(ID);
    await settle();
    sb('POST', rpc('cf_control_command_create'), row(CMD, ID, 'diagnostics', { days: 3 }), { headers: asUser });
    await api(`/api/control/chargers/${ID}/commands`, { method: 'POST', body: { id: CMD, command: 'diagnostics', params: { days: 3 } } });
    const call = await c.next();
    const p = call[3] as { location: string; startTime: string; stopTime: string };
    return { c, call, p };
  }
  const answered = (ID: string, CMD: string, status: string) => sb('POST', rpc('ocpp_worker_command_result'), row(CMD, ID, 'diagnostics', {}, { status }), { body: (b) => b.p_status === status });

  it('asks with a one-time address, keeps the file, and gives it to an administrator', async () => {
    const ID = 'CP-TOOL-DIAG', CMD = '34000000-0000-4000-8000-000000000003';
    const { c, call, p } = await ask(ID, CMD);
    expect(call[2]).toBe('GetDiagnostics');
    expect(p.location).toMatch(/^https:\/\/ocpp\.test\/ocpp-files\/CP-TOOL-DIAG\/[0-9a-f]{32}\/$/);
    expect(Date.parse(p.stopTime) - Date.parse(p.startTime)).toBe(3 * 86_400_000);
    // The address is a key: neither the log nor the storage holds it.
    const token = p.location.split('/')[5];
    expect(JSON.stringify(await stub(ID).frameLog())).not.toContain(token);
    expect(await runInDurableObject(stub(ID), async (_o: ChargerDO, st) => JSON.stringify([...(await st.storage.list())]))).not.toContain(token);

    answered(ID, CMD, 'Accepted');
    c.ws.send(JSON.stringify([3, CMD, { fileName: 'log 1.tar.gz' }]));
    c.ws.send(JSON.stringify([2, 'd1', 'DiagnosticsStatusNotification', { status: 'Uploading' }]));
    expect(await c.next()).toEqual([3, 'd1', {}]);
    expect(await stub(ID).diagnosticsInfo()).toMatchObject({ state: 'uploading', fileName: 'log_1.tar.gz' });

    // Larger than one stored piece, so that putting it together again is tested.
    const bytes = new Uint8Array(250_000).map((_, i) => i % 251);
    expect((await SELF.fetch(`${p.location.replace(token, 'f'.repeat(32))}x`, { method: 'PUT', body: bytes })).status).toBe(404);
    expect((await SELF.fetch(`${p.location}log`, { method: 'GET' })).status).toBe(405);
    expect((await SELF.fetch(`${p.location}log`, { method: 'PUT', body: '' })).status).toBe(400);
    expect((await SELF.fetch(`${p.location}log`, { method: 'PUT', body: new Uint8Array(MAX_FILE_BYTES + 1) })).status).toBe(413);
    expect((await SELF.fetch(`${p.location}log`, { method: 'PUT', body: bytes })).status).toBe(201);
    expect((await SELF.fetch(`${p.location}log`, { method: 'PUT', body: 'again' })).status).toBe(404); // one file only
    c.ws.send(JSON.stringify([2, 'd2', 'DiagnosticsStatusNotification', { status: 'Uploaded' }]));
    await c.next();
    expect(await stub(ID).diagnosticsInfo()).toMatchObject({ state: 'received', size: 250_000 });

    sb('POST', rpc('cf_control_diagnostics_open'), refused, { status: 403, headers: asUser });
    expect((await api(`/api/control/chargers/${ID}/diagnostics`)).status).toBe(403);
    sb('POST', rpc('cf_control_diagnostics_open'), { ok: true }, { headers: asUser, body: (b) => withToken(b) && b.p_identity === ID });
    const res = await api(`/api/control/chargers/${ID}/diagnostics`);
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="log_1.tar.gz"');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeTruthy();
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);

    // After a week it is gone.
    await runInDurableObject(stub(ID), async (o: ChargerDO, st) => {
      await st.storage.put('diag', { ...(await st.storage.get<object>('diag')), expiresAt: 1 });
      await o.alarm();
      expect((await st.storage.list({ prefix: 'diag' })).size).toBe(0);
    });
    c.ws.close(1000);
  });

  it('a form upload works, and a charger without a file is said to have none', async () => {
    const A = 'CP-TOOL-FORM', CA = '34000000-0000-4000-8000-000000000004';
    const a = await ask(A, CA);
    const form = new FormData();
    form.append('file', new File(['hello'], '../../etc/passwd'));
    expect((await SELF.fetch(a.p.location, { method: 'POST', body: form })).status).toBe(201);
    expect(await stub(A).diagnosticsInfo()).toMatchObject({ fileName: 'passwd', size: 5 });
    answered(A, CA, 'Rejected');
    a.c.ws.send(JSON.stringify([3, CA, {}]));
    await settle();
    await settle();
    expect(await stub(A).getCommand(CA)).toMatchObject({ status: 'Rejected', detail: { message: 'The charger has no diagnostic file' } });
    a.c.ws.close(1000);
  });

  it('file names are safe in a header', () => {
    expect(safeFileName('a"b\r\nc.log')).toBe('a_b__c.log');
    expect(safeFileName('../..')).toBeUndefined();
  });
});

describe('alert emails and roles', () => {
  it('says whether this server sends email', async () => {
    sb('POST', rpc('cf_control_alert_email'), { level: 'critical', emailOff: false }, { headers: asUser });
    expect(await (await api('/api/control/alert-email')).json()).toEqual({ level: 'critical', emailOff: false, sending: false });
    sb('POST', rpc('cf_control_alert_email_set'), { level: 'all', emailOff: false }, { headers: asUser, body: (b) => withToken(b) && b.p_level === 'all' });
    expect(await (await api('/api/control/alert-email', { method: 'POST', body: { level: 'all' } })).json()).toMatchObject({ level: 'all' });
  });

  it('staff are sent to Control, owners to Network', () => {
    const data = { severity: 'critical', station: 'Hub', charger: 'CP-1', message: 'Fault' };
    expect(render('maintenance_alert', { ...data, staff: true }, null)!.text).toContain('AChargeX Control');
    expect(render('maintenance_alert', data, null)!.text).toContain('AChargeX Network');
    expect(render('maintenance_alert', { ...data, station: null, staff: true }, null)!.subject).toBe('Critical: AChargeX');
  });

  it('passes the search and the change to the database, which decides', async () => {
    const U = '00000000-0000-4000-8000-000000000034';
    sb('POST', rpc('cf_admin_users'), [], { headers: asUser, body: (b) => withToken(b) && b.p_search === 'ana@x' });
    expect((await api('/api/control/users?q=ana%40x')).status).toBe(200);
    sb('POST', rpc('cf_admin_user_role'), { ...refused, message: 'only a super administrator can manage roles' }, { status: 403, headers: asUser, body: (b) => b.p_user === U && b.p_role === 'admin' && b.p_reason === 'new hire' });
    expect((await api(`/api/control/users/${U}/role`, { method: 'POST', body: { role: 'admin', reason: 'new hire' } })).status).toBe(403);
    expect((await api('/api/control/users/nobody/role', { method: 'POST', body: {} })).status).toBe(404);
  });
});
