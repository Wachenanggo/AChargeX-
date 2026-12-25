/**
 * Customer charging API on the Worker (same paths and shapes as the Node CSMS
 * in apps/ocpp/src/api.ts, so the web app can switch with one setting).
 *
 *   GET  /api/config                 payment methods + billing switch (no secrets)
 *   GET  /api/stations               approved stations (+ the CF-TEST station for the test account)
 *   GET  /api/stations/:id
 *   GET  /api/sessions               the signed-in customer's sessions
 *   GET  /api/sessions/:id           { session, payment?, station?, connector? }
 *   POST /api/sessions               { connectorId, limitPhp, provider, idempotencyKey }
 *   POST /api/sessions/:id/stop
 *   GET  /api/payments               the signed-in customer's payments
 *   GET  /api/refund-claims          refunds waiting for this customer to say where the money goes (0026)
 *   GET/POST /api/reservations, POST /api/reservations/:id/cancel   (reservations.ts, 0015)
 *
 * Payments (migration 0012): 'demo' starts at once. Gateway methods (gcash, maya, card, qrph)
 * create a pending payment and an 'authorizing' session; the Worker creates the checkout with
 * the gateway's adapter, stores it (ocpp_worker_payment_attach) and returns checkoutUrl. The
 * charger is started only by the signed webhook (payments/webhook.ts).
 *
 * When OWNER_API / CONTROL_API = "true" the owner (owner-api.ts) and operator
 * (operator-api.ts) routes are tried first.
 *
 * Trust model:
 * - The customer's Supabase access token is forwarded to PostgREST, which
 *   verifies it. RLS and the SECURITY DEFINER functions (0005) see the real
 *   auth.uid(); the Worker never decides who the user is or what anything costs.
 * - Database functions that change state also need the Worker token, so a
 *   browser cannot create a session without the RemoteStart behind it.
 * - Prices, totals, meter values and payment state are never read from the request.
 * - CORS: only origins in ALLOWED_ORIGINS get CORS headers; state-changing
 *   requests from any other browser origin are refused.
 */
import type { Env } from './env';
import { registryStartFailed, registryWritable } from './registry';
import { normalizeChargeLimit } from '@achargex/shared';
import { ownerApiEnabled, ownerRoute } from './owner-api';
import { gatewayAdapter } from './payments';
import { toCentavos } from './payments/gateway';
import { registryRpc } from './registry';
import { controlApiEnabled, operatorRoute } from './operator-api';
import { evcsRoute } from './evcs-api';
import { reservationRoute } from './reservations';
import { normalizePhMobile } from '@achargex/shared';

import { ApiError, type Caller, type Json, bearer, mapConnector, mapPayment, mapSession, mapStation, opt, readJsonBody, requireCaller, rest } from './api-common';

export { ApiError, jwtSubject, mapPayment, mapSession, mapStation } from './api-common';

export function customerApiEnabled(env: Env): boolean {
  return env.CUSTOMER_API === 'true';
}

/** Loopback and plain-http origins are honoured only in preview and development. */
export function allowedOrigins(env: Env): string[] {
  const relaxed = ['preview', 'development'].includes(env.ENVIRONMENT);
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => /^https?:\/\/[^/]+$/.test(s))
    .filter((s) => relaxed || (s.startsWith('https://') && !/^https:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(s)));
}

/** A URL the payment checkout may send the customer back to: an allowed app origin only. */
export function allowedReturnUrl(env: Env, raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (raw.length > 500) return false;
  const origins = allowedOrigins(env);
  if (env.PUBLIC_APP_URL && /^https:\/\/[^/]+/.test(env.PUBLIC_APP_URL)) origins.push(new URL(env.PUBLIC_APP_URL).origin);
  return origins.includes(u.origin);
}

const METHOD_NAMES: Record<string, string> = { gcash: 'GCash', maya: 'Maya', card: 'Credit / debit card', qrph: 'QR Ph' };

