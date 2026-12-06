/**
 * Charging failure paths against a scripted "real" charger (not the simulator):
 * registered by an owner, Basic-auth connection, admin approval + commissioning.
 * Covers: start rejected, accepted-but-never-started (timeout), cancel before start,
 * stop rejected then retried, idempotent retry, disconnect mid-session.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import WebSocket from 'ws';
import { once } from 'node:events';
import { RpcEndpoint, type ChargingSession, type PaymentTransaction } from '@achargex/shared';
import { createOcppServer } from './app';

let app: ReturnType<typeof createOcppServer>;
let base = '';
let port = 0;
let stationId = '';
let connectorId = '';
let cred: { identity: string; password: string };

const mode = { start: 'Accepted' as 'Accepted' | 'Rejected', startTx: true, stop: 'Accepted' as 'Accepted' | 'Rejected' };
let ws: WebSocket;
let rpc: RpcEndpoint;

const api = async (path: string, role: string, init: RequestInit = {}) => {
  const r = await fetch(base + path, { ...init, headers: { 'content-type': 'application/json', 'x-demo-role': role } });
  return { status: r.status, body: (await r.json()) as any };
};
const now = () => new Date().toISOString();
async function waitFor<T>(fn: () => Promise<T | undefined | false>, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('waitFor timed out');
}
const session = async (id: string) => (await api(`/api/sessions/${id}`, 'driver')).body as { session: ChargingSession; payment?: PaymentTransaction };
let keyN = 0;
const start = (key = `fail-key-${++keyN}-${Date.now()}`) =>
  api('/api/sessions', 'driver', { method: 'POST', body: JSON.stringify({ connectorId, limitPhp: 200, provider: 'demo', idempotencyKey: key }) });

/** Connect the scripted charger (OCPP 1.6J) and report Available. */
async function connectCharger() {
  ws = new WebSocket(`ws://127.0.0.1:${port}/ocpp/${cred.identity}`, ['ocpp1.6'], {
    headers: { authorization: 'Basic ' + Buffer.from(`${cred.identity}:${cred.password}`).toString('base64') },
  });
  rpc = new RpcEndpoint({ send: (t) => ws.readyState === WebSocket.OPEN && ws.send(t), defaultTimeoutMs: 5000 });
  ws.on('message', (d) => void rpc.receive(d.toString()));
  rpc.handle('RemoteStartTransaction', (p) => {
    if (mode.start === 'Rejected') return { status: 'Rejected' };
    if (mode.startTx) {
      setTimeout(async () => {
        const r = await rpc.call('StartTransaction', { connectorId: 1, idTag: p.idTag, meterStart: 1000, timestamp: now() });
        await rpc.call('StatusNotification', { connectorId: 1, status: 'Charging', errorCode: 'NoError' });
        await rpc.call('MeterValues', {
          connectorId: 1,
          transactionId: r.transactionId,
          meterValue: [{ timestamp: now(), sampledValue: [{ value: '1500', measurand: 'Energy.Active.Import.Register', unit: 'Wh' }] }],
        });
      }, 30);
    }
    return { status: 'Accepted' };
  });
  rpc.handle('RemoteStopTransaction', (p) => {
    if (mode.stop === 'Rejected') return { status: 'Rejected' };
    setTimeout(async () => {
      await rpc.call('StopTransaction', { transactionId: p.transactionId, meterStop: 1800, timestamp: now(), reason: 'Remote' });
      await rpc.call('StatusNotification', { connectorId: 1, status: 'Available', errorCode: 'NoError' });
    }, 30);
    return { status: 'Accepted' };
  });
  await once(ws, 'open');
  await rpc.call('BootNotification', { chargePointVendor: 'TestVendor', chargePointModel: 'Scripted-1' });
  await rpc.call('StatusNotification', { connectorId: 1, status: 'Available', errorCode: 'NoError' });
}

beforeAll(async () => {
  app = createOcppServer({
    port: 0, demoMode: true, simulator: false, simSpeed: 1, allowUnregistered: false, publicAppUrl: 'http://x',
    heartbeatS: 60, corsOrigin: '*', quiet: true,
    allowDemoPaymentOnReal: true, // test-only: lets the demo wallet pay on this scripted "real" charger
    startTimeoutMs: 600,
  });
  port = await app.start();
  base = `http://127.0.0.1:${port}`;

  const created = await api('/api/stations', 'owner', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Failure Path Station', address: 'Test Ave', city: 'Davao City', lat: 7.08, lng: 125.6, is24h: true,
      chargers: [{ vendor: 'TestVendor', ocppVersion: '1.6', connectors: [{ type: 'Type2', current: 'AC', powerKw: 22, pricePerKwh: 25 }] }],
    }),
  });
  stationId = created.body.station.id;
  connectorId = created.body.station.connectors[0].id;
  cred = created.body.credentials[0];
  expect((await api(`/api/stations/${stationId}/status`, 'owner', { method: 'POST', body: JSON.stringify({ to: 'pending' }) })).status).toBe(200);
  expect((await api(`/api/stations/${stationId}/status`, 'admin', { method: 'POST', body: JSON.stringify({ to: 'approved' }) })).status).toBe(200);
  await connectCharger();
  const chargerId = created.body.station.chargers[0].id;
  expect((await api(`/api/stations/${stationId}/chargers/${chargerId}/commission`, 'admin', { method: 'POST' })).status).toBe(200);
}, 20000);

