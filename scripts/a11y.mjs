// Accessibility check of the real rendered app: axe-core (WCAG 2.1 A and AA) plus keyboard checks.
// Usage: node scripts/a11y.mjs <baseUrl>     (same servers as screens.mjs: web preview + Node service)
// It finds many problems, but it does not prove conformance: a person still has to try a screen reader.
import { createRequire } from 'node:module';
import { axeProblems } from './axe.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.argv[2] ?? 'http://localhost:4173';
const cfg = await fetch(`${base}/api/config`).then((r) => r.json()).catch(() => null);
if (typeof cfg?.demoMode !== 'boolean') { console.error(`✗ ${base} is not an AChargeX server`); process.exit(1); }

const ROUTES = [
  ['welcome', '/welcome', null], ['signin', '/signin', null], ['signup', '/signup', null], ['privacy', '/privacy', null],
  ['home', '/', 'driver'], ['find', '/find', 'driver'], ['find-list', '/find?view=list', 'driver'], ['station', '/station/stn-matina', 'driver'],
  ['charge', '/charge/con-mtn-b131-1', 'driver'], ['sessions', '/sessions', 'driver'], ['garage', '/garage', 'driver'], ['wallet', '/wallet', 'driver'],
  ['scan', '/scan', 'driver'], ['account', '/account', 'driver'], ['trip', '/trip', 'driver'], ['costs', '/costs', 'driver'],
  ['network', '/network', 'owner'], ['network-stations', '/network/stations', 'owner'], ['network-station', '/network/stations/stn-matina', 'owner'],
  ['network-new', '/network/stations/new', 'owner'], ['network-sessions', '/network/sessions', 'owner'],
  ['control', '/control', 'admin'], ['control-chargers', '/control/chargers', 'admin'], ['control-charger', '/control/chargers/SIM-MTN-B131', 'admin'],
  ['control-sessions', '/control/sessions', 'admin'], ['control-approvals', '/control/approvals', 'admin'], ['control-alerts', '/control/alerts', 'admin'],
  ['control-payments', '/control/payments', 'admin'], ['control-audit', '/control/audit', 'admin'], ['control-access', '/control/access', 'admin'],
];
const VIEWPORTS = [[390, 844], [768, 1024], [1024, 768]];

const browser = await chromium.launch();
const problems = [];
let checks = 0;
const bad = (what) => problems.push(what);

async function open(ctx, path, user) {
  const page = await ctx.newPage();
  await page.addInitScript((u) => {
    localStorage.setItem('ax.onboarded', '1');
    if (u) localStorage.setItem('ax.demoUser', JSON.stringify({ id: `demo-${u}`, name: 'Maria Santos', email: 'maria@example.ph', role: u, isDemo: true }));
  }, user);
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(900);
  return page;
}
const context = async (w, h) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, serviceWorkers: 'block', reducedMotion: 'reduce' });
  await ctx.route('https://tile.openstreetmap.org/**', (r) => r.abort());
  return ctx;
};

async function axe(page, name) {
  checks++;
  if ((await page.locator('main').count()) !== 1) bad(`${name}: needs exactly one main landmark`);
  for (const x of await axeProblems(page)) bad(`${name}: ${x}`);
}

/** Tabs through the page. Every stop must be visible and must look different when focused. */
async function keyboard(page, name) {
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  const seen = new Set();
  for (let i = 0; i < 150; i++) {
    await page.keyboard.press('Tab');
    const s = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      el.dataset.a11y ??= String((window.__n = (window.__n ?? 0) + 1));
      const look = (e) => { const c = getComputedStyle(e); return [c.outlineStyle === 'none' ? '' : `${c.outlineWidth}${c.outlineColor}`, c.boxShadow, c.borderColor, c.backgroundColor].join('|'); };
      const r = el.getBoundingClientRect();
      // A wrapper may carry the ring (fields), so compare up to three ancestors.
      const chain = [el, el.parentElement, el.parentElement?.parentElement].filter(Boolean);
      const on = chain.map(look);
      el.blur();
      const off = chain.map(look);
      el.focus({ preventScroll: true });
      return { n: el.dataset.a11y, tag: el.outerHTML.slice(0, 120), shown: r.width > 0 && r.height > 0, ring: on.some((x, k) => x !== off[k]), map: !!el.closest('.leaflet-container') };
    });
    if (!s || seen.has(s.n)) break;
    seen.add(s.n);
    if (!s.shown) bad(`${name}: focus lands on something invisible: ${s.tag}`);
    else if (!s.ring && !s.map) bad(`${name}: no visible focus: ${s.tag}`);
  }
  checks++;
  if (seen.size < 2) bad(`${name}: keyboard reaches only ${seen.size} control(s)`);
}

/** Tab until `target` has focus. Fails when the keyboard cannot reach it. */
async function tabTo(page, target, what) {
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`keyboard cannot reach ${what}`);
}

