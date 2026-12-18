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
import { controlApiEnabled, operatorRoute } from './operator-api';

import { ApiError, type Caller, type Json, bearer, mapConnector, mapPayment, mapSession, mapStation, opt, readJsonBody, requireCaller, rest } from './api-common';

export { ApiError, jwtSubject, mapPayment, mapSession, mapStation } from './api-common';

export function customerApiEnabled(env: Env): boolean {
  return env.CUSTOMER_API === 'true';
}

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => /^https?:\/\/[^/]+$/.test(s));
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
    `charging_sessions?id=eq.${id}&select=*,payment:payment_transactions!sessions_payment_fk(*),station:stations(id,name,address,city),connector:connectors(*)`,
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
  if (!connectorId) throw new ApiError(400, 'connectorId is required.', 'invalid');
  if (limitPhp === null) throw new ApiError(400, 'Charging limit must be between PHP 1 and PHP 1500.', 'invalid');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new ApiError(400, 'idempotencyKey is required.', 'invalid');

  const r = (await rest(env, 'rpc/cf_session_create', {
    jwt: caller.jwt,
    method: 'POST',
    body: { p_token: env.OCPP_LOOKUP_TOKEN, p_connector_id: connectorId, p_limit_php: limitPhp, p_provider: provider, p_idempotency_key: key },
  })) as Json;

  const sessionId = String(r.sessionId);
  if (r.created === true) {
    const identity = String(r.chargerIdentity);
    let sent: { ok: boolean; detail?: string };
    try {
      sent = await chargerStub(env, identity).remoteStart(sessionId, String(r.idTag), Number(r.ocppConnectorId));
    } catch {
      sent = { ok: false, detail: 'Charger connection unavailable' };
    }
    if (!sent.ok) {
      // Fail the session and release the hold; never leave it 'starting' with nothing sent.
      const f = await registryStartFailed(env, identity, sessionId, sent.detail ?? 'Start not sent');
      if (!f.ok) console.error(`[api] start_failed for ${identity} failed: ${f.detail}`);
    }
  }
  return (await getSessionDetail(env, caller, sessionId)).session as Json;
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
  if (path === '/api/config' && m === 'GET') {
    const cfg = (await rest(env, 'rpc/cf_public_config', { method: 'POST', body: {} })) as { allowDemoOnLive?: boolean };
    const host = new URL(request.url).host;
    return {
      demoMode: false,
      supabaseConfigured: true,
      backend: 'cloudflare',
      ocppUrl: `wss://${host}/ocpp`,
      demoOnLive: cfg?.allowDemoOnLive === true,
      paymentProviders: [{ id: 'demo', name: 'DEMO payment (no real money)', short: 'DEMO', enabled: true, isDemo: true }],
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
  if (path === '/api/payments' && m === 'GET') {
    const c = requireCaller(request);
    const rows = (await rest(env, `payment_transactions?user_id=eq.${c.userId}&order=created_at.desc&limit=100`, { jwt: c.jwt })) as Json[];
    return rows.map(mapPayment);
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
    return json(await route(request, env, url.pathname.replace(/\/+$/, '')), 200, cors);
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message, code: e.code }, e.status, cors);
    console.error(`[api] ${request.method} ${url.pathname} failed: ${(e as Error).name}`);
    return json({ error: 'Internal error.', code: 'internal' }, 500, cors);
  }
}
