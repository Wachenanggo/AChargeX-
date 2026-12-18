/** Test-only tzi-OCTT trigger API and SIM-OCTT-* charger login on the Node reference CSMS. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import WebSocket from 'ws';
import { once } from 'node:events';
import { RpcEndpoint } from '@achargex/shared';
import { createOcppServer } from './app';
import { loadConfig } from './config';

const TOKEN = 'test-only-octt-token-0123456789abcdef';
const PASSWORD = 'octt-test-password-16+';
let app: ReturnType<typeof createOcppServer>;
let port = 0;

const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');
const post = (path: string, body: unknown = {}, token = TOKEN) =>
  fetch(`http://127.0.0.1:${port}/__octt/${token}/api/octt${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function open(identity: string, headers: Record<string, string>) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ocpp/${identity}`, ['ocpp1.6'], { headers });
  const status = await new Promise<number>((resolve) => {
    ws.once('open', () => resolve(101));
    ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
    ws.once('error', () => resolve(0));
  });
  return { ws, status };
}

beforeAll(async () => {
  app = createOcppServer({
    port: 0, demoMode: true, simulator: false, simSpeed: 1, allowUnregistered: true, publicAppUrl: 'http://x',
    heartbeatS: 60, corsOrigin: '*', allowDemoPaymentOnReal: false, quiet: true, octt: { token: TOKEN, chargerPassword: PASSWORD },
  });
  port = await app.start();
});
afterAll(async () => app.stop());

describe('tzi-OCTT on the Node CSMS (test-only)', () => {
  it('seeds SIM-OCTT-16-SP1 as a simulated charger on a draft DEMO station', () => {
    const f = app.store.findCharger('SIM-OCTT-16-SP1')!;
    expect(f.charger.isSimulated).toBe(true);
    expect(f.station.listingStatus).toBe('draft');
    expect(f.station.isDemo).toBe(true);
    expect(app.store.chargerSecrets.get('SIM-OCTT-16-SP1')).not.toContain(PASSWORD);
  });

  it('lets the OCTT charger log in with Basic auth only with the right password', async () => {
    expect((await open('SIM-OCTT-16-SP1', { authorization: basic('SIM-OCTT-16-SP1', 'wrong-password-xxxx') })).status).toBe(401);
    expect((await open('SIM-OCTT-16-SP1', {})).status).toBe(401);
    expect((await open('SIM-OCTT-UNKNOWN', { authorization: basic('SIM-OCTT-UNKNOWN', PASSWORD) })).status).toBe(404);
    expect((await open('SIM-OTHER-1', { authorization: basic('SIM-OTHER-1', PASSWORD) })).status).toBe(403);
  });

  it('sends the CALL through the trigger API and returns the station reply', async () => {
    const { ws, status } = await open('SIM-OCTT-16-SP1', { authorization: basic('SIM-OCTT-16-SP1', PASSWORD) });
    expect(status).toBe(101);
    const rpc = new RpcEndpoint({ send: (t) => ws.send(t), defaultTimeoutMs: 3000 });
    ws.on('message', (d) => void rpc.receive(d.toString()));
    let got: unknown;
    rpc.handle('Reset', (p) => ((got = p), { status: 'Accepted' }));
    rpc.handle('UnlockConnector', () => {
      throw new Error('boom'); // RpcEndpoint answers CALLERROR InternalError
    });
    await rpc.call('BootNotification', { chargePointVendor: 'tzi', chargePointModel: 'OCTT' });

    const r = await post('/1.6/SIM-OCTT-16-SP1/reset', { type: 'Hard' });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'Accepted' });
    expect(got).toEqual({ type: 'Hard' });

    const e = await post('/1.6/SIM-OCTT-16-SP1/unlock-connector', { connectorId: 1 });
    expect(e.status).toBe(502);

    ws.close();
    await once(ws, 'close');
  });

  it('refuses wrong tokens (404), non-OCTT stations, unknown actions and offline stations', async () => {
    expect((await post('/1.6/SIM-OCTT-16-SP1/reset', {}, 'x'.repeat(40))).status).toBe(404);
    expect((await post('/1.6/SIM-MTN-B131/reset', {})).status).toBe(403);
    expect((await post('/1.6/SIM-OCTT-16-SP1/data-transfer', {})).status).toBe(501);
    expect((await post('/create-token', { token_id: 'X', status: 'Blocked' })).status).toBe(501);
    await new Promise((r) => setTimeout(r, 50));
    expect((await post('/1.6/SIM-OCTT-16-SP1/reset', { type: 'Soft' })).status).toBe(409);
  });
});

describe('tzi-OCTT configuration', () => {
  const base = { OCTT_TRIGGERS: 'true', OCTT_TRIGGER_TOKEN: TOKEN, OCTT_CHARGER_PASSWORD: PASSWORD };
  it('is off unless requested', () => {
    expect(loadConfig({}).octt).toBeUndefined();
    expect(loadConfig(base).octt).toEqual({ token: TOKEN, chargerPassword: PASSWORD });
  });
  it('requires a long token and password', () => {
    expect(() => loadConfig({ ...base, OCTT_TRIGGER_TOKEN: 'short' })).toThrow(/OCTT_TRIGGER_TOKEN/);
    expect(() => loadConfig({ ...base, OCTT_CHARGER_PASSWORD: 'short' })).toThrow(/OCTT_CHARGER_PASSWORD/);
  });
  it('is refused in production mode', () => {
    expect(() =>
      loadConfig({ ...base, DEMO_MODE: 'false', CORS_ORIGIN: 'https://a.example', PUBLIC_APP_URL: 'https://a.example', SIMULATOR: 'false' }),
    ).toThrow(/OCTT_TRIGGERS/);
  });
  it('is ignored by the server outside demo mode even if passed directly', async () => {
    const live = createOcppServer({
      port: 0, demoMode: false, simulator: false, simSpeed: 1, allowUnregistered: false, publicAppUrl: 'http://x',
      heartbeatS: 60, corsOrigin: 'http://x', allowDemoPaymentOnReal: false, quiet: true, octt: { token: TOKEN, chargerPassword: PASSWORD },
    });
    const p = await live.start();
    const r = await fetch(`http://127.0.0.1:${p}/__octt/${TOKEN}/api/octt/1.6/SIM-OCTT-16-SP1/reset`, { method: 'POST', body: '{}' });
    expect(r.status).toBe(404);
    expect(live.store.findCharger('SIM-OCTT-16-SP1')).toBeUndefined();
    await live.stop();
  });
});
