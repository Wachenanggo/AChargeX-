/**
 * Browser E2E: the built web app in Cloudflare mode (VITE_CHARGING_API_URL set).
 * The Worker API is mocked here (fake, checked per request); Node is unreachable.
 * Proves: routing to the Worker, Bearer token sent, no prices sent, honest offline
 * status, start → live → stop → receipt → history → wallet, and layouts at 5 widths.
 */
import { chromium, type Page, type Route } from 'playwright';
import { mkdirSync } from 'node:fs';

const APP = process.env.APP_URL ?? 'http://localhost:4173';
const OUT = process.env.SHOTS ?? 'e2e-shots';
mkdirSync(OUT, { recursive: true });

const CF = 'https://cf.test';
const NODE = 'https://node.test';
const SB = 'https://abcdefghijklmnopqrst.supabase.co';
const USER = '11111111-2222-4333-8444-555555555555';
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64url({ alg: 'HS256' })}.${b64url({ sub: USER, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

const results: string[] = [];
const fail: string[] = [];
const check = (ok: boolean, what: string) => (ok ? results : fail).push(what);

const now = new Date().toISOString();
const testStation = {
  id: 'st-cf-test-001', name: 'CF test station', address: 'Test bench', city: 'Davao City', lat: 7.07, lng: 125.61,
  listingStatus: 'draft', openingHours: 'Open 24 hours', is24h: true, access: 'private', amenities: [], isDemo: true, testOnly: true,
  source: 'ocpp', updatedAt: now,
  chargers: [{ id: 'ch-cf-test-001', stationId: 'st-cf-test-001', ocppIdentity: 'CF-TEST-001', isSimulated: false, connected: true, commissioned: false }],
  connectors: [{ id: 'co-cf-test-001-1', chargerId: 'ch-cf-test-001', ocppConnectorId: 1, label: 'CF-TEST-001-1', type: 'Type2', current: 'AC', powerKw: 7.4, status: 'Available', statusUpdatedAt: now, tariffId: 'test-price' }],
  tariffs: [{ id: 'test-price', pricePerKwh: 20, label: 'DEMO test price' }],
};
const offlineStation = {
  ...testStation, id: 'st-real-1', name: 'Real station (charger offline)', listingStatus: 'approved', isDemo: false, testOnly: undefined, access: 'public',
  chargers: [{ ...testStation.chargers[0], id: 'ch-r1', stationId: 'st-real-1', ocppIdentity: 'CP-REAL-1', commissioned: true, connected: false }],
  connectors: [{ ...testStation.connectors[0], id: 'co-r1', chargerId: 'ch-r1', status: 'Offline', tariffId: 't-r1' }],
  tariffs: [{ id: 't-r1', pricePerKwh: 25 }],
};

// --- fake Worker state ---
let session: any = null;
let payment: any = null;
let gets = 0;
const nodeHits: string[] = [];
const cfCalls: { method: string; path: string; auth: string | null; body?: any }[] = [];

async function cfRoute(route: Route) {
  const req = route.request();
  const url = new URL(req.url());
  const method = req.method();
  const auth = req.headers()['authorization'] ?? null;
  const body = req.postData() ? JSON.parse(req.postData()!) : undefined;
  cfCalls.push({ method, path: url.pathname + url.search, auth, body });
  const cors = { 'access-control-allow-origin': new URL(APP).origin, 'access-control-allow-headers': 'Authorization, Content-Type, X-Demo-Role, X-Demo-Token', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
  const send = (status: number, data: unknown) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(data) });
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  const p = url.pathname;
  if (p === '/api/config') return send(200, { demoMode: false, supabaseConfigured: true, backend: 'cloudflare', ocppUrl: 'wss://cf.test/ocpp', demoOnLive: false, paymentProviders: [{ id: 'demo', name: 'DEMO payment (no real money)', short: 'DEMO', enabled: true, isDemo: true }] });
  if (p === '/api/stations') return send(200, [testStation, offlineStation]);
  if (p.startsWith('/api/stations/')) return send(200, [testStation, offlineStation].find((s) => p.endsWith(s.id)) ?? null);
  if (auth !== `Bearer ${JWT}`) return send(401, { error: 'Sign in to continue.', code: 'unauthenticated' });
  if (p === '/api/sessions' && method === 'POST') {
    payment = { id: 'pay-1', userId: USER, sessionId: 'sess-1', provider: 'demo', state: 'authorized', holdAmount: body.limitPhp, idempotencyKey: 'u:x', isDemo: true, createdAt: now, updatedAt: now };
    session = { id: 'sess-1', userId: USER, stationId: testStation.id, connectorId: body.connectorId, chargerIdentity: 'CF-TEST-001', state: 'starting', limitPhp: body.limitPhp, pricePerKwh: 20, paymentTransactionId: 'pay-1', energyWh: 0, powerW: 0, costPhp: 0, isSimulated: false, createdAt: now };
    return send(200, session);
  }
  const detail = () => ({ session, payment, station: { id: testStation.id, name: testStation.name, address: testStation.address, city: testStation.city }, connector: testStation.connectors[0] });
  if (p === '/api/sessions/sess-1' && method === 'GET') {
    gets++;
    if (session.state === 'starting' && gets >= 2) Object.assign(session, { state: 'charging', ocppTransactionId: '42', startedAt: now, energyWh: 1500, powerW: 7000, costPhp: 30 });
    else if (session.state === 'stopping') {
      Object.assign(session, { state: 'completed', stoppedAt: new Date().toISOString(), stopReason: 'Remote', energyWh: 1500, costPhp: 30 });
      Object.assign(payment, { state: 'captured', capturedAmount: 30 });
    }
    return send(200, detail());
  }
  if (p === '/api/sessions/sess-1/stop' && method === 'POST') {
    session.state = 'stopping';
    return send(200, session);
  }
  if (p === '/api/sessions' && method === 'GET') return send(200, session ? [{ ...session, isDemoPayment: true }] : []);
  if (p === '/api/payments') return send(200, payment ? [payment] : []);
  return send(404, { error: 'Not found.', code: 'not_found' });
}

async function setup(page: Page) {
  await page.route(`${CF}/**`, cfRoute);
  await page.route(`${NODE}/**`, (r) => {
    nodeHits.push(new URL(r.request().url()).pathname);
    return r.abort('connectionrefused');
  });
  await page.route(`${SB}/**`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await page.addInitScript(([jwt, user]) => {
    localStorage.setItem('ax.onboarded', '1');
    localStorage.setItem('sb-abcdefghijklmnopqrst-auth-token', JSON.stringify({
      access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r',
      user: { id: user, aud: 'authenticated', role: 'authenticated', email: 'driver@example.test', app_metadata: { role: 'driver' }, user_metadata: { full_name: 'Test Driver' } },
    }));
  }, [JWT, USER]);
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await setup(page);

  await page.goto(`${APP}/station/st-cf-test-001?connector=co-cf-test-001-1`);
  await page.getByText('CF test station').first().waitFor({ timeout: 15000 });
  check(true, 'test station rendered from the Worker list');
  check(cfCalls.some((c) => c.path === '/api/stations' && c.auth === `Bearer ${JWT}`), 'station list requested from the Worker with the customer token');
  check(await page.getByText(/DEMO/i).first().isVisible(), 'DEMO label visible on the test station');

  // start
  await page.getByRole('button', { name: /Charge on/ }).click();
  await page.waitForURL(/\/charge\//, { timeout: 10000 });
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: /start|pay|authorize|hold/i }).last().click();
  await page.waitForURL(/\/session\/sess-1/, { timeout: 10000 });
  const post = cfCalls.find((c) => c.method === 'POST' && c.path === '/api/sessions');
  check(!!post && post.auth === `Bearer ${JWT}`, 'POST /api/sessions went to the Worker with the Bearer token');
  check(!!post && post.body.provider === 'demo' && typeof post.body.idempotencyKey === 'string' && !('pricePerKwh' in post.body) && !('costPhp' in post.body), 'start body: connector, limit, provider, idempotency key only (no price/total)');

  await page.getByText('CONNECTING TO CHARGER').waitFor({ timeout: 10000 });
  check(true, 'live page shows CONNECTING while starting');
  await page.getByText('CHARGING IN PROGRESS').waitFor({ timeout: 15000 });
  check(true, 'live page switched to CHARGING after the server reported StartTransaction');
  await page.screenshot({ path: `${OUT}/live-390.png`, fullPage: true });

  // stop
  await page.getByRole('button', { name: 'Stop charging' }).first().click();
  await page.getByRole('button', { name: 'Stop charging' }).last().click();
  check(cfCalls.some((c) => c.method === 'POST' && c.path === '/api/sessions/sess-1/stop' && c.auth === `Bearer ${JWT}`), 'stop sent to the Worker with the Bearer token');
  await page.getByText('Charging complete').waitFor({ timeout: 20000 });
  check(await page.getByText('DEMO RECEIPT · NO REAL PAYMENT WAS MADE').isVisible(), 'receipt is labelled DEMO, no real payment');
  const receiptText = await page.textContent('body');
  check(/1\.5/.test(receiptText ?? '') && /30\.00/.test(receiptText ?? ''), 'receipt shows 1.5 kWh and ₱30.00 from the server');
  await page.screenshot({ path: `${OUT}/receipt-390.png`, fullPage: true });

  await page.goto(`${APP}/sessions`);
  await page.getByText(/30\.00/).first().waitFor({ timeout: 10000 });
  check(true, 'session history lists the completed session');
  check(await page.getByText('DEMO').first().isVisible(), 'history marks the DEMO-paid session');
  await page.goto(`${APP}/wallet`);
  await page.getByText('Transactions').waitFor({ timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/wallet-390.png`, fullPage: true });
  const wallet = (await page.textContent('main')) ?? '';
  check(/30\.00/.test(wallet) && !/Hold active/.test(wallet), 'wallet shows the captured ₱30.00, no active hold');

  // honest offline status for a real station
  await page.goto(`${APP}/station/st-real-1?connector=co-r1`);
  await page.getByText('Real station (charger offline)').first().waitFor({ timeout: 10000 });
  const body = (await page.textContent('body')) ?? '';
  check(/offline/i.test(body), 'offline real charger shown as offline');
  check(await page.getByRole('button', { name: /Charge on/ }).isDisabled(), 'start disabled for the offline charger');

  const customerOnNode = nodeHits.filter((p) => /^\/api\/(sessions|payments|stations$|config)/.test(p));
  check(customerOnNode.length === 0, `no customer charging call went to Node (node hits: ${[...new Set(nodeHits)].join(', ') || 'none'})`);
  check(errors.length === 0, `no page errors ${errors.join(' | ')}`);

  // responsive screenshots
  for (const w of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width: w, height: w < 768 ? 800 : 900 });
    for (const [name, path] of [['station', '/station/st-cf-test-001'], ['setup', '/charge/co-cf-test-001-1'], ['find', '/find']] as const) {
      await page.goto(`${APP}${path}`);
      await page.waitForTimeout(800);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 1, `${name} @${w}px: no horizontal overflow (${overflow}px)`);
      await page.screenshot({ path: `${OUT}/${name}-${w}.png` });
    }
  }

  await browser.close();
  console.log(results.map((r) => `PASS ${r}`).join('\n'));
  console.log(fail.map((r) => `FAIL ${r}`).join('\n'));
  console.log(`\n${results.length} passed, ${fail.length} failed`);
  process.exit(fail.length ? 1 : 0);
})().catch((e) => {
  console.error('E2E error:', e.message);
  console.log(results.map((r) => `PASS ${r}`).join('\n'));
  console.log(fail.map((r) => `FAIL ${r}`).join('\n'));
  process.exit(1);
});
