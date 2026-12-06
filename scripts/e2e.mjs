// UI end-to-end flows against a running stack (OCPP service + web).
// Usage: node scripts/e2e.mjs <baseUrl> <outDir>
// Env: DEMO_STAFF_PASSCODE — needed when the server locks staff roles (public demo).
// Safe to run against a shared live server: it picks any free connector.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const base = process.argv[2] ?? 'http://localhost:4173';
// API origin when the website is hosted separately (GitHub Pages/Vercel + VITE_API_URL).
const apiBase = (process.env.API_URL || base).replace(/\/$/, '');
const out = process.argv[3] ?? 'screenshots/e2e';
mkdirSync(out, { recursive: true });

const PASS = process.env.DEMO_STAFF_PASSCODE || '';
const cfgRes = await fetch(`${apiBase}/api/config`).catch(() => null);
const cfg = cfgRes && cfgRes.ok ? await cfgRes.json().catch(() => null) : null;
if (!cfg || typeof cfg.demoMode !== 'boolean') {
  console.error(`✗ ${base} is not an AChargeX server (no valid /api/config)`);
  process.exit(1);
}
let staffToken = null;
if (cfg.demoStaffLocked && PASS) {
  const r = await fetch(`${apiBase}/api/demo/unlock`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode: PASS }) });
  if (!r.ok) {
    console.error('✗ DEMO_STAFF_PASSCODE was rejected by the server');
    process.exit(1);
  }
  staffToken = (await r.json()).token;
}

const browser = await chromium.launch();
const as = async (role, id, viewport = { width: 390, height: 844 }) => {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: 'block', hasTouch: true });
  await ctx.route('https://tile.openstreetmap.org/**', (r) => r.fulfill({ status: 404, body: '' }));
  await ctx.addInitScript(([role, id, token]) => {
    localStorage.setItem('ax.onboarded', '1');
    localStorage.setItem('ax.demoUser', JSON.stringify({ id, name: 'Maria Santos', email: 'maria@example.ph', role, isDemo: true }));
    if (token) localStorage.setItem('ax.demoStaffToken', token);
  }, [role, id, ['owner', 'operator', 'admin'].includes(role) ? staffToken : null]);
  return ctx;
};

/** Open stations until one has a selectable (Available, online) connector; select it. */
const STATIONS = ['stn-lanang', 'stn-bgc', 'stn-matina', 'stn-qc', 'stn-bajada', 'stn-cebu', 'stn-makati'];
async function pickFreeConnector(page) {
  for (const id of STATIONS) {
    await page.goto(`${base}/station/${id}`, { waitUntil: 'networkidle' });
    const free = page.locator('[role="radiogroup"][aria-label="Choose a connector"] button:not([disabled])').first();
    if (await free.count()) {
      await free.click();
      return id;
    }
  }
  throw new Error('No free connector on any demo station (other testers may be using them all)');
}
const step = (m) => console.log('✓', m);
let failed = false;

