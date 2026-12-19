import { SELF, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { ChargerDO } from '../src/charger-do';
import { buildCall16, resultStatus16, type CommandRecord } from '../src/commands16';

type Frame = unknown[];
const stub = (id: string) => env.CHARGER.get(env.CHARGER.idFromName(id));
const uuid = () => crypto.randomUUID();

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
      const t = setTimeout(() => reject(new Error('timed out waiting for a frame')), 2000);
      waiters.push((x) => {
        clearTimeout(t);
        resolve(x);
      });
    });
  ws.send(JSON.stringify([2, 'b', 'BootNotification', { chargePointVendor: 'T', chargePointModel: 'M' }]));
  await next();
  return { ws, next };
}

const settle = () => new Promise((r) => setTimeout(r, 30));
const statusOf = async (id: string, cid: string): Promise<string | undefined> =>
  ((await stub(id).getCommand(cid)) as unknown as CommandRecord | null)?.status;

describe('operator commands on the charger DO (durable correlation)', () => {
  it('is pending until the charger answers, then Accepted', async () => {
    const id = 'CP-CMD-RESET';
    const c = await connect(id);
    const cid = uuid();
    expect(await stub(id).command(cid, 'reset', { kind: 'hard' })).toMatchObject({ id: cid, status: 'pending' });
    const call = await c.next();
    expect(call).toEqual([2, cid, 'Reset', { type: 'Hard' }]);
    expect((await statusOf(id, cid))).toBe('pending');
    c.ws.send(JSON.stringify([3, cid, { status: 'Accepted' }]));
    await settle();
    expect(await stub(id).getCommand(cid)).toMatchObject({ status: 'Accepted', detail: { charger: 'Accepted' } });
    expect(await stub(id).pendingCalls()).toEqual({});
    c.ws.close(1000);
  });

  it('records Rejected, NotSupported and CALLERROR as such, never as success', async () => {
    const id = 'CP-CMD-FAIL';
    const c = await connect(id);
    const [a, b, e] = [uuid(), uuid(), uuid()];
    await stub(id).command(a, 'unlock', { connectorId: 1 });
    c.ws.send(JSON.stringify([3, (await c.next())[1], { status: 'UnlockFailed' }]));
    await stub(id).command(b, 'setConfig', { key: 'HeartbeatInterval', value: '30' });
    c.ws.send(JSON.stringify([3, (await c.next())[1], { status: 'NotSupported' }]));
    await stub(id).command(e, 'getConfig', {});
    c.ws.send(JSON.stringify([4, (await c.next())[1], 'InternalError', 'boom', {}]));
    await settle();
    expect((await statusOf(id, a))).toBe('Rejected');
    expect((await statusOf(id, b))).toBe('NotSupported');
    expect(await stub(id).getCommand(e)).toMatchObject({ status: 'error', detail: { code: 'InternalError' } });
    c.ws.close(1000);
  });

  it('is idempotent per command id: a repeat sends nothing and returns the record', async () => {
    const id = 'CP-CMD-IDEM';
    const c = await connect(id);
    const cid = uuid();
    await stub(id).command(cid, 'reset', {});
    const first = await c.next();
    expect(await stub(id).command(cid, 'reset', {})).toMatchObject({ id: cid, status: 'pending' });
    c.ws.send(JSON.stringify([3, first[1], { status: 'Accepted' }]));
    await settle();
    // Only one CALL reached the charger; a duplicate reply does not rewrite the final status.
    c.ws.send(JSON.stringify([3, first[1], { status: 'Rejected' }]));
    c.ws.send(JSON.stringify([2, 'h', 'Heartbeat', {}]));
    expect((await c.next())[1]).toBe('h');
    expect((await statusOf(id, cid))).toBe('Accepted');
    c.ws.close(1000);
  });

  it('refuses an offline charger without queueing (status offline)', async () => {
    const r = await stub('CP-CMD-NEVER').command(uuid(), 'reset', {});
    expect(r).toMatchObject({ status: 'offline' });
    expect(await stub('CP-CMD-NEVER').pendingCalls()).toEqual({});
  });

  it('times out through the alarm when the charger never answers; a late reply is ignored', async () => {
    const id = 'CP-CMD-TIMEOUT';
    const c = await connect(id);
    const cid = uuid();
    await stub(id).command(cid, 'getConfig', { keys: ['HeartbeatInterval'] });
    const call = await c.next();
    expect(call[3]).toEqual({ key: ['HeartbeatInterval'] });
    await runInDurableObject(stub(id), async (_o: ChargerDO, state) => {
      const p = await state.storage.get<{ expiresAt: number }>(`call:${cid}`);
      await state.storage.put(`call:${cid}`, { ...p, expiresAt: Date.now() - 1 });
    });
    await runDurableObjectAlarm(stub(id));
    expect((await statusOf(id, cid))).toBe('timeout');
    c.ws.send(JSON.stringify([3, cid, { configurationKey: [] }]));
    await settle();
    expect((await statusOf(id, cid))).toBe('timeout');
    c.ws.close(1000);
  });

  it('fails pending commands when the charger disconnects', async () => {
    const id = 'CP-CMD-DROP';
    const c = await connect(id);
    const cid = uuid();
    await stub(id).command(cid, 'reset', {});
    await c.next();
    c.ws.close(1000);
    await settle();
    await settle();
    expect(await stub(id).getCommand(cid)).toMatchObject({ status: 'error', detail: { message: 'Charger disconnected before answering' } });
    expect(await stub(id).pendingCalls()).toEqual({});
  });

  it('validates the command, its parameters and the id before sending anything', async () => {
    const s = stub('CP-CMD-VALID');
    expect(await s.command('not-a-uuid', 'reset', {})).toEqual({ error: 'commandId must be a UUID' });
    expect(await s.command(uuid(), 'remoteStartAnything', {})).toMatchObject({ error: expect.stringContaining('Unknown command') });
    expect(await s.command(uuid(), 'unlock', { connectorId: 0 })).toMatchObject({ error: expect.stringContaining('connectorId') });
    expect(await s.command(uuid(), 'setConfig', { key: '', value: 'x' })).toMatchObject({ error: expect.stringContaining('key') });
    expect(await s.command(uuid(), 'getConfig', { keys: 'x' })).toMatchObject({ error: expect.stringContaining('keys') });
  });
});

