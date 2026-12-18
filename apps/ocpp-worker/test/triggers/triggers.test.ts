import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { checkConfig, type Env } from '../../src/env';
import { safeEqual, testTriggersEnabled } from '../../src/test-triggers';

type Frame = unknown[];
const TOKEN = 'test-only-trigger-token-0123456789abcdef';
const base = (token = TOKEN) => `https://ocpp.test/__octt/${token}/api/octt`;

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
  ws.send(JSON.stringify([2, 'boot', 'BootNotification', { chargePointVendor: 'tzi', chargePointModel: 'OCTT' }]));
  expect((await next())[0]).toBe(3);
  return { ws, next };
}

const post = (path: string, body: unknown = {}, token?: string) =>
  SELF.fetch(`${base(token)}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('tzi-OCTT trigger API (test-only)', () => {
  it('sends the CALL and answers with the station reply once it arrives', async () => {
    const c = await connect('CF-TEST-OCTT-16-SP1');
    const pending = post('/1.6/CF-TEST-OCTT-16-SP1/reset', { type: 'Soft' });
    const call = await c.next();
    expect(call[0]).toBe(2);
    expect(call[2]).toBe('Reset');
    expect(call[3]).toEqual({ type: 'Soft' });
    c.ws.send(JSON.stringify([3, call[1], { status: 'Accepted' }]));
    const res = await pending;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'Accepted' });
    // The correlation record is gone once answered.
    expect(await env.CHARGER.get(env.CHARGER.idFromName('CF-TEST-OCTT-16-SP1')).pendingCalls()).toEqual({});
    c.ws.close(1000);
  });

  it('reports a CALLERROR from the station as an error status, never as success', async () => {
    const c = await connect('CF-TEST-OCTT-16-ERR');
    const pending = post('/1.6/CF-TEST-OCTT-16-ERR/unlock-connector', { connectorId: 1 });
    const call = await c.next();
    expect(call[2]).toBe('UnlockConnector');
    c.ws.send(JSON.stringify([4, call[1], 'NotImplemented', 'no', {}]));
    const res = await pending;
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toContain('NotImplemented');
    c.ws.close(1000);
  });

  it('times out when the station never answers, and leaves no correlation record behind', async () => {
    const c = await connect('CF-TEST-OCTT-16-SILENT');
    const stub = env.CHARGER.get(env.CHARGER.idFromName('CF-TEST-OCTT-16-SILENT'));
    const out = await stub.testCall('GetConfiguration', {}, 300);
    expect(out).toEqual({ outcome: 'timeout' });
    expect((await c.next())[2]).toBe('GetConfiguration'); // it was really sent
    expect(await stub.pendingCalls()).toEqual({});
    c.ws.close(1000);
  });

  it('refuses a test CALL in the Durable Object of a non-test charger (defence in depth)', async () => {
    const c = await connect('CF-TEST-PLAIN-1');
    const stub = env.CHARGER.get(env.CHARGER.idFromName('CF-TEST-PLAIN-1'));
    expect(await stub.testCall('Reset', { type: 'Soft' }, 300)).toEqual({ outcome: 'offline' });
    c.ws.close(1000);
  });

  it('answers 409 for a station that is not connected', async () => {
    const res = await post('/1.6/CF-TEST-OCTT-NEVER/get-configuration', {});
    expect(res.status).toBe(409);
  });

  it('refuses identities outside CF-TEST-OCTT-*, unknown actions, and bad bodies', async () => {
    expect((await post('/1.6/CF-TEST-001/reset', { type: 'Soft' })).status).toBe(403);
    expect((await post('/1.6/CP-REAL-001/reset', { type: 'Soft' })).status).toBe(403);
    expect((await post('/1.6/SIM-OCTT-1/reset', { type: 'Soft' })).status).toBe(403);
    expect((await post('/1.6/CF-TEST-OCTT-16-SP1/data-transfer', {})).status).toBe(501);
    expect((await post('/2.0.1/CF-TEST-OCTT-201/call/Reset', {})).status).toBe(501);
    expect((await post('/set-basic-auth-password', { station_id: 'CF-TEST-OCTT-16-SP1', password: 'x' })).status).toBe(501);
    // create-token stores a test card through the database (0013): bad input 400; with no
    // database configured it reports failure (502), never a fake success.
    expect((await post('/create-token', { token_id: 'X', status: 'Blocked' })).status).toBe(400);
    expect((await post('/create-token', { token_id: 'AABBCC01', status: 'Weird' })).status).toBe(400);
    expect((await post('/create-token', { token_id: 'AABBCC01', status: 'Blocked' })).status).toBe(502);
    const arr = await SELF.fetch(`${base()}/1.6/CF-TEST-OCTT-16-SP1/reset`, { method: 'POST', body: '[1]' });
    expect(arr.status).toBe(400);
    const big = await SELF.fetch(`${base()}/1.6/CF-TEST-OCTT-16-SP1/reset`, { method: 'POST', body: JSON.stringify({ x: 'a'.repeat(17_000) }) });
    expect(big.status).toBe(413);
    expect((await SELF.fetch(`${base()}/1.6/CF-TEST-OCTT-16-SP1/reset`)).status).toBe(405);
  });

  it('answers 404 without the right token, so the route is not discoverable', async () => {
    expect((await post('/1.6/CF-TEST-OCTT-16-SP1/reset', {}, 'wrong-token-0123456789abcdef0123456789')).status).toBe(404);
    expect((await post('/1.6/CF-TEST-OCTT-16-SP1/reset', {}, TOKEN.slice(0, -1))).status).toBe(404);
    expect((await SELF.fetch('https://ocpp.test/__octt/api/octt/1.6/CF-TEST-OCTT-16-SP1/reset', { method: 'POST' })).status).toBe(404);
  });

  it('is off unless requested, outside production, with a long token', () => {
    const e = (over: Partial<Env>) => ({ ...env, ...over }) as Env;
    expect(testTriggersEnabled(e({}))).toBe(true);
    expect(testTriggersEnabled(e({ OCPP_TEST_TRIGGERS: 'false' }))).toBe(false);
    expect(testTriggersEnabled(e({ OCPP_TEST_TRIGGERS: undefined }))).toBe(false);
    expect(testTriggersEnabled(e({ ENVIRONMENT: 'production' }))).toBe(false);
    expect(testTriggersEnabled(e({ ENVIRONMENT: 'anything-else' }))).toBe(false);
    expect(testTriggersEnabled(e({ OCPP_TEST_TRIGGER_TOKEN: 'short' }))).toBe(false);
    expect(testTriggersEnabled(e({ OCPP_TEST_TRIGGER_TOKEN: undefined }))).toBe(false);
  });

  it('makes the whole Worker refuse to serve when requested in production', async () => {
    const cfg = checkConfig({ ...env, ENVIRONMENT: 'production', OCPP_DEV_MODE: 'false' } as Env);
    expect(cfg.ok).toBe(false);
    expect(checkConfig({ ...env, ENVIRONMENT: 'production', OCPP_DEV_MODE: 'false', OCPP_TEST_TRIGGERS: 'false' } as Env).ok).toBe(true);
  });

  it('compares tokens in constant time and exactly', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', 'a')).toBe(false);
  });
});