try {
  // ---------- Driver: station → connector → limit → authorize → live → stop → receipt
  const ctx = await as('driver', 'demo-driver');
  const p = await ctx.newPage();
  const st = await pickFreeConnector(p);
  await p.getByRole('button', { name: /Charge on -\d/ }).click();
  await p.waitForURL(/\/charge\//);
  step(`connector selected at ${st} → charge setup`);
  await p.getByRole('radio', { name: /₱500/ }).click();
  await p.getByRole('checkbox').check();
  await p.screenshot({ path: `${out}/1-charge-setup.png` });
  await p.getByRole('button', { name: /Authorize ₱500 & start/ }).click();
  await p.waitForURL(/\/session\//);
  step('authorized → live session page');
  await p.getByText('CHARGING IN PROGRESS').waitFor({ timeout: 20000 });
  await p.waitForFunction(() => {
    const el = [...document.querySelectorAll('span')].find((s) => s.textContent?.trim().match(/^\d+\.\d{2}$/) && s.className.includes('text-[44px]'));
    return el && parseFloat(el.textContent) > 0.05;
  }, null, { timeout: 30000 });
  await p.waitForTimeout(2500);
  await p.screenshot({ path: `${out}/2-live-session.png` });
  step('live telemetry from simulator MeterValues/TransactionEvent (kWh > 0)');
  await p.getByRole('button', { name: 'Stop charging' }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Stop charging' }).click();
  await p.getByText('Charging complete').waitFor({ timeout: 20000 });
  await p.waitForTimeout(500);
  await p.screenshot({ path: `${out}/3-receipt.png`, fullPage: true });
  const total = await p.locator('section[aria-label="Receipt"] .num').first().textContent();
  step(`stop → StopTransaction → receipt (total ${total})`);
  await ctx.close();

  // ---------- Guest cannot start
  const g = await as('guest', 'guest');
  const gp = await g.newPage();
  await pickFreeConnector(gp);
  const label = await gp.getByRole('button', { name: /Sign in to charge/ }).textContent();
  step(`guest sees "${label?.trim()}"`);
  await g.close();

  // ---------- Revoked QR
  const q = await as('driver', 'demo-driver');
  const qp = await q.newPage();
  await qp.goto(`${base}/q/demo_revoked_example_qr01`, { waitUntil: 'networkidle' });
  await qp.getByText(/withdrawn/).waitFor();
  step('revoked QR shows withdrawn message');
  await qp.goto(`${base}/q/demo_axmtnb1311_qr0001`, { waitUntil: 'networkidle' });
  await qp.waitForURL(/\/station\/stn-matina\?connector=con-mtn-b131-1/);
  step('valid QR resolves to station + connector (no session started)');
  await q.close();

  // ---------- Staff lock (public demo): admin header without a token must be refused
  if (cfg.demoStaffLocked) {
    const r = await fetch(`${apiBase}/api/control/overview`, { headers: { 'x-demo-role': 'admin' } });
    if (r.status !== 403) throw new Error(`staff lock not enforced: got ${r.status}`);
    step('staff lock: admin role without passcode token → 403');
    if (!staffToken) {
      console.log('- skipping Control test (set DEMO_STAFF_PASSCODE to include it)');
      throw Object.assign(new Error('skip'), { skip: true });
    }
  }

  // ---------- Control: soft reset confirmed by simulator CALLRESULT
  const a = await as('admin', 'demo-admin', { width: 1440, height: 900 });
  const ap = await a.newPage();
  await ap.goto(`${base}/control/chargers/SIM-CEB-D060`, { waitUntil: 'networkidle' });
  await ap.getByRole('button', { name: /Soft reset/ }).click();
  await ap.getByRole('dialog').getByRole('button', { name: 'Send to charger' }).click();
  await ap.getByText('Accepted', { exact: true }).first().waitFor({ timeout: 15000 });
  await ap.waitForTimeout(3500);
  await ap.screenshot({ path: `${out}/4-control-reset.png` });
  step('Control soft reset → Accepted (from charger CALLRESULT)');
  await a.close();

  // ---------- Network → Control: owner registers a station, admin approves, drivers can see it
  const stName = `E2E Test Station ${Date.now().toString(36)}`;
  const o = await as('owner', 'demo-owner', { width: 390, height: 844 });
  const op = await o.newPage();
  await op.goto(`${base}/network/stations/new`, { waitUntil: 'networkidle' });
  await op.getByLabel('Station name').fill(stName);
  await op.getByLabel('Street address').fill('123 Test Avenue');
  await op.getByRole('button', { name: /Continue/ }).click(); // → Location (default pin is valid)
  await op.getByRole('button', { name: /Continue/ }).click(); // → Chargers (one Type 2 by default)
  await op.getByRole('button', { name: /Continue/ }).click(); // → Review
  await op.getByRole('button', { name: 'Save draft station' }).click();
  await op.getByText('Connect your chargers').waitFor({ timeout: 10000 });
  const ocppUrl = await op.locator('code').first().textContent();
  if (!/\/ocpp\/AX-/.test(ocppUrl ?? '')) throw new Error(`credentials card has no OCPP URL (got ${ocppUrl})`);
  await op.screenshot({ path: `${out}/5-owner-credentials.png`, fullPage: true });
  step(`owner registered "${stName}" → connection card shows ${ocppUrl}`);
  await op.getByRole('button', { name: 'Continue to station' }).click();
  await op.getByRole('button', { name: 'Submit for review' }).click();
  await op.getByText('Pending review').first().waitFor({ timeout: 10000 });
  step('owner submitted the station for review');
  await o.close();

  const ad = await as('admin', 'demo-admin', { width: 1440, height: 900 });
  const adp = await ad.newPage();
  await adp.goto(`${base}/control/approvals`, { waitUntil: 'networkidle' });
  const row = adp.locator('li', { hasText: stName });
  await row.getByRole('button', { name: /Approve listing/ }).click();
  await adp.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
  await adp.locator('li', { hasText: stName }).getByRole('button', { name: 'Suspend' }).waitFor({ timeout: 10000 });
  await adp.screenshot({ path: `${out}/6-control-approvals.png` });
  step('admin approved the listing in Control → Approvals');
  await ad.close();

  const dv = await as('driver', 'demo-driver');
  const dvp = await dv.newPage();
  await dvp.goto(`${base}/find?view=list&q=${encodeURIComponent(stName)}`, { waitUntil: 'networkidle' });
  await dvp.getByText(stName).first().waitFor({ timeout: 10000 });
  step('approved station is visible to drivers in Find (charging stays disabled until the charger connects and is commissioned)');
  await dv.close();
} catch (e) {
  if (!e.skip) {
    failed = true;
    console.error('✗', e.message);
  }
}
await browser.close();
process.exit(failed ? 1 : 0);
