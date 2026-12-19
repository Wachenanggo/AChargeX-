// Browser E2E of the sandbox payment flow on the real local stack (migration 0012).
// Run by scripts/e2e/control-integration.sh when WEB_E2E=1 (not directly): it reuses the
// station, charger identity and driver from control-integration.mjs (E2E_STATE file), the
// Worker under `wrangler dev`, PostgREST and Postgres, and the built web app on :5173.
// Walks, in Chromium: charge setup → GCash (DEMO sandbox) → redirect to the Worker's checkout
// page → Pay → back on the live session → the scripted charger gets RemoteStart → charging →
// stop → settlement job → receipt shows the captured amount and the unused prepayment refund.
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const W = process.env.WORKER;
const APP = process.env.APP_URL ?? 'http://localhost:5173';
const STATE = process.env.E2E_STATE;
const OUT = process.env.SHOTS ?? 'e2e-shots';
const SB_KEY = process.env.SB_STORAGE_KEY;
if (!W || !STATE || !SB_KEY) throw new Error('run via scripts/e2e/control-integration.sh with WEB_E2E=1');
mkdirSync(OUT, { recursive: true });
const st = JSON.parse(readFileSync(STATE, 'utf8'));

const passed = [];
const failed = [];
const check = (ok, what) => {
  (ok ? passed : failed).push(what);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function charger(identity) {
  const ws = new WebSocket(`${W.replace(/^http/, 'ws')}/ocpp/${encodeURIComponent(identity)}`, ['ocpp1.6']);
  const inbox = [];
  const waiting = new Map();
  ws.onmessage = (m) => {
    const f = JSON.parse(String(m.data));
    if (f[0] === 3 || f[0] === 4) waiting.get(f[1])?.(f);
    else if (f[0] === 2) inbox.push(f);
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('charger socket failed'));
  });
  let n = 0;
  return {
    open,
    send: (action, payload) =>
      new Promise((res) => {
        const id = `b${++n}`;
        waiting.set(id, res);
        ws.send(JSON.stringify([2, id, action, payload]));
      }),
    async nextCall(action, ms = 15_000) {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
        const i = inbox.findIndex((f) => f[2] === action);
        if (i >= 0) return inbox.splice(i, 1)[0];
      }
      return null;
    },
    reply: (f, payload) => ws.send(JSON.stringify([3, f[1], payload])),
    close: () => ws.close(1000),
  };
}

const cp = charger(st.identity);
await cp.open;
await cp.send('BootNotification', { chargePointVendor: 'E2E', chargePointModel: 'Browser-1' });
await cp.send('StatusNotification', { connectorId: 1, errorCode: 'NoError', status: 'Available', timestamp: new Date().toISOString() });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.addInitScript(([key, jwt, user]) => {
  localStorage.setItem('ax.onboarded', '1');
  localStorage.setItem(key, JSON.stringify({
    access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r',
    user: { id: user, aud: 'authenticated', role: 'authenticated', email: 'driver@example.test', app_metadata: {}, user_metadata: { full_name: 'E2E driver' } },
  }));
}, [SB_KEY, st.driverJwt, st.driverId]);

