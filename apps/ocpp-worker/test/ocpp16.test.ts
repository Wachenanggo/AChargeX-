import { SELF, env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { CLOSE_REPLACED } from '../src/charger-do';
import { FRAME_LOG_SIZE } from '../src/frame-log';
import { checkConfig } from '../src/env';

type Frame = unknown[];

/** Open an OCPP 1.6J socket through the real Worker entrypoint → Durable Object. */
async function connect(identity: string, protocol = 'ocpp1.6') {
  const res = await SELF.fetch(`https://ocpp.test/ocpp/${encodeURIComponent(identity)}`, {
    headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': protocol },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const inbox: Frame[] = [];
  const waiters: ((f: Frame) => void)[] = [];
  let closed: { code: number; reason: string } | undefined;
  ws.addEventListener('message', (e) => {
    const f = JSON.parse(e.data as string) as Frame;
    const w = waiters.shift();
    if (w) w(f);
    else inbox.push(f);
  });
  ws.addEventListener('close', (e) => {
    closed = { code: e.code, reason: e.reason };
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
  const call = async (id: string, action: string, payload: object) => {
    ws.send(JSON.stringify([2, id, action, payload]));
    return next();
  };
  return { res, ws, next, call, closed: () => closed };
}

const stateOf = (identity: string) => env.CHARGER.get(env.CHARGER.idFromName(identity)).getState();

describe('OCPP 1.6J on a Durable Object — connect and heartbeat', () => {
  it('accepts ocpp1.6, boots, heartbeats and persists state in the charger DO', async () => {
    const c = await connect('CP-TEST-001');
    expect(c.res.headers.get('Sec-WebSocket-Protocol')).toBe('ocpp1.6');

    const boot = await c.call('b1', 'BootNotification', { chargePointVendor: 'AChargeX', chargePointModel: 'TestCP', firmwareVersion: '1.0.0' });
    expect(boot[0]).toBe(3);
    expect(boot[1]).toBe('b1');
    const bootRes = boot[2] as { status: string; currentTime: string; interval: number };
    expect(bootRes.status).toBe('Accepted');
    expect(bootRes.interval).toBe(30); // HEARTBEAT_INTERVAL_S from the test bindings
    expect(Number.isNaN(Date.parse(bootRes.currentTime))).toBe(false);

    const hb = await c.call('h1', 'Heartbeat', {});
    expect(hb[0]).toBe(3);
    expect(hb[1]).toBe('h1');
    expect(typeof (hb[2] as { currentTime: string }).currentTime).toBe('string');

    const st = await c.call('s1', 'StatusNotification', { connectorId: 1, status: 'Available', errorCode: 'NoError' });
    expect(st).toEqual([3, 's1', {}]);

    const s = await stateOf('CP-TEST-001');
    expect(s).toMatchObject({
      identity: 'CP-TEST-001',
      protocol: 'ocpp1.6',
      epoch: 1,
      connected: true,
      boot: { vendor: 'AChargeX', model: 'TestCP', firmware: '1.0.0' },
      connectors: { '1': { status: 'Available', errorCode: 'NoError' } },
    });
    expect(s!.lastHeartbeatAt).toBeTruthy();
    c.ws.close(1000, 'done');
  });

  it('routes each identity to its own Durable Object', async () => {
    const a = await connect('CP-TEST-A');
    const b = await connect('CP-TEST-B');
    await a.call('1', 'BootNotification', { chargePointVendor: 'VendA', chargePointModel: 'M' });
    await b.call('1', 'BootNotification', { chargePointVendor: 'VendB', chargePointModel: 'M' });
    expect((await stateOf('CP-TEST-A'))!.boot!.vendor).toBe('VendA');
    expect((await stateOf('CP-TEST-B'))!.boot!.vendor).toBe('VendB');
    a.ws.close(1000);
    b.ws.close(1000);
  });

  it('a reconnect replaces the old socket, and the old socket can no longer change state', async () => {
    const first = await connect('CP-TEST-RECONNECT');
    await first.call('1', 'Heartbeat', {});
    const second = await connect('CP-TEST-RECONNECT');
    await new Promise((r) => setTimeout(r, 50));
    expect(first.closed()?.code).toBe(CLOSE_REPLACED);
    expect((await stateOf('CP-TEST-RECONNECT'))!.epoch).toBe(2);
    const hb = await second.call('2', 'Heartbeat', {});
    expect(hb[0]).toBe(3);
    second.ws.close(1000);
  });

  it('answers unknown or not-yet-ported actions with NotImplemented, never a fake success', async () => {
    const c = await connect('CP-TEST-NOTIMPL');
    const r = await c.call('x1', 'SignCertificate', { csr: 'x' });
    expect(r[0]).toBe(4);
    expect(r[1]).toBe('x1');
    expect(r[2]).toBe('NotImplemented');
    c.ws.close(1000);
  });

  it('never acknowledges a transaction it could not store (no registry → InternalError)', async () => {
    const c = await connect('CP-TEST-NOREG');
    const r = await c.call('t1', 'StartTransaction', { connectorId: 1, idTag: 'TAG', meterStart: 0, timestamp: new Date().toISOString() });
    expect(r.slice(0, 3)).toEqual([4, 't1', 'InternalError']);
    const a = await c.call('t2', 'Authorize', { idTag: 'TAG' });
    expect(a.slice(0, 3)).toEqual([4, 't2', 'InternalError']);
    c.ws.close(1000);
  });

  it('rejects malformed frames and invalid payloads with CALLERROR', async () => {
    const c = await connect('CP-TEST-BAD');
    c.ws.send('not json');
    expect((await c.next()).slice(0, 3)).toEqual([4, '-1', 'ProtocolError']);
    const r = await c.call('v1', 'BootNotification', { chargePointModel: 'NoVendor' });
    expect(r.slice(0, 3)).toEqual([4, 'v1', 'OccurenceConstraintViolation']);
    const s = await c.call('v2', 'StatusNotification', { connectorId: 1, status: 'Exploded', errorCode: 'NoError' });
    expect(s.slice(0, 3)).toEqual([4, 'v2', 'PropertyConstraintViolation']);
    c.ws.close(1000);
  });

  it('marks the charger disconnected when its socket closes', async () => {
    const c = await connect('CP-TEST-CLOSE');
    await c.call('1', 'Heartbeat', {});
    c.ws.close(1000, 'bye');
    await new Promise((r) => setTimeout(r, 50));
    const s = await stateOf('CP-TEST-CLOSE');
    expect(s!.connected).toBe(false);
    expect(s!.disconnectedAt).toBeTruthy();
  });
});

describe('Worker upgrade validation', () => {
  const up = (path: string, protocol: string | null = 'ocpp1.6', base = 'https://ocpp.test') =>
    SELF.fetch(base + path, { headers: { Upgrade: 'websocket', ...(protocol ? { 'Sec-WebSocket-Protocol': protocol } : {}) } });

  it('completes the handshake without a subprotocol and closes at once when none is supported (OCPP-J 1.6 §3.2, tzi-OCTT TC_088)', async () => {
    for (const offer of ['ocpp2.0.1', 'ocpp0.1', null]) {
      const res = await up('/ocpp/CP-SUBPROTO-1', offer);
      expect(res.status).toBe(101);
      expect(res.headers.get('Sec-WebSocket-Protocol')).toBeNull();
      const ws = res.webSocket!;
      const closed = new Promise<number>((resolve) => ws.addEventListener('close', (e) => resolve(e.code)));
      ws.accept();
      expect(await closed).toBe(1002);
    }
    // Nothing reached the charger's Durable Object.
    expect(await stateOf('CP-SUBPROTO-1')).toBeUndefined();
    // A list with one supported entry still picks it.
    const ok = await up('/ocpp/CP-SUBPROTO-2', 'ocpp0.1, ocpp1.6');
    expect(ok.status).toBe(101);
    expect(ok.headers.get('Sec-WebSocket-Protocol')).toBe('ocpp1.6');
    ok.webSocket!.accept();
    ok.webSocket!.close(1000);
  });

  it('rejects bad identities and non-upgrade requests', async () => {
    expect((await up('/ocpp/' + encodeURIComponent('bad identity!'))).status).toBe(400);
    expect((await up('/ocpp/' + 'x'.repeat(49))).status).toBe(400);
    expect((await SELF.fetch('https://ocpp.test/ocpp/CP-1')).status).toBe(426);
    expect((await SELF.fetch('https://ocpp.test/nope')).status).toBe(404);
  });

  it('health reports no secrets', async () => {
    const res = await SELF.fetch('https://ocpp.test/health');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, ocpp: ['ocpp1.6'] });
    expect(JSON.stringify(body)).not.toMatch(/service_role|eyJ/);
  });
});

describe('Production safety (shipped wrangler config values)', () => {
  const prodEnv = { ...env, ENVIRONMENT: 'production', OCPP_DEV_MODE: 'false' };
  const upgrade = (url: string) =>
    new Request(url, { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'ocpp1.6' } }) as Request<unknown, IncomingRequestCfProperties>;

  it('refuses every charger when the Supabase secrets are missing (fail closed)', async () => {
    const res = await worker.fetch(upgrade('https://ocpp.test/ocpp/CP-1'), { ...prodEnv, SUPABASE_URL: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined });
    expect(res.status).toBe(503);
  });

  it('requires TLS outside dev mode', async () => {
    const res = await worker.fetch(upgrade('http://ocpp.test/ocpp/CP-1'), prodEnv);
    expect(res.status).toBe(400);
  });

  it('refuses to serve if dev mode is switched on in production', async () => {
    expect(checkConfig({ ...prodEnv, OCPP_DEV_MODE: 'true' })).toMatchObject({ ok: false });
    const res = await worker.fetch(upgrade('https://ocpp.test/ocpp/CP-1'), { ...prodEnv, OCPP_DEV_MODE: 'true' });
    expect(res.status).toBe(503);
    expect(checkConfig({ ...prodEnv, ENVIRONMENT: 'typo', OCPP_DEV_MODE: 'true' })).toMatchObject({ ok: false });
  });
});

describe('tzi-OCTT trigger API when not switched on', () => {
  it('does not exist (404), even with a plausible token', async () => {
    const r = await SELF.fetch('https://ocpp.test/__octt/test-only-trigger-token-0123456789abcdef/api/octt/1.6/CF-TEST-OCTT-16-SP1/reset', {
      method: 'POST',
      body: '{"type":"Soft"}',
    });
    expect(r.status).toBe(404);
  });
});

describe('registry URL policy', () => {
  it('requires https, except a loopback test stub in development dev mode', async () => {
    const { registryUrlAllowed } = await import('../src/env');
    const dev = { ENVIRONMENT: 'development', OCPP_DEV_MODE: 'true' };
    const ok = (over: Record<string, string>) => registryUrlAllowed({ ...env, ...over } as never);
    expect(ok({ ...dev, SUPABASE_URL: 'https://x.supabase.co' })).toBe(true);
    expect(ok({ ...dev, SUPABASE_URL: 'http://127.0.0.1:54321' })).toBe(true);
    expect(ok({ ...dev, SUPABASE_URL: 'http://localhost:54321/' })).toBe(true);
    expect(ok({ ...dev, SUPABASE_URL: 'http://localhost.evil.test' })).toBe(false);
    expect(ok({ ...dev, SUPABASE_URL: 'http://127.0.0.1@evil.test' })).toBe(false);
    expect(ok({ ...dev, SUPABASE_URL: 'http://x.supabase.co' })).toBe(false);
    expect(ok({ ENVIRONMENT: 'preview', OCPP_DEV_MODE: 'true', SUPABASE_URL: 'http://127.0.0.1:54321' })).toBe(false);
    expect(ok({ ENVIRONMENT: 'development', OCPP_DEV_MODE: 'false', SUPABASE_URL: 'http://127.0.0.1:54321' })).toBe(false);
    expect(ok({ ENVIRONMENT: 'production', OCPP_DEV_MODE: 'false', SUPABASE_URL: 'http://127.0.0.1:54321' })).toBe(false);
  });
});

describe('operator message log', () => {
  const logOf = (identity: string) => env.CHARGER.get(env.CHARGER.idFromName(identity)).frameLog();

  it('keeps both directions in order, without heartbeats', async () => {
    const c = await connect('CP-LOG-1');
    await c.call('b1', 'BootNotification', { chargePointVendor: 'V', chargePointModel: 'M' });
    await c.call('h1', 'Heartbeat', {});
    await c.call('s1', 'StatusNotification', { connectorId: 1, status: 'Available', errorCode: 'NoError' });
    c.ws.send('{not json');
    await c.next();
    const log = await logOf('CP-LOG-1');
    expect(log.map((l) => l.direction)).toEqual(['in', 'out', 'in', 'out', 'in', 'out']);
    expect(log[0].frame).toContain('BootNotification');
    expect(log[3].frame).toBe('[3,"s1",{}]');
    expect(log[4].frame).toBe('(unreadable message, 9 characters)');
    expect(log.some((l) => l.frame.includes('h1'))).toBe(false);
    c.ws.close(1000);
  });

  it('keeps only the newest messages', async () => {
    const c = await connect('CP-LOG-2');
    for (let i = 0; i < FRAME_LOG_SIZE / 2 + 5; i++) await c.call(`s${i}`, 'StatusNotification', { connectorId: 1, status: 'Available', errorCode: 'NoError' });
    const log = await logOf('CP-LOG-2');
    expect(log).toHaveLength(FRAME_LOG_SIZE);
    expect(log[0].frame).toContain('"s5"');
    expect(log.at(-1)!.frame).toBe(`[3,"s${FRAME_LOG_SIZE / 2 + 4}",{}]`);
    c.ws.close(1000);
  });
});
