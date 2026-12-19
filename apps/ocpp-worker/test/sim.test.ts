import { env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import worker from '../src/index';

// Same Node-generated fixture as auth.test.ts (test-only values).
const PASSWORD = 'test-only-pw-Fixture1';
const HASH = 'hmac-sha256$00112233445566778899aabbccddeeff$f5ba54f690acc7c8810e2ea7e597c08c5d2dec8e05ec06a97c23370d3166dee7';
const SUPABASE = 'https://supabase.test';
const KEY = 'sb_secret_test_only';
const ORIGIN = 'https://ocpp.test';
const simEnv = {
  ...env,
  ENVIRONMENT: 'test',
  OCPP_DEV_MODE: 'false',
  OCPP_TEST_CONSOLE: 'true',
  SUPABASE_URL: SUPABASE,
  SUPABASE_SERVICE_ROLE_KEY: KEY,
};

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => fetchMock.assertNoPendingInterceptors());

function registry(identity: string, times = 1) {
  fetchMock
    .get(SUPABASE)
    .intercept({ path: (p) => p.startsWith('/rest/v1/chargers?') && p.includes(`ocpp_identity=eq.${encodeURIComponent(identity)}`) })
    .reply(200, JSON.stringify([{ ocpp_identity: identity, is_simulated: false, charger_credentials: { password_hash: HASH } }]), {
      headers: { 'content-type': 'application/json' },
    })
    .times(times);
}

const req = (path: string, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, { headers }) as Request<unknown, IncomingRequestCfProperties>;

/** Opens /sim/ws and returns a reader that yields each message (parsed JSON) and the close event. */
async function openBridge() {
  const res = await worker.fetch(req('/sim/ws', { Upgrade: 'websocket', Origin: ORIGIN }), simEnv);
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const queue: unknown[] = [];
  const waiters: ((v: unknown) => void)[] = [];
  let closeInfo: { code: number } | null = null;
  const closeWaiters: ((v: { code: number }) => void)[] = [];
  ws.addEventListener('message', (e) => {
    const v = JSON.parse(e.data as string);
    const w = waiters.shift();
    if (w) w(v);
    else queue.push(v);
  });
  ws.addEventListener('close', (e) => {
    closeInfo = { code: e.code };
    closeWaiters.splice(0).forEach((w) => w(closeInfo!));
  });
  return {
    ws,
    next: () => (queue.length ? Promise.resolve(queue.shift()) : new Promise((r) => waiters.push(r))),
    closed: () => (closeInfo ? Promise.resolve(closeInfo) : new Promise<{ code: number }>((r) => closeWaiters.push(r))),
  };
}

describe('browser charger simulator', () => {
  it('serves the page with a simulator banner and a same-origin CSP', async () => {
    const res = await worker.fetch(req('/sim'), simEnv);
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("connect-src 'self' wss://ocpp.test");
    expect(res.headers.get('cache-control')).toContain('no-store');
    const html = await res.text();
    expect(html).toContain('SIMULATOR');
  });

  it('is off (404) when ENVIRONMENT is production even with OCPP_TEST_CONSOLE=true', async () => {
    const prod = { ...simEnv, ENVIRONMENT: 'production' };
    for (const path of ['/test', '/sim']) {
      const r = await worker.fetch(new Request(ORIGIN + path), prod as typeof env);
      expect(r.status).toBe(404);
    }
  });

  it('is off (404) unless OCPP_TEST_CONSOLE=true', async () => {
    const off = { ...simEnv, OCPP_TEST_CONSOLE: 'false' };
    expect((await worker.fetch(req('/sim'), off)).status).toBe(404);
    expect((await worker.fetch(req('/sim/ws', { Upgrade: 'websocket', Origin: ORIGIN }), off)).status).toBe(404);
  });

  it('requires a WebSocket upgrade from the same origin', async () => {
    expect((await worker.fetch(req('/sim/ws'), simEnv)).status).toBe(426);
    expect((await worker.fetch(req('/sim/ws', { Upgrade: 'websocket', Origin: 'https://evil.example' }), simEnv)).status).toBe(403);
    expect((await worker.fetch(req('/sim/ws', { Upgrade: 'websocket' }), simEnv)).status).toBe(403);
  });

  it('refuses identities other than CF-TEST-* without touching the registry', async () => {
    const b = await openBridge();
    b.ws.send(JSON.stringify({ identity: 'CP-REAL-001', password: PASSWORD }));
    expect(await b.next()).toMatchObject({ type: 'error', status: 403 });
    expect((await b.closed()).code).toBe(4403);
  });

  it('passes a wrong password through the normal charger login (401)', async () => {
    registry('CF-TEST-SIM-BAD');
    const b = await openBridge();
    b.ws.send(JSON.stringify({ identity: 'CF-TEST-SIM-BAD', password: 'wrong-password' }));
    expect(await b.next()).toMatchObject({ type: 'error', status: 401 });
    expect((await b.closed()).code).toBe(4401);
  });

  it('logs in like a charger and relays OCPP frames both ways', async () => {
    registry('CF-TEST-SIM-OK');
    const b = await openBridge();
    b.ws.send(JSON.stringify({ identity: 'CF-TEST-SIM-OK', password: PASSWORD }));
    expect(await b.next()).toMatchObject({ type: 'connected', identity: 'CF-TEST-SIM-OK', protocol: 'ocpp1.6' });
    b.ws.send(JSON.stringify([2, 'b1', 'BootNotification', { chargePointVendor: 'AChargeX-Sim', chargePointModel: 'Browser-Sim' }]));
    const boot = (await b.next()) as unknown[];
    expect(boot[0]).toBe(3);
    expect(boot[1]).toBe('b1');
    expect(boot[2]).toMatchObject({ status: 'Accepted' });
    b.ws.send(JSON.stringify([2, 'h1', 'Heartbeat', {}]));
    expect(((await b.next()) as unknown[]).slice(0, 2)).toEqual([3, 'h1']);
    b.ws.close(1000);
  });
});