try {
  await page.goto(`${APP}/charge/${st.connectorId}`);
  const gcash = page.getByRole('radio', { name: /GCash/ });
  await gcash.waitFor({ timeout: 20000 });
  check(await page.getByText('Sandbox checkout — no real money moves').first().isVisible(), 'charge setup offers GCash as a sandbox checkout, no real money');
  await gcash.click();
  await page.getByRole('radio', { name: /^₱200/ }).first().click();
  await page.getByRole('checkbox').check();
  await page.screenshot({ path: `${OUT}/pay-setup-390.png`, fullPage: true });
  await page.getByRole('button', { name: /Pay ₱200 & start/ }).click();

  await page.waitForURL(/\/pay\/sandbox\/sbx_/, { timeout: 15000 });
  check(new URL(page.url()).origin === new URL(W).origin, 'redirected to the Worker\'s sandbox checkout page');
  const body = (await page.textContent('body')) ?? '';
  check(body.includes('DEMO') && body.includes('₱200.00'), 'checkout page is labelled DEMO and shows ₱200.00');
  check(!(await cp.nextCall('RemoteStartTransaction', 500)), 'no RemoteStart while the payment is pending');
  await page.screenshot({ path: `${OUT}/pay-checkout-390.png`, fullPage: true });
  await page.getByRole('button', { name: /^Pay/ }).click();

  await page.waitForURL(/localhost:5173\/session\//, { timeout: 15000 });
  const sessionId = new URL(page.url()).pathname.split('/').pop();
  check(true, `back on the live session after paying (${sessionId})`);
  const rs = await cp.nextCall('RemoteStartTransaction');
  check(!!rs && rs[3].connectorId === 1, 'payment confirmed by the signed webhook → charger receives RemoteStartTransaction');
  cp.reply(rs, { status: 'Accepted' });
  const stx = await cp.send('StartTransaction', { connectorId: 1, idTag: rs[3].idTag, meterStart: 0, timestamp: new Date().toISOString() });
  const tx = stx[2]?.transactionId;
  await cp.send('MeterValues', { connectorId: 1, transactionId: tx, meterValue: [{ timestamp: new Date().toISOString(), sampledValue: [{ value: '1500', measurand: 'Energy.Active.Import.Register', unit: 'Wh' }] }] });
  await page.getByText('CHARGING IN PROGRESS').waitFor({ timeout: 20000 });
  check(true, 'live page shows CHARGING after StartTransaction');
  await page.screenshot({ path: `${OUT}/pay-live-390.png`, fullPage: true });

  await page.getByRole('button', { name: 'Stop charging' }).first().click();
  await page.getByRole('button', { name: 'Stop charging' }).last().click();
  const stop = await cp.nextCall('RemoteStopTransaction');
  check(!!stop && stop[3].transactionId === tx, 'Stop in the app → charger receives RemoteStopTransaction');
  cp.reply(stop, { status: 'Accepted' });
  await cp.send('StopTransaction', { transactionId: tx, meterStop: 2000, timestamp: new Date().toISOString(), reason: 'Remote' });
  await page.getByText('Charging complete').waitFor({ timeout: 20000 });
  check(await page.getByText('DEMO RECEIPT · NO REAL PAYMENT WAS MADE').isVisible(), 'receipt is labelled DEMO (sandbox, no real payment)');
  check(await page.getByText('settling with the payment provider').first().isVisible(), 'before the job runs the receipt says the payment is settling');

  // Settlement job (cron in production; triggered here through wrangler's --test-scheduled).
  await fetch(`${W}/__scheduled?cron=*/5+*+*+*+*`);
  // 2 kWh × ₱24 = ₱48.00 charged; ₱152.00 unused prepayment returned. The page polls every 5 s.
  await page.getByText('Unused prepayment ₱152.00 · refunded').first().waitFor({ timeout: 20000 });
  const receipt = (await page.textContent('body')) ?? '';
  check(/48\.00/.test(receipt) && !receipt.includes('settling with the payment provider'), 'after settlement: ₱48.00 charged, no longer settling');
  check(true, 'receipt shows the ₱152.00 unused prepayment refunded');
  await page.screenshot({ path: `${OUT}/pay-receipt-390.png`, fullPage: true });
  for (const w of [320, 768, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(200);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check(over <= 0, `receipt has no horizontal overflow at ${w} px (${over})`);
    await page.screenshot({ path: `${OUT}/pay-receipt-${w}.png`, fullPage: true });
  }

  // RFID card (migration 0013): link it in Account, start with "Tap my card", tap on the charger.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${APP}/account`);
  await page.getByRole('heading', { name: 'Charging cards', exact: true }).waitFor({ timeout: 15000 });
  await page.getByLabel('Card number').fill('04 e2 e2 02');
  await page.getByLabel('Name (optional)').fill('Blue card');
  await page.getByRole('button', { name: 'Link card' }).click();
  await page.getByText('•••• E202 · Active').waitFor({ timeout: 10000 });
  check(!(await page.textContent('body'))?.includes('04E2E202'), 'linked card shown by its last 4 characters only');
  await page.screenshot({ path: `${OUT}/cards-account-390.png`, fullPage: true });
  await page.goto(`${APP}/charge/${st.connectorId}`);
  await page.getByRole('radio', { name: /DEMO payment/ }).click();
  const tap = page.getByRole('radio', { name: /Tap my card · Blue card/ });
  await tap.waitFor({ timeout: 10000 });
  check(true, 'charge setup offers "Tap my card" with the DEMO hold');
  await tap.click();
  await page.getByRole('radio', { name: /^₱200/ }).first().click();
  await page.getByRole('checkbox').check();
  await page.screenshot({ path: `${OUT}/cards-setup-390.png`, fullPage: true });
  await page.getByRole('button', { name: /Authorize ₱200 & start/ }).click();
  await page.waitForURL(/\/session\//, { timeout: 15000 });
  await page.getByText('TAP YOUR CARD', { exact: true }).waitFor({ timeout: 10000 });
  check(await page.getByText(/Tap your card on the charger within [45]:\d\d/).isVisible(), 'live page asks for the card with a countdown');
  check(!(await cp.nextCall('RemoteStartTransaction', 800)), 'no RemoteStart while waiting for the card');
  await page.screenshot({ path: `${OUT}/cards-live-390.png`, fullPage: true });
  const ta = await cp.send('Authorize', { idTag: '04E2E202' });
  check(ta[2]?.idTagInfo?.status === 'Accepted', 'tap → Authorize Accepted');
  const ctx2 = await cp.send('StartTransaction', { connectorId: 1, idTag: '04E2E202', meterStart: 10000, timestamp: new Date().toISOString() });
  check(ctx2[2]?.idTagInfo?.status === 'Accepted', 'StartTransaction with the card → Accepted');
  await page.getByText('CHARGING IN PROGRESS').waitFor({ timeout: 20000 });
  check(true, 'live page switches to CHARGING after the tap');
  await cp.send('StopTransaction', { transactionId: ctx2[2].transactionId, meterStop: 10500, timestamp: new Date().toISOString(), reason: 'Local' });
  await page.getByText('Charging complete').waitFor({ timeout: 20000 });
  check(/12\.00/.test((await page.textContent('body')) ?? ''), 'card session receipt: 0.5 kWh × ₱24 = ₱12.00');
  check(errors.length === 0, `no page errors (${errors.join(' | ')})`);
} catch (e) {
  check(false, `flow aborted: ${e.message}`);
  await page.screenshot({ path: `${OUT}/pay-failure.png`, fullPage: true }).catch(() => {});
} finally {
  cp.close();
  await browser.close();
}

console.log(`RESULT ${passed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