/** Methods the database enables AND this Worker has an adapter for (live gateways first). */
async function paymentProviders(env: Env): Promise<Json[]> {
  const list: Json[] = [{ id: 'demo', name: 'DEMO payment (no real money)', short: 'DEMO', enabled: true, isDemo: true }];
  let rows: Json[] = [];
  try {
    rows = (await rest(env, 'rpc/cf_payment_methods', { method: 'POST', body: {} })) as Json[];
  } catch {
    return list; // 0012 not applied or the database is unreachable: only DEMO
  }
  const seen = new Set<string>();
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = String(r.method);
    if (seen.has(id) || !METHOD_NAMES[id] || !gatewayAdapter(env, String(r.gateway))) continue;
    seen.add(id);
    const sandbox = r.mode !== 'live';
    list.push({ id, name: sandbox ? `${METHOD_NAMES[id]} (DEMO sandbox, no real money)` : METHOD_NAMES[id], short: sandbox ? 'DEMO' : id.toUpperCase(),
                enabled: true, isDemo: sandbox, mode: sandbox ? 'sandbox' : 'live', supportsHold: r.supportsHold === true });
  }
  return list;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get('Origin');
  if (!origin || !allowedOrigins(env).includes(origin)) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, X-Demo-Role, X-Demo-Token',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

/** One response schema for every error: { error, code? } (the web client reads `error`). */
function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  });
}

const STATION_SELECT = 'select=*,chargers(*),connectors(*),tariffs(*)';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function listStations(env: Env, request: Request): Promise<Json[]> {
  const jwt = bearer(request) ?? undefined;
  const rows = (await rest(env, `stations?${STATION_SELECT}&listing_status=eq.approved&order=name.asc&limit=500`, { jwt })) as Json[];
  const list = rows.map(mapStation);
  if (jwt && registryWritable(env)) {
    try {
      const test = (await rest(env, 'rpc/cf_test_stations', { jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN } })) as Json[];
      if (Array.isArray(test)) list.push(...test);
    } catch {
      /* test stations are optional; never block the public list */
    }
  }
  return list;
}

async function getSessionDetail(env: Env, caller: Caller, id: string): Promise<Json> {
  if (!UUID.test(id)) throw new ApiError(404, 'Session not found.', 'not_found');
  const rows = (await rest(
    env,
    `charging_sessions?id=eq.${id}&select=*,payment:payment_transactions!sessions_payment_fk(*,refunds(*)),station:stations(id,name,address,city),connector:connectors(*)`,
    { jwt: caller.jwt },
  )) as Json[];
  const r = rows[0];
  if (!r) throw new ApiError(404, 'Session not found.', 'not_found');
  return {
    session: mapSession(r),
    payment: r.payment ? mapPayment(r.payment as Json) : undefined,
    station: opt(r.station),
    connector: r.connector ? mapConnector(r.connector as Json, true) : undefined,
  };
}

function chargerStub(env: Env, identity: string) {
  return env.CHARGER.get(env.CHARGER.idFromName(identity));
}

