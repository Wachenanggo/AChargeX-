/**
 * AChargeX OCPP Worker — entrypoint. Validates the charger upgrade request,
 * then hands the socket to the Durable Object for that charger identity.
 *
 *   wss://<host>/ocpp/<identity>   Sec-WebSocket-Protocol: ocpp1.6
 *   GET /health                    liveness (no secrets, no charger data)
 *   GET /test, POST /test/run      browser test console (CF-TEST-* only; see test-console.ts)
 *   /api/*                         customer charging API when CUSTOMER_API = "true" (customer-api.ts)
 *   POST /__octt/<token>/api/octt/… test-only tzi-OCTT trigger API, off by default (test-triggers.ts)
 *   POST /api/payments/webhook/:gateway  signed gateway notifications (payments/webhook.ts; no CORS)
 *   GET|POST /pay/sandbox/:ref     sandbox checkout page, development only (payments/sandbox.ts)
 *   scheduled()                    payment jobs every 5 minutes when PAYMENT_JOBS = "true" (payments/jobs.ts),
 *                                  notification delivery when NOTIFICATION_JOBS = "true" (notifications.ts),
 *                                  monthly station list when STATION_JOBS = "true" (station-jobs.ts)
 */
import { type Env, checkConfig, registryMode } from './env';
import { CLOSE_UNSUPPORTED_SUBPROTOCOL, H_AUTHENTICATED, H_IDENTITY, H_OFFERED, H_PROTOCOL } from './charger-do';
import { lookupCharger, parseBasicAuth, verifyPasswordHash } from './charger-auth';
import { registryUnregistered } from './registry';
import { runTestSession, testConsoleEnabled, testConsolePage } from './test-console';
import { simBridge } from './sim-bridge';
import { simPage } from './sim-page';
import { isUploadPath, receiveUpload } from './diagnostics';
import { customerApi, customerApiEnabled } from './customer-api';
import { handleTrigger, isTriggerPath } from './test-triggers';
import { paymentWebhook, webhookGateway } from './payments/webhook';
import { sandboxCheckout } from './payments/sandbox';
import { sandboxGateway } from './payments';
import { runPaymentJobs } from './payments/jobs';
import { runNotificationJobs } from './notifications';
import { runStationJobs } from './station-jobs';
import { allowedReturnUrl } from './customer-api';

export { ChargerDO } from './charger-do';

/** Same identity rule as the Node service (apps/ocpp/src/app.ts). */
export const IDENTITY_RE = /^[A-Za-z0-9._:\-*]{1,48}$/;

