// E2E: the real /sim page in Chromium against a mock CSMS that speaks the /sim/ws bridge protocol.
// Run from the repo root: npx tsx scripts/e2e/sim-page.ts (needs playwright + ws).
import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { chromium } from 'playwright';
import { simPage } from '../../apps/ocpp-worker/src/sim-page.ts';

const frames: unknown[][] = [];
const demoRequests: any[] = [];
let sock: WebSocket | null = null;
const waiters: { pred: (f: unknown[]) => boolean; res: (f: unknown[]) => void }[] = [];
let seq = 0;
const csmsPending = new Map<string, (f: unknown[]) => void>();

function waitFor(pred: (f: unknown[]) => boolean, ms = 8000): Promise<unknown[]> {
  const hit = frames.find(pred);
  if (hit) return Promise.resolve(hit);
  return new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout waiting for frame')), ms);
    waiters.push({ pred, res: (f) => { clearTimeout(t); res(f); } });
  });
}
const callFrame = (action: string, extra: (p: any) => boolean = () => true) => (f: unknown[]) => f[0] === 2 && f[2] === action && extra(f[3]);
function csmsCall(action: string, payload: unknown): Promise<unknown[]> {
  const id = 'csms-' + ++seq;
  return new Promise((res) => { csmsPending.set(id, res); sock!.send(JSON.stringify([2, id, action, payload])); });
}

let nextTx = 500;
const server = http.createServer(async (req, res) => {
  const r = simPage(new URL(req.url!, 'http://' + req.headers.host));
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(await r.text());
});
const wss = new WebSocketServer({ server, path: '/sim/ws' });
wss.on('connection', (ws) => {
  ws.once('message', (m) => {
    const login = JSON.parse(String(m));
    if (login.identity !== 'CF-TEST-E2E' || login.password !== 'pw-e2e') { ws.send(JSON.stringify({ type: 'error', status: 401, detail: 'Unauthorized' })); ws.close(4401); return; }
    sock = ws;
    ws.send(JSON.stringify({ type: 'connected', identity: login.identity, protocol: 'ocpp1.6' }));
    ws.on('message', (d) => {
      const parsed = JSON.parse(String(d));
      if (!Array.isArray(parsed)) {
        if (parsed.type === 'start_test') {
          demoRequests.push(parsed);
          ws.send(JSON.stringify([2, 'csms-demo', 'RemoteStartTransaction', { connectorId: 1, idTag: 'DEMOTAG' }]));
          ws.send(JSON.stringify({ type: 'test_session', ok: true, sessionId: 's1', idTag: 'DEMOTAG', connectorId: 1, limitPhp: parsed.limitPhp, pricePerKwh: 20 }));
        }
        return;
      }
      const f = parsed as unknown[];
      frames.push(f);
      for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].pred(f)) waiters.splice(i, 1)[0].res(f);
      if (f[0] === 3 || f[0] === 4) { csmsPending.get(f[1] as string)?.(f); return; }
      const [, id, action, p] = f as [number, string, string, any];
      const ok = (payload: unknown) => ws.send(JSON.stringify([3, id, payload]));
      switch (action) {
        case 'BootNotification': return ok({ status: 'Accepted', currentTime: new Date().toISOString(), interval: 60 });
        case 'Authorize': return ok({ idTagInfo: { status: p.idTag === 'GOOD' ? 'Accepted' : 'Invalid' } });
        case 'StartTransaction': return ok({ transactionId: nextTx++, idTagInfo: { status: p.idTag === 'GOOD' || p.idTag === 'REMOTE' || p.idTag === 'DEMOTAG' ? 'Accepted' : 'Invalid' } });
        case 'StopTransaction': return ok({});
        default: return ok(action === 'Heartbeat' ? { currentTime: new Date().toISOString() } : {});
      }
    });
  });
});

const checks: string[] = [];
const check = (name: string, cond: boolean) => { if (!cond) throw new Error('FAILED: ' + name); checks.push(name); };