async function startSession(env: Env, request: Request, caller: Caller): Promise<Json> {
  if (!registryWritable(env)) throw new ApiError(503, 'Charging service is not configured.', 'not_configured');
  let body: Json;
  try {
    body = (await request.json()) as Json;
  } catch {
    throw new ApiError(400, 'Invalid JSON body.', 'invalid');
  }
  const connectorId = typeof body.connectorId === 'string' && SAFE_ID.test(body.connectorId) ? body.connectorId : null;
  const limitPhp = normalizeChargeLimit(body.limitPhp);
  const provider = typeof body.provider === 'string' ? body.provider.slice(0, 20) : '';
  const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '';
  // Where the checkout sends the customer back; "{sessionId}" is filled in once the session exists.
  const returnTemplate = typeof body.returnUrl === 'string' && body.returnUrl.length <= 300 ? body.returnUrl : '';
  // "Tap my card" (migration 0013): wait for the driver's RFID card instead of sending RemoteStart.
  const cardId = body.startMode === 'card' ? (typeof body.idTagId === 'string' && UUID.test(body.idTagId) ? body.idTagId : null) : undefined;
  // Voucher code (0016): only a code is sent; the database decides if it applies and what it is worth.
  const voucher = typeof body.voucher === 'string' && body.voucher.trim() ? body.voucher.trim() : null;
  if (voucher !== null && !/^[A-Za-z0-9 -]{4,24}$/.test(voucher)) throw new ApiError(400, 'That voucher code is not valid.', 'invalid');
  if (cardId === null) throw new ApiError(400, 'Choose a linked card to tap.', 'invalid');
  if (!connectorId) throw new ApiError(400, 'connectorId is required.', 'invalid');
  if (limitPhp === null) throw new ApiError(400, 'Charging limit must be between PHP 1 and PHP 1500.', 'invalid');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new ApiError(400, 'idempotencyKey is required.', 'invalid');

  const r = (await rest(env, 'rpc/cf_session_create', {
    jwt: caller.jwt,
    method: 'POST',
    body: { p_token: env.OCPP_LOOKUP_TOKEN, p_connector_id: connectorId, p_limit_php: limitPhp, p_provider: provider, p_idempotency_key: key, ...(voucher ? { p_voucher: voucher } : {}) },
  })) as Json;

  const sessionId = String(r.sessionId);
  let checkoutUrl = typeof r.checkoutUrl === 'string' ? r.checkoutUrl : undefined;
  if (r.created === true && r.state === 'authorizing') {
    checkoutUrl = await createCheckout(env, request, r, returnTemplate.replace('{sessionId}', sessionId));
  } else if (r.created === true && r.state === 'starting') {
    const identity = String(r.chargerIdentity);
    let sent: { ok: boolean; detail?: string };
    if (cardId) {
      try {
        await rest(env, 'rpc/cf_session_arm_card', { jwt: caller.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN, p_session_id: sessionId, p_id_tag_id: cardId } });
        sent = { ok: true };
      } catch (e) {
        sent = { ok: false, detail: e instanceof ApiError ? e.message.slice(0, 200) : 'Card could not be armed' };
      }
    } else {
      try {
        sent = await chargerStub(env, identity).remoteStart(sessionId, String(r.idTag), Number(r.ocppConnectorId));
      } catch {
        sent = { ok: false, detail: 'Charger connection unavailable' };
      }
    }
    if (!sent.ok) {
      // Fail the session and release the hold; never leave it 'starting' with nothing sent.
      const f = await registryStartFailed(env, identity, sessionId, sent.detail ?? 'Start not sent');
      if (!f.ok) console.error(`[api] start_failed for ${identity} failed: ${f.detail}`);
    }
  }
  const session = (await getSessionDetail(env, caller, sessionId)).session as Json;
  return session.state === 'authorizing' && checkoutUrl ? { ...session, checkoutUrl } : session;
}

/**
 * Creates the gateway checkout for a new 'authorizing' session and stores it. Any problem
 * (no adapter, adapter error, bad return URL) fails the payment and cancels the session in
 * the database, so nothing is left waiting and nothing is charged.
 */
export async function createCheckout(env: Env, request: Request, r: Json, returnUrl: string): Promise<string | undefined> {
  const paymentId = String(r.paymentId);
  const gateway = String(r.gateway);
  const adapter = gatewayAdapter(env, gateway);
  const amount = toCentavos(r.amount);
  let result: { providerRef: string; checkoutUrl: string } | null = null;
  let error: string | null = null;
  if (!adapter) error = `no adapter for gateway ${gateway}`;
  else if (amount === null) error = 'invalid amount';
  else if (!allowedReturnUrl(env, returnUrl)) error = 'return URL is not an allowed app origin';
  else {
    try {
      result = await adapter.createCheckout({
        paymentId,
        sessionId: String(r.sessionId),
        amountCentavos: amount,
        currency: 'PHP',
        expiresAt: new Date(String(r.checkoutExpiresAt)),
        method: String(r.method ?? ''),
        returnUrl,
        workerOrigin: new URL(request.url).origin,
      });
    } catch (e) {
      error = `checkout failed: ${(e as Error).name}`;
    }
  }
  const w = await registryRpc(env, 'ocpp_worker_payment_attach', {
    p_payment_id: paymentId,
    p_provider_ref: result?.providerRef ?? null,
    p_checkout_url: result?.checkoutUrl ?? null,
    p_error: error,
  });
  if (!w.ok) {
    console.error(`[api] payment attach for ${gateway} failed: ${w.detail}`);
    return undefined;
  }
  if (error) console.error(`[api] checkout not created (${gateway}): ${error}`);
  return error ? undefined : result?.checkoutUrl;
}