afterAll(async () => {
  ws?.close();
  await app?.stop();
});

describe('charging failure paths (scripted real charger)', () => {
  it('charger rejects the start → session failed, hold voided', async () => {
    mode.start = 'Rejected';
    const r = await start();
    expect(r.status).toBe(200);
    const d = await waitFor(async () => {
      const x = await session(r.body.id);
      return x.session.state === 'failed' && x.payment?.state === 'voided' ? x : undefined;
    });
    expect(d.session.error).toMatch(/rejected the start/i);
    mode.start = 'Accepted';
  });

  it('charger accepts but never starts → times out as failed, hold voided', async () => {
    mode.startTx = false;
    const r = await start();
    expect(r.body.state).toBe('starting');
    const d = await waitFor(async () => {
      const x = await session(r.body.id);
      return x.session.state === 'failed' ? x : undefined;
    }, 5000);
    expect(d.session.error).toMatch(/did not start/i);
    expect(d.payment?.state).toBe('voided');
  });

  it('driver cancels while starting → cancelled, hold voided', async () => {
    mode.startTx = false;
    const r = await start();
    expect(r.body.state).toBe('starting');
    const stop = await api(`/api/sessions/${r.body.id}/stop`, 'driver', { method: 'POST' });
    expect(stop.status).toBe(200);
    const d = await session(r.body.id);
    expect(d.session.state).toBe('cancelled');
    expect(d.payment?.state).toBe('voided');
    mode.startTx = true;
  });

  it('same idempotency key twice → same session and a single hold', async () => {
    mode.start = 'Rejected';
    const key = `idem-${Date.now()}`;
    const a = await start(key);
    const b = await start(key);
    expect(b.body.id).toBe(a.body.id);
    const pays = ((await api('/api/payments', 'driver')).body as PaymentTransaction[]).filter((p) => p.idempotencyKey === key);
    expect(pays).toHaveLength(1);
    mode.start = 'Accepted';
  });

  it('charger rejects the stop → still charging with an error; retry stops and captures', async () => {
    mode.startTx = true;
    const r = await start();
    await waitFor(async () => ((await session(r.body.id)).session.energyWh > 0 ? true : undefined));
    mode.stop = 'Rejected';
    await api(`/api/sessions/${r.body.id}/stop`, 'driver', { method: 'POST' });
    const rejected = await waitFor(async () => {
      const x = await session(r.body.id);
      return x.session.state === 'charging' && x.session.error ? x : undefined;
    });
    expect(rejected.session.error).toMatch(/rejected the stop/i);
    mode.stop = 'Accepted';
    await api(`/api/sessions/${r.body.id}/stop`, 'driver', { method: 'POST' });
    const done = await waitFor(async () => {
      const x = await session(r.body.id);
      return x.session.state === 'completed' ? x : undefined;
    });
    expect(done.session.energyWh).toBe(800); // meterStop 1800 − meterStart 1000
    expect(done.payment?.state).toBe('captured');
    expect(done.payment?.capturedAmount).toBeCloseTo(20, 2); // 0.8 kWh × ₱25
  });

  it('charger disconnects mid-session → critical alert and connector Offline', async () => {
    await waitFor(async () => ((await api(`/api/stations/${stationId}`, 'driver')).body.connectors[0].status === 'Available' ? true : undefined));
    const r = await start();
    await waitFor(async () => ((await session(r.body.id)).session.state === 'charging' ? true : undefined));
    ws.terminate();
    const alert = await waitFor(async () => {
      const list = (await api('/api/control/alerts', 'admin')).body as { severity: string; message: string; chargerIdentity?: string }[];
      return list.find((a) => a.severity === 'critical' && a.chargerIdentity === cred.identity && /disconnected with 1 active/.test(a.message));
    });
    expect(alert).toBeTruthy();
    const st = (await api(`/api/stations/${stationId}`, 'driver')).body;
    expect(st.connectors[0].status).toBe('Offline');
    expect(st.chargers[0].connected).toBe(false);
  });
});