describe('command mapping matches the Node reference', () => {
  it('builds the same 1.6 CALLs', () => {
    expect(buildCall16('reset', {})).toEqual({ action: 'Reset', payload: { type: 'Soft' } });
    expect(buildCall16('unlock', {})).toEqual({ action: 'UnlockConnector', payload: { connectorId: 1 } });
    expect(buildCall16('getConfig', { keys: [] })).toEqual({ action: 'GetConfiguration', payload: {} });
    expect(buildCall16('setConfig', { key: 'K', value: 'V' })).toEqual({ action: 'ChangeConfiguration', payload: { key: 'K', value: 'V' } });
  });
  it('maps replies like apps/ocpp/src/csms.ts', () => {
    expect(resultStatus16('unlock', { status: 'Unlocked' }).status).toBe('Accepted');
    expect(resultStatus16('unlock', { status: 'UnlockFailed' }).status).toBe('Rejected');
    expect(resultStatus16('setConfig', { status: 'RebootRequired' }).status).toBe('Accepted');
    expect(resultStatus16('reset', {}).status).toBe('Rejected');
    const many = Array.from({ length: 250 }, (_, i) => ({ key: `K${i}`, value: 'v'.repeat(600), readonly: false }));
    const g = resultStatus16('getConfig', { configurationKey: many }).detail as { configurationKey: { value: string }[]; truncated: boolean };
    expect(g.configurationKey).toHaveLength(200);
    expect(g.configurationKey[0].value).toHaveLength(500);
    expect(g.truncated).toBe(true);
  });
});

describe('availability (ChangeAvailability)', () => {
  it('builds the CALL and refuses bad parameters', () => {
    expect(buildCall16('availability', { connectorId: 0, type: 'Inoperative' })).toEqual({ action: 'ChangeAvailability', payload: { connectorId: 0, type: 'Inoperative' } });
    expect(() => buildCall16('availability', { connectorId: -1, type: 'Operative' })).toThrow();
    expect(() => buildCall16('availability', { connectorId: 1, type: 'Broken' })).toThrow();
    expect(() => buildCall16('availability', { type: 'Operative' })).toThrow();
  });
  it('Accepted and Scheduled count as accepted (charger word kept); Rejected stays Rejected', () => {
    expect(resultStatus16('availability', { status: 'Accepted' })).toEqual({ status: 'Accepted', detail: { charger: 'Accepted' } });
    expect(resultStatus16('availability', { status: 'Scheduled' })).toEqual({ status: 'Accepted', detail: { charger: 'Scheduled' } });
    expect(resultStatus16('availability', { status: 'Rejected' }).status).toBe('Rejected');
    expect(resultStatus16('reset', { status: 'Scheduled' }).status).toBe('Rejected');
  });
});