/** OCPP 1.6J only in this slice. Returns the offered token to echo back, or null. */
export function pickV16Subprotocol(header: string | null): string | null {
  const offered = (header ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return offered.find((p) => ['ocpp1.6', 'ocpp1.6j'].includes(p.toLowerCase())) ?? null;
}

const text = (status: number, body: string) =>
  new Response(body + '\n', { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

const lockedResponse = (until: number) =>
  new Response('Too many failed logins; retry later\n', {
    status: 429,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': String(Math.max(1, Math.ceil((until - Date.now()) / 1000))) },
  });


function refuseSubprotocol(): Response {
  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);
  server.accept();
  server.close(CLOSE_UNSUPPORTED_SUBPROTOCOL, 'Unsupported OCPP subprotocol (this endpoint accepts ocpp1.6)');
  return new Response(null, { status: 101, webSocket: client });
}

async function handle(request: Request, env: Env): Promise<Response> {
  const cfg = checkConfig(env);
  if (!cfg.ok) {
    console.error(`[config] refusing to serve: ${cfg.reason}`);
    return text(503, 'Service misconfigured');
  }

  const url = new URL(request.url);

  if (url.pathname === '/health' && request.method === 'GET') {
    return Response.json({
      ok: true,
      service: 'achargex-ocpp-worker',
      environment: env.ENVIRONMENT,
      ocpp: ['ocpp1.6'],
      supabaseConfigured: cfg.supabaseReady,
      registry: registryMode(env) ?? 'none',
      customerApi: customerApiEnabled(env),
    });
  }

  if (isTriggerPath(url.pathname)) return handleTrigger(request, env);

  const gateway = webhookGateway(url.pathname);
  if (gateway !== null) {
    if (!customerApiEnabled(env)) return text(404, 'Not Found');
    return paymentWebhook(request, env, gateway);
  }

  const pay = url.pathname.match(/^\/pay\/sandbox\/([^/]+)$/);
  if (pay) {
    const sandbox = customerApiEnabled(env) ? sandboxGateway(env) : null;
    if (!sandbox) return text(404, 'Not Found');
    return sandboxCheckout(request, sandbox, pay[1], (u) => allowedReturnUrl(env, u), (req) => handle(req, env));
  }

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    if (!customerApiEnabled(env)) return text(404, 'Not Found');
    return customerApi(request, env);
  }

  if (url.pathname === '/sim' || url.pathname === '/sim/ws') {
    if (!testConsoleEnabled(env)) return text(404, 'Not Found');
    if (url.pathname === '/sim' && request.method === 'GET') return simPage(url);
    if (url.pathname === '/sim/ws' && request.method === 'GET') return simBridge(request, env, handle);
    return text(405, 'Method Not Allowed');
  }

  if (url.pathname === '/test' || url.pathname === '/test/run') {
    if (!testConsoleEnabled(env)) return text(404, 'Not Found');
    if (url.pathname === '/test' && request.method === 'GET') return testConsolePage();
    if (url.pathname === '/test/run' && request.method === 'POST') return runTestSession(request, env, handle);
    return text(405, 'Method Not Allowed');
  }

  if (isUploadPath(url.pathname)) {
    if (url.protocol !== 'https:' && !cfg.devMode) return text(400, 'HTTPS required');
    return receiveUpload(request, env, url.pathname, IDENTITY_RE);
  }

  // Some chargers add their ID to a URL that already has it, so /ocpp/<ID>/<ID> is the same charger.
  const m = url.pathname.match(/^\/ocpp\/([^/]+)(?:\/\1)?\/?$/);
  if (!m) return text(404, 'Not Found — chargers connect to /ocpp/<identity>');

  if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return text(426, 'Expected a WebSocket upgrade');
  }
  if (url.protocol !== 'https:' && !cfg.devMode) return text(400, 'WSS (TLS) required');

  let identity: string;
  try {
    identity = decodeURIComponent(m[1]);
  } catch {
    return text(400, 'Bad Identity');
  }
  if (!IDENTITY_RE.test(identity)) return text(400, 'Bad Identity');

  const offered = pickV16Subprotocol(request.headers.get('Sec-WebSocket-Protocol'));

  const stub = env.CHARGER.get(env.CHARGER.idFromName(identity));
  let authn: 'basic' | 'dev';

  if (cfg.devMode) {
    authn = 'dev'; // local/test only; checkConfig refuses dev mode in production
  } else {
    // Simulators never connect to this endpoint (the Node service keeps them behind its simulator secret).
    if (identity.startsWith('SIM-')) return text(403, 'Forbidden');
    if (!cfg.supabaseReady) {
      console.error('[auth] charger registry secrets are not set (SUPABASE_URL plus a service key, or publishable key + OCPP_LOOKUP_TOKEN); refusing chargers');
      return text(503, 'Charger registry unavailable');
    }

    const found = await lookupCharger(env, identity);
    if (found.kind === 'unavailable') {
      console.error(`[auth] registry lookup failed for ${identity}: ${found.detail}`);
      return text(503, 'Charger registry unavailable');
    }
    if (found.kind === 'not_found') {
      await registryUnregistered(env, identity); // best effort: the answer is the same either way
      return text(404, 'Unknown charger');
    }
    if (found.isSimulated) return text(403, 'Forbidden');
    // Stricter than the Node service: a registered charger with no credential is refused, never let in.
    if (!found.passwordHash) return text(401, 'Unauthorized');

    const lockedUntil = await stub.authLockedUntil();
    if (lockedUntil) return lockedResponse(lockedUntil);

    const creds = parseBasicAuth(request.headers.get('Authorization'));
    const check = creds && creds.user === identity ? await verifyPasswordHash(creds.pass, found.passwordHash) : 'mismatch';
    if (check === 'malformed' || check === 'legacy') {
      console.error(`[auth] stored credential for ${identity} is ${check}; rotate the charger password`);
      return text(401, 'Unauthorized');
    }
    if (check !== 'match') {
      const locked = await stub.recordAuthFailure();
      console.warn(`[auth] failed login for ${identity}${locked ? ' (now locked)' : ''}`);
      return text(401, 'Unauthorized');
    }
    authn = 'basic';
  }

  // OCPP-J 1.6 §3.2: with no agreeable subprotocol, complete the handshake WITHOUT a
  // Sec-WebSocket-Protocol header and close at once (after authentication, so this
  // reveals nothing to an unauthenticated client). Nothing reaches the charger's DO.
  if (!offered) return refuseSubprotocol();

  // Forward only headers the DO needs, set by us — never client copies, never the password.
  const headers = new Headers(request.headers);
  for (const h of [H_IDENTITY, H_PROTOCOL, H_OFFERED, H_AUTHENTICATED, 'Authorization']) headers.delete(h);
  headers.set(H_IDENTITY, identity);
  headers.set(H_PROTOCOL, 'ocpp1.6');
  headers.set(H_OFFERED, offered);
  headers.set(H_AUTHENTICATED, authn);

  return stub.fetch(new Request(request.url, { method: 'GET', headers }));
}

export default {
  fetch: (request: Request, env: Env) => handle(request, env),
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (!checkConfig(env).ok) return;
    ctx.waitUntil(runPaymentJobs(env).then(() => undefined));
    ctx.waitUntil(runNotificationJobs(env).then(() => undefined));
    ctx.waitUntil(runStationJobs(env, controller.scheduledTime).then((r) => { if (r.ran || r.error) console.log('station update', JSON.stringify(r)); }));
  },
} satisfies ExportedHandler<Env>;