async function stopSession(env: Env, caller: Caller, id: string): Promise<Json> {
  if (!UUID.test(id)) throw new ApiError(404, 'Session not found.', 'not_found');
  if (!registryWritable(env)) throw new ApiError(503, 'Charging service is not configured.', 'not_configured');
  const r = (await rest(env, 'rpc/cf_session_stop', {
    jwt: caller.jwt,
    method: 'POST',
    body: { p_token: env.OCPP_LOOKUP_TOKEN, p_session_id: id },
  })) as Json;
  if (r.action === 'stop') {
    const tx = Number(r.transactionId);
    const out = await chargerStub(env, String(r.chargerIdentity)).remoteStop(tx);
    if (!out.ok) console.error(`[api] remote stop for ${String(r.chargerIdentity)} not sent: ${out.detail}`);
  }
  return (await getSessionDetail(env, caller, id)).session as Json;
}

async function route(request: Request, env: Env, path: string): Promise<unknown> {
  const m = request.method;
  if (ownerApiEnabled(env)) {
    const owner = await ownerRoute(request, env, path);
    if (owner !== undefined) return owner;
  }
  if (controlApiEnabled(env)) {
    const control = await operatorRoute(request, env, path);
    if (control !== undefined) return control;
  }
  const directory = await evcsRoute(request, env, path);
  if (directory !== undefined) return directory;
  if (path === '/api/config' && m === 'GET') {
    const cfg = (await rest(env, 'rpc/cf_public_config', { method: 'POST', body: {} })) as { allowDemoOnLive?: boolean; reservationFeePhp?: unknown; reservationMinutes?: unknown };
    const host = new URL(request.url).host;
    return {
      demoMode: false,
      supabaseConfigured: true,
      backend: 'cloudflare',
      ocppUrl: `wss://${host}/ocpp`,
      demoOnLive: cfg?.allowDemoOnLive === true,
      paymentProviders: await paymentProviders(env),
      // Reservation terms (0015), shown before a driver reserves; absent on a database without them.
      ...(cfg?.reservationMinutes !== undefined
        ? { reservation: { feePhp: Number(cfg.reservationFeePhp ?? 0), minutes: Number(cfg.reservationMinutes) } }
        : {}),
    };
  }
  if (path === '/api/stations' && m === 'GET') {
    if (new URL(request.url).searchParams.has('scope')) throw new ApiError(404, 'Not available on this backend yet.', 'not_found');
    return listStations(env, request);
  }
  let p = path.match(/^\/api\/stations\/([^/]+)$/);
  if (p && m === 'GET') {
    const id = decodeURIComponent(p[1]);
    if (!SAFE_ID.test(id)) throw new ApiError(404, 'Station not found.', 'not_found');
    const jwt = bearer(request) ?? undefined;
    const rows = (await rest(env, `stations?${STATION_SELECT}&id=eq.${encodeURIComponent(id)}`, { jwt })) as Json[];
    if (rows[0]) return mapStation(rows[0]);
    const test = (await listStations(env, request)).find((s) => s.id === id);
    if (test) return test;
    throw new ApiError(404, 'Station not found.', 'not_found');
  }
  if (path === '/api/sessions' && m === 'GET') {
    const c = requireCaller(request);
    const rows = (await rest(env, `charging_sessions?user_id=eq.${c.userId}&select=*,payment:payment_transactions!sessions_payment_fk(is_demo)&order=created_at.desc&limit=100`, { jwt: c.jwt })) as Json[];
    return rows.map(mapSession);
  }
  if (path === '/api/sessions' && m === 'POST') return startSession(env, request, requireCaller(request));
  p = path.match(/^\/api\/sessions\/([^/]+)$/);
  if (p && m === 'GET') return getSessionDetail(env, requireCaller(request), p[1]);
  p = path.match(/^\/api\/sessions\/([^/]+)\/stop$/);
  if (p && m === 'POST') return stopSession(env, requireCaller(request), p[1]);
  // Garage (migration 0011): SECURITY INVOKER functions, so RLS on vehicles is the only rule.
  if (path === '/api/vehicles' && m === 'GET') return rest(env, 'rpc/cf_vehicles', { jwt: requireCaller(request).jwt, method: 'POST', body: {} });
  if (path === '/api/vehicles' && m === 'POST') {
    const c = requireCaller(request);
    return rest(env, 'rpc/cf_vehicle_add', { jwt: c.jwt, method: 'POST', body: { p_vehicle: await readJsonBody(request, 4096) } });
  }
  p = path.match(/^\/api\/vehicles\/([^/]+)$/);
  if (p && (m === 'PATCH' || m === 'DELETE')) {
    const c = requireCaller(request);
    if (!UUID.test(p[1])) throw new ApiError(404, 'Vehicle not found.', 'not_found');
    if (m === 'DELETE') return rest(env, 'rpc/cf_vehicle_delete', { jwt: c.jwt, method: 'POST', body: { p_vehicle_id: p[1] } });
    return rest(env, 'rpc/cf_vehicle_update', { jwt: c.jwt, method: 'POST', body: { p_vehicle_id: p[1], p_patch: await readJsonBody(request, 4096) } });
  }
  // Notification inbox and email preference (migration 0017): SECURITY INVOKER, RLS is the only rule.
  if (path === '/api/notifications' && m === 'GET') return rest(env, 'rpc/cf_notifications', { jwt: requireCaller(request).jwt, method: 'POST', body: {} });
  if (path === '/api/notifications/read' && m === 'POST') {
    const c = requireCaller(request);
    const b = (await readJsonBody(request, 8192)) as { ids?: unknown };
    let ids: string[] | null = null;
    if (b.ids !== undefined) {
      if (!Array.isArray(b.ids) || b.ids.length > 100 || !b.ids.every((x) => typeof x === 'string' && UUID.test(x))) {
        throw new ApiError(400, 'ids must be up to 100 notification ids.', 'bad_request');
      }
      ids = b.ids as string[];
    }
    return rest(env, 'rpc/cf_notifications_read', { jwt: c.jwt, method: 'POST', body: { p_ids: ids } });
  }
  if (path === '/api/notifications/preferences' && m === 'POST') {
    const c = requireCaller(request);
    const b = (await readJsonBody(request, 1024)) as { email?: unknown };
    if (typeof b.email !== 'boolean') throw new ApiError(400, 'email must be true or false.', 'bad_request');
    return rest(env, 'rpc/cf_notification_prefs_set', { jwt: c.jwt, method: 'POST', body: { p_email: b.email } });
  }
  // Profile: name and Philippine mobile (migration 0020). Mobile normalised to E.164 here and checked again in SQL.
  if (path === '/api/profile' && m === 'GET') return rest(env, 'rpc/cf_profile', { jwt: requireCaller(request).jwt, method: 'POST', body: {} });
  if (path === '/api/profile' && m === 'PATCH') {
    const c = requireCaller(request);
    const b = (await readJsonBody(request, 1024)) as { fullName?: unknown; mobile?: unknown };
    if (b.fullName !== undefined && (typeof b.fullName !== 'string' || b.fullName.trim().length < 2 || b.fullName.trim().length > 80)) {
      throw new ApiError(400, 'Name must be 2-80 characters.', 'bad_request');
    }
    let mobile: string | null = null;
    if (b.mobile !== undefined) {
      if (typeof b.mobile !== 'string') throw new ApiError(400, 'Enter a Philippine mobile number, e.g. 0917 123 4567.', 'bad_request');
      if (b.mobile.trim() === '') mobile = '';
      else {
        mobile = normalizePhMobile(b.mobile);
        if (!mobile) throw new ApiError(400, 'Enter a Philippine mobile number, e.g. 0917 123 4567.', 'bad_request');
      }
    }
    return rest(env, 'rpc/cf_profile_update', { jwt: c.jwt, method: 'POST', body: { p_full_name: typeof b.fullName === 'string' ? b.fullName.trim() : null, p_mobile: mobile } });
  }
  // Account deletion request (migration 0018); an administrator completes it.
  if (path === '/api/account/deletion' && (m === 'GET' || m === 'POST')) {
    const c = requireCaller(request);
    if (m === 'GET') return rest(env, 'rpc/cf_account_deletion', { jwt: c.jwt, method: 'POST', body: { p_action: 'status' } });
    const b = (await readJsonBody(request, 1024)) as { action?: unknown; reason?: unknown };
    if (b.action !== 'request' && b.action !== 'cancel') throw new ApiError(400, 'action must be request or cancel.', 'bad_request');
    if (b.reason !== undefined && (typeof b.reason !== 'string' || b.reason.length > 300)) throw new ApiError(400, 'reason must be text up to 300 characters.', 'bad_request');
    return rest(env, 'rpc/cf_account_deletion', { jwt: c.jwt, method: 'POST', body: { p_action: b.action, p_reason: b.reason ?? null } });
  }
  // RFID cards (migration 0013): Worker token + the caller's JWT; RLS lets a driver read only their own.
  if (path === '/api/id-tags' && (m === 'GET' || m === 'POST')) {
    const c = requireCaller(request);
    if (m === 'GET') return rest(env, 'rpc/cf_id_tags', { jwt: c.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN } });
    const b = (await readJsonBody(request, 1024)) as Json;
    return rest(env, 'rpc/cf_id_tag_add', {
      jwt: c.jwt, method: 'POST',
      body: { p_token: env.OCPP_LOOKUP_TOKEN, p_tag: typeof b.tag === 'string' ? b.tag.slice(0, 64) : '', p_label: typeof b.label === 'string' ? b.label.slice(0, 80) : null },
    });
  }
  p = path.match(/^\/api\/id-tags\/([^/]+)$/);
  if (p && (m === 'PATCH' || m === 'DELETE')) {
    const c = requireCaller(request);
    if (!UUID.test(p[1])) throw new ApiError(404, 'Card not found.', 'not_found');
    if (m === 'DELETE') return rest(env, 'rpc/cf_id_tag_delete', { jwt: c.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN, p_id: p[1] } });
    const b = (await readJsonBody(request, 1024)) as Json;
    const status = b.status === 'active' || b.status === 'blocked' ? b.status : null;
    if (b.status !== undefined && !status) throw new ApiError(400, 'status must be active or blocked.', 'invalid');
    return rest(env, 'rpc/cf_id_tag_update', {
      jwt: c.jwt, method: 'POST',
      body: { p_token: env.OCPP_LOOKUP_TOKEN, p_id: p[1], p_status: status, p_label: typeof b.label === 'string' ? b.label.slice(0, 80) : null },
    });
  }
  if (path.startsWith('/api/reservations')) {
    const out = await reservationRoute(request, env, path, () => requireCaller(request), (r, ret) => createCheckout(env, request, r, ret));
    if (out !== undefined) return out;
  }
  if (path === '/api/payments' && m === 'GET') {
    const c = requireCaller(request);
    const rows = (await rest(env, `payment_transactions?user_id=eq.${c.userId}&order=created_at.desc&limit=100`, { jwt: c.jwt })) as Json[];
    return rows.map(mapPayment);
  }
  if (path === '/api/refund-claims' && m === 'GET') {
    const c = requireCaller(request);
    return rest(env, 'rpc/cf_refund_claims', { jwt: c.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN } });
  }
  throw new ApiError(404, 'Not found.', 'not_found');
}

export async function customerApi(request: Request, env: Env): Promise<Response> {
  const cors = corsHeaders(request, env);
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: cors['Access-Control-Allow-Origin'] ? 204 : 403, headers: cors });
  }
  const origin = request.headers.get('Origin');
  if (request.method !== 'GET' && origin && origin !== url.origin && !cors['Access-Control-Allow-Origin']) {
    return json({ error: 'Origin not allowed.', code: 'forbidden_origin' }, 403, cors);
  }
  try {
    const out = await route(request, env, url.pathname.replace(/\/+$/, ''));
    if (out instanceof Response) { // a file, not JSON
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      return out;
    }
    return json(out, 200, cors);
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message, code: e.code }, e.status, cors);
    console.error(`[api] ${request.method} ${url.pathname} failed: ${(e as Error).name}`);
    return json({ error: 'Internal error.', code: 'internal' }, 500, cors);
  }
}
