import { SELF, env, fetchMock, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CLOSE_NO_HEARTBEAT, type ChargerDO } from '../../src/charger-do';
import type { ChargerState } from '../../src/ocpp16';

const REGISTRY = 'https://registry.test';
type Frame = unknown[];
type Body = { p_token: string; p_identity: string; p_kind: string; p_data: Record<string, unknown> };

/** Every registry call made by the Worker, in order (recorded by the interceptor). */
const calls: Body[] = [];

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
// Every specific interceptor must be used; catch-all mirror interceptors (persist) may stay unused.
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

/**
 * Registry answer for one (identity, kind). Checks the publishable key goes as
 * apikey only and the Worker token is in the body.
 */
function rpc(identity: string, kind: string, reply: unknown, opts: { status?: number; times?: number; persist?: boolean; where?: (d: Record<string, unknown>) => boolean } = {}) {
  const scope = fetchMock
    .get(REGISTRY)
    .intercept({
      method: 'POST',
      path: '/rest/v1/rpc/ocpp_worker_call',
      headers: (h) => h.apikey === env.SUPABASE_PUBLISHABLE_KEY && !('authorization' in h),
      body: (raw) => {
        const b = JSON.parse(raw) as Body;
        const hit = b.p_token === env.OCPP_LOOKUP_TOKEN && b.p_identity === identity && b.p_kind === kind && (!opts.where || opts.where(b.p_data));
        if (hit) calls.push(b);
        return hit;
      },
    })
    .reply(opts.status ?? 200, JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
  if (opts.persist) scope.persist();
  else scope.times(opts.times ?? 1);
}

/** Status mirror writes are best-effort; accept them for this identity unless a test checks them. */
const mirrorOk = (identity: string) => {
  for (const k of ['connected', 'boot', 'heartbeat', 'status', 'disconnected']) rpc(identity, k, { ok: true }, { persist: true });
};

async function connect(identity: string) {
  const res = await SELF.fetch(`https://ocpp.test/ocpp/${encodeURIComponent(identity)}`, {
    headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'ocpp1.6' },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const inbox: Frame[] = [];
  const waiters: ((f: Frame) => void)[] = [];
  let closed: number | undefined;
  ws.addEventListener('message', (e) => {
    const f = JSON.parse(e.data as string) as Frame;
    const w = waiters.shift();
    if (w) w(f);
    else inbox.push(f);
  });
  ws.addEventListener('close', (e) => {
    closed = e.code;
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
  const call = async (id: string, action: string, payload: object) => {
    ws.send(JSON.stringify([2, id, action, payload]));
    return next();
  };
  return { ws, next, call, closed: () => closed };
}

const stub = (identity: string) => env.CHARGER.get(env.CHARGER.idFromName(identity));
const settle = () => new Promise((r) => setTimeout(r, 60));
/**
 * Waits until every expected (non-persistent) Supabase write has happened, up to 2 s. The disconnect write runs
 * after the socket closes, asynchronously in the Durable Object; a fixed short sleep was not always enough on a
 * busy CI runner (run 50467569916). afterEach still fails the test if a write never happens.
 */
const writesDone = async () => {
  for (let t = 0; t < 2000 && fetchMock.pendingInterceptors().some((i) => !i.persist); t += 20) await new Promise((r) => setTimeout(r, 20));
};
const ts = '2026-12-18T05:00:00.000Z';

describe('status mirror to Supabase', () => {
  it('writes connected, boot, heartbeat, status and disconnected for the authenticated identity', async () => {
    const id = 'CP-MIRROR';
    rpc(id, 'connected', { ok: true });
    rpc(id, 'boot', { ok: true }, { where: (d) => d.vendor === 'AChargeX' && d.model === 'M1' });
    rpc(id, 'heartbeat', { ok: true });
    rpc(id, 'status', { ok: true, connectorsUpdated: 1 }, { where: (d) => d.connectorId === 1 && d.status === 'Available' && d.errorCode === 'NoError' });
    rpc(id, 'disconnected', { ok: true });

    const c = await connect(id);
    expect((await c.call('b', 'BootNotification', { chargePointVendor: 'AChargeX', chargePointModel: 'M1' }))[0]).toBe(3);
    expect((await c.call('h', 'Heartbeat', {}))[0]).toBe(3);
    expect((await c.call('s', 'StatusNotification', { connectorId: 1, status: 'Available', errorCode: 'NoError' }))[0]).toBe(3);
    c.ws.close(1000);
    await writesDone();
    // afterEach asserts all five writes happened.
  });

  it('still answers the charger when the mirror write fails', async () => {
    const id = 'CP-MIRROR-DOWN';
    rpc(id, 'connected', { message: 'down' }, { status: 503 });
    rpc(id, 'heartbeat', { message: 'down' }, { status: 503 });
    rpc(id, 'disconnected', { ok: true });
    const c = await connect(id);
    const h = await c.call('h', 'Heartbeat', {});
    expect(h[0]).toBe(3);
    c.ws.close(1000);
    await writesDone();
  });
});

describe('OCPP 1.6 transactions against the registry', () => {
  it('Authorize, StartTransaction, MeterValues and StopTransaction pass validated data and relay the database decision', async () => {
    const id = 'CP-TX';
    mirrorOk(id);
    rpc(id, 'authorize', { status: 'Accepted' }, { where: (d) => d.idTag === 'AXTAG1' });
    rpc(id, 'start', { transactionId: 100123, status: 'Accepted' }, {
      where: (d) => d.idTag === 'AXTAG1' && d.connectorId === 1 && d.meterStart === 1000 && d.timestamp === ts,
    });
    rpc(id, 'meter', { matched: true, transactionId: 100123, limitReached: false }, {
      where: (d) => d.transactionId === '100123' && d.energyWh === 2500 && d.powerW === 7000 && d.connectorId === 1,
    });
    rpc(id, 'stop', { matched: true, costPhp: 40 }, {
      where: (d) => d.transactionId === '100123' && d.meterStop === 3000 && d.reason === 'EVDisconnected' && d.timestamp === ts,
    });

    const c = await connect(id);
    expect(await c.call('a', 'Authorize', { idTag: 'AXTAG1' })).toEqual([3, 'a', { idTagInfo: { status: 'Accepted' } }]);
    expect(await c.call('s', 'StartTransaction', { connectorId: 1, idTag: 'AXTAG1', meterStart: 1000, timestamp: ts })).toEqual([
      3, 's', { transactionId: 100123, idTagInfo: { status: 'Accepted' } },
    ]);
    const mv = await c.call('m', 'MeterValues', {
      connectorId: 1,
      transactionId: 100123,
      meterValue: [{ timestamp: ts, sampledValue: [{ value: '2.5', unit: 'kWh' }, { value: '7000', measurand: 'Power.Active.Import', unit: 'W' }] }],
    });
    expect(mv).toEqual([3, 'm', {}]);
    expect(await c.call('x', 'StopTransaction', { transactionId: 100123, meterStop: 3000, timestamp: ts, reason: 'EVDisconnected' })).toEqual([
      3, 'x', { idTagInfo: { status: 'Accepted' } },
    ]);
    c.ws.close(1000);
    await settle();
  });

  it('relays an Invalid start instead of accepting an unknown idTag', async () => {
    const id = 'CP-TX-INVALID';
    mirrorOk(id);
    rpc(id, 'start', { transactionId: 100200, status: 'Invalid' });
    const c = await connect(id);
    expect(await c.call('s', 'StartTransaction', { connectorId: 1, idTag: 'STRANGER', meterStart: 0, timestamp: ts })).toEqual([
      3, 's', { transactionId: 100200, idTagInfo: { status: 'Invalid' } },
    ]);
    c.ws.close(1000);
    await settle();
  });

  it('answers InternalError (so the charger retries) when the registry is down, and never a fake Accepted', async () => {
    const id = 'CP-TX-DOWN';
    mirrorOk(id);
    rpc(id, 'start', { code: 'XX000' }, { status: 500 });
    rpc(id, 'stop', { code: 'XX000' }, { status: 500 });
    const c = await connect(id);
    expect((await c.call('s', 'StartTransaction', { connectorId: 1, idTag: 'T', meterStart: 0, timestamp: ts })).slice(0, 3)).toEqual([4, 's', 'InternalError']);
    expect((await c.call('x', 'StopTransaction', { transactionId: 5, meterStop: 10, timestamp: ts })).slice(0, 3)).toEqual([4, 'x', 'InternalError']);
    c.ws.close(1000);
    await settle();
  });

  it('rejects invalid payloads before any registry call', async () => {
    const id = 'CP-TX-BAD';
    mirrorOk(id);
    const c = await connect(id);
    expect((await c.call('1', 'StartTransaction', { connectorId: 0, idTag: 'T', meterStart: 0, timestamp: ts }))[2]).toBe('PropertyConstraintViolation');
    expect((await c.call('2', 'StartTransaction', { connectorId: 1, idTag: 'T', meterStart: 0, timestamp: 'yesterday' }))[2]).toBe('TypeConstraintViolation');
    expect((await c.call('3', 'Authorize', { idTag: 'X'.repeat(21) }))[2]).toBe('PropertyConstraintViolation');
    expect((await c.call('4', 'MeterValues', { connectorId: 1 }))[2]).toBe('OccurenceConstraintViolation');
    expect((await c.call('5', 'StopTransaction', { transactionId: 1.5, meterStop: 0, timestamp: ts }))[2]).toBe('TypeConstraintViolation');
    // Whole-charger readings outside a transaction are acknowledged without a write.
    expect(await c.call('6', 'MeterValues', { connectorId: 0, meterValue: [{ timestamp: ts, sampledValue: [{ value: '1' }] }] })).toEqual([3, '6', {}]);
    c.ws.close(1000);
    await settle();
  });
});

describe('spending limit → durable RemoteStopTransaction', () => {
  const limitMeter = { connectorId: 1, transactionId: 100300, meterValue: [{ timestamp: ts, sampledValue: [{ value: '9000' }] }] };

  it('sends RemoteStop once the database reports the limit, and an Accepted reply clears it', async () => {
    const id = 'CP-LIMIT-OK';
    mirrorOk(id);
    rpc(id, 'meter', { matched: true, transactionId: 100300, limitReached: true });
    const c = await connect(id);
    expect(await c.call('m', 'MeterValues', limitMeter)).toEqual([3, 'm', {}]);
    const cmd = await c.next();
    expect(cmd[0]).toBe(2);
    expect(cmd[2]).toBe('RemoteStopTransaction');
    expect(cmd[3]).toEqual({ transactionId: 100300 });
    const pending = await stub(id).pendingCalls();
    expect(Object.keys(pending)).toEqual([`call:${cmd[1]}`]);

    c.ws.send(JSON.stringify([3, cmd[1], { status: 'Accepted' }]));
    await settle();
    expect(await stub(id).pendingCalls()).toEqual({});
    c.ws.close(1000);
    await settle();
  });

  it('a Rejected reply reports stop_failed so the session returns to charging', async () => {
    const id = 'CP-LIMIT-REJ';
    mirrorOk(id);
    rpc(id, 'meter', { matched: true, transactionId: 100300, limitReached: true });
    rpc(id, 'stop_failed', { ok: true, reverted: 1 }, { where: (d) => d.transactionId === '100300' && d.error === 'Charger replied Rejected' });
    const c = await connect(id);
    await c.call('m', 'MeterValues', limitMeter);
    const cmd = await c.next();
    c.ws.send(JSON.stringify([3, cmd[1], { status: 'Rejected' }]));
    await settle();
    expect(await stub(id).pendingCalls()).toEqual({});
    c.ws.close(1000);
    await settle();
  });

  it('an unanswered RemoteStop expires on the alarm, even after the object was evicted', async () => {
    const id = 'CP-LIMIT-TIMEOUT';
    mirrorOk(id);
    rpc(id, 'meter', { matched: true, transactionId: 100300, limitReached: true });
    rpc(id, 'stop_failed', { ok: true, reverted: 1 }, { where: (d) => d.error === 'Charger did not answer RemoteStopTransaction' });
    const c = await connect(id);
    await c.call('m', 'MeterValues', limitMeter);
    const cmd = await c.next();
    // Simulate time passing: the pending record (in storage, not memory) is past its expiry.
    await runInDurableObject(stub(id), async (_obj: ChargerDO, state) => {
      const key = `call:${cmd[1]}`;
      const p = await state.storage.get<{ expiresAt: number }>(key);
      await state.storage.put(key, { ...p, expiresAt: Date.now() - 1 });
    });
    expect(await runDurableObjectAlarm(stub(id))).toBe(true);
    expect(await stub(id).pendingCalls()).toEqual({});
    // A late reply for an expired command is ignored.
    c.ws.send(JSON.stringify([3, cmd[1], { status: 'Accepted' }]));
    expect((await c.call('h', 'Heartbeat', {}))[0]).toBe(3);
    c.ws.close(1000);
    await settle();
  });
});

describe('stale connection alarm', () => {
  it('closes a charger that stopped sending frames and mirrors it offline', async () => {
    const id = 'CP-STALE';
    for (const k of ['connected', 'heartbeat']) rpc(id, k, { ok: true }, { persist: true });
    rpc(id, 'disconnected', { ok: true, activeSessions: 0 });
    const c = await connect(id);
    await c.call('h', 'Heartbeat', {});
    await runInDurableObject(stub(id), async (_obj: ChargerDO, state) => {
      const s = (await state.storage.get<ChargerState>('state'))!;
      await state.storage.put('state', { ...s, lastMessageAt: new Date(Date.now() - 91_000).toISOString() });
    });
    await runDurableObjectAlarm(stub(id));
    await settle();
    expect(c.closed()).toBe(CLOSE_NO_HEARTBEAT);
    expect((await stub(id).getState())!.connected).toBe(false);
  });

  it('keeps a live charger connected and re-arms the alarm', async () => {
    const id = 'CP-ALIVE';
    mirrorOk(id);
    const c = await connect(id);
    await c.call('h', 'Heartbeat', {});
    await runDurableObjectAlarm(stub(id));
    expect((await stub(id).getState())!.connected).toBe(true);
    const alarm = await runInDurableObject(stub(id), (_o: ChargerDO, state) => state.storage.getAlarm());
    expect(alarm).toBeGreaterThan(Date.now());
    c.ws.close(1000);
    await settle();
  });
});

describe('browser test console against the registry', () => {
  it('runs the full session: login via the lookup RPC, then boot, heartbeat, status and a refused Authorize', async () => {
    const id = 'CF-TEST-CONSOLE';
    // Test-only fixture (see test/auth.test.ts): password and its HMAC-SHA256 hash.
    const password = 'test-only-pw-Fixture1';
    const hash = 'hmac-sha256$00112233445566778899aabbccddeeff$f5ba54f690acc7c8810e2ea7e597c08c5d2dec8e05ec06a97c23370d3166dee7';
    fetchMock
      .get(REGISTRY)
      .intercept({ method: 'POST', path: '/rest/v1/rpc/ocpp_worker_charger_lookup', body: (b) => JSON.parse(b).p_identity === id })
      .reply(200, JSON.stringify({ ocpp_identity: id, is_simulated: false, password_hash: hash }), { headers: { 'content-type': 'application/json' } });
    mirrorOk(id);
    rpc(id, 'authorize', { status: 'Invalid' }, { where: (d) => d.idTag === 'CF-TEST-NO-SESSION' });

    const { default: worker } = await import('../../src/index');
    const res = await worker.fetch(
      new Request('https://ocpp.test/test/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identity: id, password }),
      }) as Request<unknown, IncomingRequestCfProperties>,
      { ...env, ENVIRONMENT: 'test', OCPP_DEV_MODE: 'false', OCPP_TEST_CONSOLE: 'true', PAYMENT_SANDBOX_SECRET: undefined },
    );
    const body = (await res.json()) as { passed: boolean; steps: { step: string; ok: boolean }[] };
    expect(body.steps.map((s) => [s.step, s.ok])).toEqual([
      ['Connect + log in', true], ['BootNotification', true], ['Heartbeat', true], ['StatusNotification', true], ['Authorize', true],
    ]);
    expect(body.passed).toBe(true);
    expect(JSON.stringify(body)).not.toContain(password);
    await settle();
  });
});

describe('DEMO test charge from the browser simulator (/sim)', () => {
  const password = 'test-only-pw-Fixture1';
  const hash = 'hmac-sha256$00112233445566778899aabbccddeeff$f5ba54f690acc7c8810e2ea7e597c08c5d2dec8e05ec06a97c23370d3166dee7';
  const simEnv = { ...env, ENVIRONMENT: 'test', OCPP_DEV_MODE: 'false', OCPP_TEST_CONSOLE: 'true', PAYMENT_SANDBOX_SECRET: undefined };

  /** Mock one call to a named registry function (0004), checking the token and identity. */
  function fn(name: string, identity: string, reply: unknown, where: (b: Record<string, unknown>) => boolean = () => true) {
    fetchMock
      .get(REGISTRY)
      .intercept({
        method: 'POST',
        path: `/rest/v1/rpc/${name}`,
        headers: (h) => h.apikey === env.SUPABASE_PUBLISHABLE_KEY,
        body: (raw) => {
          const b = JSON.parse(raw) as Record<string, unknown>;
          return b.p_token === env.OCPP_LOOKUP_TOKEN && b.p_identity === identity && where(b);
        },
      })
      .reply(200, JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
  }

  async function simLogin(id: string) {
    fetchMock
      .get(REGISTRY)
      .intercept({ method: 'POST', path: '/rest/v1/rpc/ocpp_worker_charger_lookup', body: (b) => JSON.parse(b).p_identity === id })
      .reply(200, JSON.stringify({ ocpp_identity: id, is_simulated: false, password_hash: hash }), { headers: { 'content-type': 'application/json' } });
    mirrorOk(id);
    const { default: worker } = await import('../../src/index');
    const res = await worker.fetch(
      new Request('https://ocpp.test/sim/ws', { headers: { Upgrade: 'websocket', Origin: 'https://ocpp.test' } }) as Request<unknown, IncomingRequestCfProperties>,
      simEnv,
    );
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const inbox: unknown[] = [];
    const waiters: ((v: unknown) => void)[] = [];
    ws.addEventListener('message', (e) => {
      const v = JSON.parse(e.data as string);
      const w = waiters.shift();
      if (w) w(v);
      else inbox.push(v);
    });
    ws.accept();
    const next = () =>
      new Promise<any>((resolve, reject) => {
        if (inbox.length) return resolve(inbox.shift());
        const t = setTimeout(() => reject(new Error('timed out waiting for a message')), 3000);
        waiters.push((x) => {
          clearTimeout(t);
          resolve(x);
        });
      });
    ws.send(JSON.stringify({ identity: id, password }));
    expect(await next()).toMatchObject({ type: 'connected', identity: id });
    expect((await (ws.send(JSON.stringify([2, 'b', 'BootNotification', { chargePointVendor: 'AChargeX-Sim', chargePointModel: 'Browser-Sim' }])), next()))[0]).toBe(3);
    return { ws, next };
  }

  it('creates a DEMO session, sends RemoteStart, and the charger starts it with the session idTag', async () => {
    const id = 'CF-TEST-SIM-DEMO';
    fn('ocpp_worker_test_session', id, { ok: true, sessionId: 'sess-demo-1', idTag: 'AXTDEMO1', connectorId: 1, limitPhp: 50, pricePerKwh: 20 }, (b) => b.p_limit_php === 50);
    rpc(id, 'start', { transactionId: 100500, status: 'Accepted', sessionId: 'sess-demo-1' }, { where: (d) => d.idTag === 'AXTDEMO1' && d.connectorId === 1 });
    // After StartTransaction the wait record still expires; the database ignores a session already charging.
    fn('ocpp_worker_start_failed', id, { ok: true, failed: false }, (b) => b.p_session_id === 'sess-demo-1');

    const s = await simLogin(id);
    s.ws.send(JSON.stringify({ type: 'start_test', limitPhp: 50 }));
    const cmd = await s.next();
    expect(cmd.slice(2)).toEqual(['RemoteStartTransaction', { connectorId: 1, idTag: 'AXTDEMO1' }]);
    expect(await s.next()).toMatchObject({ type: 'test_session', ok: true, sessionId: 'sess-demo-1', idTag: 'AXTDEMO1' });

    s.ws.send(JSON.stringify([3, cmd[1], { status: 'Accepted' }]));
    s.ws.send(JSON.stringify([2, 'st', 'StartTransaction', { connectorId: 1, idTag: 'AXTDEMO1', meterStart: 1000, timestamp: ts }]));
    expect(await s.next()).toEqual([3, 'st', { transactionId: 100500, idTagInfo: { status: 'Accepted' } }]);
    expect(Object.keys(await stub(id).pendingCalls())).toEqual(['await:sess-demo-1']);

    await runInDurableObject(stub(id), async (_obj: ChargerDO, state) => {
      const w = await state.storage.get<{ expiresAt: number }>('await:sess-demo-1');
      await state.storage.put('await:sess-demo-1', { ...w, expiresAt: Date.now() - 1 });
    });
    await runDurableObjectAlarm(stub(id));
    expect(await stub(id).pendingCalls()).toEqual({});
    s.ws.close(1000);
    await settle();
  });

  it('a Rejected RemoteStart fails the session (hold voided by the database)', async () => {
    const id = 'CF-TEST-SIM-REJ';
    fn('ocpp_worker_test_session', id, { ok: true, sessionId: 'sess-rej', idTag: 'AXTREJ', connectorId: 1, limitPhp: 20, pricePerKwh: 20 });
    fn('ocpp_worker_start_failed', id, { ok: true, failed: true }, (b) => b.p_session_id === 'sess-rej' && b.p_error === 'Charger replied Rejected');
    const s = await simLogin(id);
    s.ws.send(JSON.stringify({ type: 'start_test', limitPhp: 20 }));
    const cmd = await s.next();
    await s.next();
    s.ws.send(JSON.stringify([3, cmd[1], { status: 'Rejected' }]));
    await settle();
    expect(await stub(id).pendingCalls()).toEqual({});
    s.ws.close(1000);
    await settle();
  });

  it('an unanswered RemoteStart expires on the alarm and fails the session', async () => {
    const id = 'CF-TEST-SIM-QUIET';
    fn('ocpp_worker_test_session', id, { ok: true, sessionId: 'sess-quiet', idTag: 'AXTQUIET', connectorId: 1, limitPhp: 20, pricePerKwh: 20 });
    fn('ocpp_worker_start_failed', id, { ok: true, failed: true }, (b) => b.p_error === 'Charger did not answer RemoteStartTransaction');
    const s = await simLogin(id);
    s.ws.send(JSON.stringify({ type: 'start_test', limitPhp: 20 }));
    const cmd = await s.next();
    await s.next();
    await runInDurableObject(stub(id), async (_obj: ChargerDO, state) => {
      const key = `call:${cmd[1]}`;
      const p = await state.storage.get<{ expiresAt: number }>(key);
      await state.storage.put(key, { ...p, expiresAt: Date.now() - 1 });
    });
    await runDurableObjectAlarm(stub(id));
    expect(await stub(id).pendingCalls()).toEqual({});
    s.ws.close(1000);
    await settle();
  });

  it('reports a busy connector and an invalid limit without sending anything to the charger', async () => {
    const id = 'CF-TEST-SIM-BUSY';
    fn('ocpp_worker_test_session', id, { ok: false, reason: 'busy' });
    const s = await simLogin(id);
    s.ws.send(JSON.stringify({ type: 'start_test', limitPhp: 50 }));
    expect(await s.next()).toEqual({ type: 'test_session', ok: false, detail: 'Connector already has an active session' });
    s.ws.send(JSON.stringify({ type: 'start_test', limitPhp: 5000 }));
    expect(await s.next()).toMatchObject({ type: 'test_session', ok: false, detail: 'Limit must be 1 to 200 PHP' });
    expect(await stub(id).pendingCalls()).toEqual({});
    s.ws.close(1000);
    await settle();
  });

  it('never reports a start for a charger that is not connected', async () => {
    expect(await stub('CF-TEST-SIM-OFFLINE').remoteStart('sess-x', 'AXTX', 1)).toEqual({ ok: false, detail: 'Charger is offline' });
  });
});
