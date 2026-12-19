/**
 * Probes a deployed Worker with every call the web app makes (packages/shared/src/web-worker-calls.ts).
 * Read-only for the server's data: without a session every state-changing call is refused (401) before a
 * handler runs, and the public calls are reads. Sends no credentials.
 *
 *   npx tsx scripts/verify-worker-routes.mts https://achargex-ocpp.achargex.workers.dev [https://achargex.pages.dev]
 *
 * Checks:
 * - public calls (config, station list/detail, QR resolve) answer and are never the router's 404 "Not found.";
 * - signed-in calls answer 401 without a session (the Worker owns the prefix and gates it);
 * - an unknown path gives the router's 404 (so the checks above can fail);
 * - CORS: the app origin (2nd argument) is allowed, a localhost origin is not (production mode only).
 * Without a session this cannot tell a missing signed-in route from a present one (auth runs first); that part is
 * covered by apps/ocpp-worker/test/registry/web-contract.test.ts on the bundle's source.
 */
import { WEB_WORKER_CALLS } from '../packages/shared/src/web-worker-calls.ts';

const base = (process.argv[2] ?? '').replace(/\/$/, '');
const appOrigin = process.argv[3] ?? 'https://achargex.pages.dev';
if (!/^https:\/\//.test(base)) {
  console.error('usage: tsx scripts/verify-worker-routes.mts https://<worker> [app-origin]');
  process.exit(2);
}

let failed = 0;
const line = (ok: boolean, what: string, detail: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}  ${detail}`);
};
const routerMiss = (status: number, body: string) => status === 405 || (status === 404 && body.includes('"error":"Not found."'));

const health = await fetch(`${base}/health`);
const h = (await health.json().catch(() => ({}))) as Record<string, unknown>;
line(health.status === 200 && h.ok === true, 'GET /health', `${health.status} environment=${String(h.environment)} registry=${String(h.registry)}`);
const production = h.environment === 'production';

for (const c of WEB_WORKER_CALLS) {
  const res = await fetch(base + c.sample, {
    method: c.method,
    headers: { Origin: appOrigin, ...(c.method === 'POST' || c.method === 'PATCH' ? { 'Content-Type': 'application/json' } : {}) },
    body: c.method === 'POST' || c.method === 'PATCH' ? '{}' : undefined,
  });
  const body = await res.text();
  if (c.access === 'public') line(!routerMiss(res.status, body) && res.status < 500, `${c.method} ${c.path}`, `${res.status} ${body.slice(0, 60)}`);
  else line(res.status === 401, `${c.method} ${c.path}`, `${res.status}`);
}

const miss = await fetch(`${base}/api/not-a-route`);
line(routerMiss(miss.status, await miss.text()), 'GET /api/not-a-route (control)', `${miss.status}`);

const pre = (origin: string) =>
  fetch(`${base}/api/sessions`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
const okPre = await pre(appOrigin);
line(okPre.headers.get('access-control-allow-origin') === appOrigin, `CORS ${appOrigin}`, `${okPre.status} allow-origin=${okPre.headers.get('access-control-allow-origin')}`);
if (production) {
  const lh = await pre('http://localhost:5173');
  line(lh.headers.get('access-control-allow-origin') !== 'http://localhost:5173', 'CORS http://localhost:5173 refused (production)', `${lh.status}`);
}

console.log(`RESULT ${WEB_WORKER_CALLS.length + 2 + (production ? 2 : 1) - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