server.listen(0, async () => {
  const port = (server.address() as any).port;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await page.goto(`http://127.0.0.1:${port}/sim`);
    // Wrong password first.
    await page.fill('#id', 'CF-TEST-E2E');
    await page.fill('#pw', 'nope');
    await page.click('#connect');
    await page.waitForSelector('#log >> text=Login refused: HTTP 401');
    check('wrong password shows login refused', true);

    await page.fill('#pw', 'pw-e2e');
    await page.click('#connect');
    const boot = await waitFor(callFrame('BootNotification'));
    check('boot vendor', (boot[3] as any).chargePointVendor === 'AChargeX-Sim');
    await waitFor(callFrame('StatusNotification', (p) => p.connectorId === 0));
    await waitFor(callFrame('StatusNotification', (p) => p.connectorId === 1 && p.status === 'Available'));
    await page.waitForSelector('#conn:has-text("booted")');
    check('boot + status 0/1 Available', true);

    // Faster meter samples for the test.
    const cc = await csmsCall('ChangeConfiguration', { key: 'MeterValueSampleInterval', value: '2' });
    check('ChangeConfiguration accepted', (cc[2] as any).status === 'Accepted');

    await page.click('#plug');
    await waitFor(callFrame('StatusNotification', (p) => p.status === 'Preparing'));
    // Invalid tag: Authorize refused, no StartTransaction.
    await page.fill('#tag', 'BAD');
    await page.click('#start');
    await waitFor(callFrame('Authorize', (p) => p.idTag === 'BAD'));
    await page.waitForSelector('#log >> text=Authorize: Invalid');
    check('invalid idTag does not start', !frames.some(callFrame('StartTransaction')));

    await page.fill('#tag', 'GOOD');
    await page.click('#start');
    const start = await waitFor(callFrame('StartTransaction', (p) => p.idTag === 'GOOD'));
    const meterStart = (start[3] as any).meterStart as number;
    await waitFor(callFrame('StatusNotification', (p) => p.status === 'Charging'));
    const mv1 = await waitFor(callFrame('MeterValues', (p) => p.transactionId === 500));
    const reg = (f: unknown[]) => Number((f[3] as any).meterValue[0].sampledValue.find((s: any) => s.measurand === 'Energy.Active.Import.Register').value);
    check('meter register rises above meterStart', reg(mv1) > meterStart);
    const mv2 = await waitFor(callFrame('MeterValues', (p) => p.transactionId === 500 && true), 8000).then(() =>
      waitFor((f) => f[0] === 2 && f[2] === 'MeterValues' && f !== mv1 && reg(f) > reg(mv1)));
    check('meter register monotonic', reg(mv2) > reg(mv1));

    // RemoteStop for the wrong transaction is rejected, the right one stops with reason Remote.
    const bad = await csmsCall('RemoteStopTransaction', { transactionId: 999 });
    check('RemoteStop wrong tx rejected', (bad[2] as any).status === 'Rejected');
    const rs = await csmsCall('RemoteStopTransaction', { transactionId: 500 });
    check('RemoteStop accepted', (rs[2] as any).status === 'Accepted');
    const stop = await waitFor(callFrame('StopTransaction', (p) => p.transactionId === 500));
    check('stop reason Remote', (stop[3] as any).reason === 'Remote');
    check('meterStop >= last sample', (stop[3] as any).meterStop >= reg(mv2));
    await waitFor(callFrame('StatusNotification', (p) => p.status === 'Finishing'));

    await page.click('#unplug');
    await waitFor(callFrame('StatusNotification', (p) => p.status === 'Available' && frames.indexOf(p) === -1 || true));

    // DEMO test charge button: the page asks the server, the server sends RemoteStart.
    await page.selectOption('#limit', '20');
    await page.click('#demo');
    const demoStart = await waitFor(callFrame('StartTransaction', (p) => p.idTag === 'DEMOTAG'));
    check('DEMO button sends start_test with the chosen limit', demoRequests.length === 1 && demoRequests[0].limitPhp === 20);
    check('DEMO RemoteStart answered and transaction started', frames.some((f) => f[0] === 3 && f[1] === 'csms-demo' && (f[2] as any).status === 'Accepted') && !!demoStart);
    await page.waitForSelector('#log >> text=DEMO session created');
    const demoTx = nextTx - 1;
    const ds = await csmsCall('RemoteStopTransaction', { transactionId: demoTx });
    check('DEMO session stopped remotely', (ds[2] as any).status === 'Accepted');
    await waitFor(callFrame('StopTransaction', (p) => p.transactionId === demoTx));
    await page.click('#unplug');
    await waitFor((f) => f[0] === 2 && f[2] === 'StatusNotification' && (f[3] as any).status === 'Available' && frames.indexOf(f) > frames.findIndex(callFrame('StopTransaction', (p) => p.transactionId === demoTx)));

    // RemoteStart from the CSMS.
    const rst = await csmsCall('RemoteStartTransaction', { connectorId: 1, idTag: 'REMOTE' });
    check('RemoteStart accepted', (rst[2] as any).status === 'Accepted');
    await waitFor(callFrame('StartTransaction', (p) => p.idTag === 'REMOTE'));
    const again = await csmsCall('RemoteStartTransaction', { connectorId: 1, idTag: 'REMOTE' });
    check('second RemoteStart while charging rejected', (again[2] as any).status === 'Rejected');

    const gc = await csmsCall('GetConfiguration', { key: ['HeartbeatInterval', 'Nope'] });
    check('GetConfiguration known/unknown', (gc[2] as any).unknownKey[0] === 'Nope' && (gc[2] as any).configurationKey[0].value === '60');
    const ni = await csmsCall('UpdateFirmware', { location: 'x', retrieveDate: new Date().toISOString() });
    check('unsupported command -> NotImplemented CALLERROR', ni[0] === 4 && ni[2] === 'NotImplemented');

    // Fault while charging stops with reason Other and reports Faulted.
    await page.click('#fault');
    const fstop = await waitFor(callFrame('StopTransaction', (p) => p.reason === 'Other'));
    check('fault stops transaction', !!fstop);
    await waitFor(callFrame('StatusNotification', (p) => p.status === 'Faulted' && p.errorCode === 'GroundFailure'));
    check('faulted status reported', true);

    check('no page errors', errors.length === 0);
    await page.screenshot({ path: 'e2e-shots/sim-e2e.png', fullPage: true });
    console.log('E2E PASSED ' + checks.length + ' checks:\n - ' + checks.join('\n - '));
  } catch (e) {
    console.log('E2E FAILED', e, '\npage errors:', errors, '\nframes:', frames.map((f) => JSON.stringify(f).slice(0, 140)).join('\n'));
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
    wss.close();
    process.exit();
  }
});