/** Station → connector → limit → start → stop → receipt, without a pointer. DEMO simulator only. */
async function chargeByKeyboard(w, h, turn) {
  const name = `keyboard charge@${w}x${h}`;
  const ctx = await context(w, h);
  try {
    let page;
    let free;
    // Each run starts at another station, so that they do not compete for a connector.
    const stations = ['stn-lanang', 'stn-bgc', 'stn-matina', 'stn-qc', 'stn-bajada', 'stn-cebu', 'stn-makati'];
    for (const id of [...stations.slice(turn * 2), ...stations.slice(0, turn * 2)]) {
      await page?.close();
      page = await open(ctx, `/station/${id}`, 'driver');
      free = page.locator('[role="radiogroup"][aria-label="Choose a connector"] button:not([disabled])').first();
      if (await free.count()) break;
    }
    const press = async (target, what, key = 'Enter') => { await target.waitFor({ timeout: 10000 }).catch(() => { throw new Error(`${what} did not appear`); }); await tabTo(page, target, what); await page.keyboard.press(key); };
    await press(free, 'a free connector');
    await press(page.getByRole('button', { name: /Charge on -\d/ }), 'the charge button');
    await page.waitForURL(/\/charge\//);
    await press(page.getByRole('radio', { name: /₱200/ }), 'the ₱200 limit');
    await page.keyboard.press('ArrowRight');
    if ((await page.getByRole('radio', { name: /₱500/ }).getAttribute('aria-checked')) !== 'true') bad(`${name}: arrow keys do not change the limit`);
    await page.keyboard.press('ArrowLeft');
    await press(page.getByRole('checkbox'), 'the agreement', 'Space');
    await press(page.getByRole('button', { name: /Authorize ₱200 & start/ }), 'the start button');
    await page.waitForURL(/\/session\//);
    await page.getByText('CHARGING IN PROGRESS').waitFor({ timeout: 20000 });
    await axe(page, `live session@${w}`);
    await press(page.getByRole('button', { name: 'Stop charging' }), 'the stop button');
    await press(page.getByRole('dialog').getByRole('button', { name: 'Stop charging' }), 'the stop confirmation');
    await page.getByText('Charging complete').waitFor({ timeout: 20000 });
    await page.waitForTimeout(500);
    await axe(page, `receipt@${w}`);
    checks++;
  } catch (e) {
    bad(`${name}: ${e.message.split('\n')[0]}`);
  } finally {
    await ctx.close();
  }
}
// First, so that the pages below have sessions and payments to show.
await Promise.all(VIEWPORTS.map(([w, h], i) => chargeByKeyboard(w, h, i)));

await Promise.all(VIEWPORTS.map(async ([w, h]) => {
  const ctx = await context(w, h);
  for (const [name, path, user] of ROUTES) {
    const page = await open(ctx, path, user);
    await axe(page, `${name}@${w}`);
    if (w !== 768) await keyboard(page, `${name}@${w}`);
    await page.close();
  }
  await ctx.close();
}));

// A request that fails must be shown as a failure. It must never look like "you have none", and money must not read ₱0.00.
await Promise.all([
  ['/wallet', 'driver', 'payments', /No transactions yet/], ['/sessions', 'driver', 'sessions', /No sessions yet/], ['/', 'driver', 'sessions', /No completed sessions/],
  ['/network', 'owner', 'stations?scope=mine', /Register your first station/], ['/network/sessions', 'owner', 'network/sessions', /No sessions yet/],
  ['/control/sessions', 'admin', 'control/sessions', /No sessions\./], ['/control/alerts', 'admin', 'control/alerts', /No alerts/],
  ['/control', 'admin', 'control/alerts', /No open alerts/], ['/control/payments', 'admin', 'control/payments', /No transactions yet|₱0\.00/],
  ['/control/audit', 'admin', 'control/audit', /No audited actions/], ['/control/approvals', 'admin', 'stations?scope=all', /Nothing waiting|All approved chargers/],
].map(async ([path, user, call, claim]) => {
  const ctx = await context(1024, 768);
  await ctx.route((u) => `${u.pathname}${u.search}`.startsWith(`/api/${call}`), (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"test failure"}' }));
  const page = await open(ctx, path, user);
  const text = await page.locator('main').innerText();
  checks++;
  if (!/Could not load/.test(text)) bad(`failed request on ${path}: no error is shown`);
  if (claim.test(text)) bad(`failed request on ${path}: the page still claims "${text.match(claim)[0]}"`);
  await axe(page, `failed request ${path}`);
  await ctx.close();
}));

// Dialog: opened by keyboard, focus inside, page behind it unreachable, Escape gives focus back.
{
  const ctx = await context(1024, 768);
  const page = await open(ctx, '/control/chargers/SIM-MTN-B131', 'admin');
  const opener = page.getByRole('button', { name: /reset/i }).first();
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.waitFor({ timeout: 5000 });
  await axe(page, 'dialog');
  const state = await page.evaluate(() => ({ inside: !!document.activeElement?.closest('[role=dialog]'), behind: !!document.querySelector('#main')?.closest('[inert]') }));
  if (!state.inside) bad('dialog: focus did not move into it');
  if (!state.behind) bad('dialog: the page behind it is not inert');
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    if (!(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]')))) { bad('dialog: Tab leaves it'); break; }
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  if (await dialog.count()) bad('dialog: Escape does not close it');
  if (!(await opener.evaluate((el) => el === document.activeElement))) bad('dialog: focus does not return to the button that opened it');
  if (await page.evaluate(() => !!document.querySelector('[inert]'))) bad('dialog: the page stays inert after closing');

  // Segmented control: arrow keys move and select, Tab leaves the group.
  await page.goto(`${base}/control/sessions`);
  const radios = page.getByRole('radiogroup').first().getByRole('radio');
  await radios.first().focus();
  await page.keyboard.press('ArrowRight');
  if ((await radios.nth(1).getAttribute('aria-checked')) !== 'true' || !(await radios.nth(1).evaluate((el) => el === document.activeElement))) bad('segmented: ArrowRight does not select the next option');
  await page.keyboard.press('Home');
  if ((await radios.first().getAttribute('aria-checked')) !== 'true') bad('segmented: Home does not select the first option');
  await page.keyboard.press('Tab');
  if (await page.evaluate(() => document.activeElement?.getAttribute('role') === 'radio')) bad('segmented: Tab stays in the group');
  checks += 2;
  await ctx.close();
}
await browser.close();
for (const p of problems) console.log(`✗ ${p}`);
console.log(`${checks} checks, ${problems.length} problem(s)`);
process.exitCode = problems.length ? 1 : 0;
