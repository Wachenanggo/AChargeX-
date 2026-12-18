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

type Json = Record<string, unknown>;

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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Demo-Role, X-Demo-Token',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

/** One response schema for every error: { error, code? } (the web client reads `error`). */
function json(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
  });
}

/** `sub` of a JWT, for filtering only. PostgREST verifies the signature on every call. */
export function jwtSubject(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { sub?: unknown };
    return typeof payload.sub === 'string' && /^[0-9a-f-]{36}$/i.test(payload.sub) ? payload.sub : null;
  } catch {
    return null;
  }
}

function bearer(request: Request): string | null {
  const m = (request.headers.get('Authorization') ?? '').match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/);
  return m ? m[1] : null;
}

interface Caller {
  jwt: string;
  userId: string;
}

function requireCaller(request: Request): Caller {
  const jwt = bearer(request);
  const userId = jwt ? jwtSubject(jwt) : null;
  if (!jwt || !userId) throw new ApiError(401, 'Sign in to continue.', 'unauthenticated');
  return { jwt, userId };
}

/** PostgREST call with the customer's token (or anonymous). Never logs tokens or bodies. */
async function rest(env: Env, path: string, opts: { jwt?: string; method?: string; body?: unknown } = {}): Promise<unknown> {
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  if (!env.SUPABASE_URL || !/^https:\/\//.test(env.SUPABASE_URL) || !key) {
    throw new ApiError(503, 'Charging service is not configured.', 'not_configured');
  }
  const headers: Record<string, string> = { apikey: key, Accept: 'application/json' };
  if (opts.jwt) headers.Authorization = `Bearer ${opts.jwt}`;
  else if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`${env.SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new ApiError(503, 'Charging service is temporarily unavailable. Try again shortly.', 'db_unavailable');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  if (res.ok) return data;

  const err = (data ?? {}) as { code?: string; message?: string };
  const code = String(err.code ?? '');
  // Messages raised by our own functions are written for customers; anything else stays generic.
  const ours = /^(28000|42501|55000|22023|54000|P0002)$/.test(code);
  const msg = ours && typeof err.message === 'string' ? err.message.slice(0, 200) : undefined;
  if (res.status === 401 || code === 'PGRST301' || code === 'PGRST303') throw new ApiError(401, 'Your sign-in has expired. Sign in again.', 'unauthenticated');
  if (code === '28000') throw new ApiError(401, msg ?? 'Sign in to continue.', 'unauthenticated');
  if (code === '42501') throw new ApiError(403, msg ?? 'Not allowed.', 'forbidden');
  if (code === 'P0002') throw new ApiError(404, msg ?? 'Not found.', 'not_found');
  if (code === '55000') throw new ApiError(409, msg ?? 'Not possible right now.', 'conflict');
  if (code === '22023') throw new ApiError(400, msg ?? 'Invalid request.', 'invalid');
  if (code === '54000') throw new ApiError(429, msg ?? 'Too many attempts. Wait a minute.', 'rate_limited');
  if (res.status >= 500) throw new ApiError(503, 'Charging service is temporarily unavailable. Try again shortly.', 'db_unavailable');
  throw new ApiError(502, 'Unexpected response from the charging service.', 'upstream');
}

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const opt = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);
const optNum = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));

export function mapSession(r: Json): Json {
  return {
    id: r.id,
    userId: r.user_id,
    stationId: r.station_id,
    connectorId: r.connector_id,
    chargerIdentity: r.charger_identity,
    state: r.state,
    limitPhp: num(r.limit_php),
    pricePerKwh: num(r.price_per_kwh),
    paymentTransactionId: opt(r.payment_transaction_id),
    ocppTransactionId: opt(r.ocpp_transaction_id),
    meterStartWh: optNum(r.meter_start_wh),
    meterStopWh: optNum(r.meter_stop_wh),
    energyWh: num(r.energy_wh),
    powerW: num(r.power_w),
    costPhp: num(r.cost_php),
    startedAt: opt(r.started_at),
    stoppedAt: opt(r.stopped_at),
    stopReason: opt(r.stop_reason),
    isSimulated: Boolean(r.is_simulated),
    isDemoPayment: r.payment ? Boolean((r.payment as Json).is_demo) : undefined,
    createdAt: r.created_at,
    error: opt(r.error),
  };
}

export function mapPayment(r: Json): Json {
  return {
    id: r.id,
    userId: r.user_id,
    sessionId: opt(r.session_id),
    provider: r.provider,
    state: r.state,
    holdAmount: num(r.hold_amount),
    capturedAmount: optNum(r.captured_amount),
    idempotencyKey: r.idempotency_key,
    isDemo: Boolean(r.is_demo),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapConnector(r: Json, chargerConnected: boolean): Json {
  return {
    id: r.id,
    chargerId: r.charger_id,
    ocppConnectorId: num(r.ocpp_connector_id),
    label: r.label,
    type: r.type,
    current: r.current_type,
    powerKw: num(r.power_kw),
    // Never show Available for a charger that is not connected.
    status: chargerConnected ? r.status : 'Offline',
    statusUpdatedAt: r.status_updated_at,
    tariffId: opt(r.tariff_id),
  };
}

export function mapStation(r: Json): Json {
  const chargers = ((r.chargers as Json[] | null) ?? []).map((c) => ({
    id: c.id,
    stationId: c.station_id,
    ocppIdentity: c.ocpp_identity,
    vendor: opt(c.vendor),
    model: opt(c.model),
    firmware: opt(c.firmware),
    ocppVersion: opt(c.ocpp_version),
    isSimulated: Boolean(c.is_simulated),
    connected: Boolean(c.connected),
    lastHeartbeatAt: opt(c.last_heartbeat_at),
    commissioned: Boolean(c.commissioned),
  }));
  const online = new Map(chargers.map((c) => [c.id, c.connected]));
  return {
    id: r.id,
    ownerId: opt(r.owner_id),
    name: r.name,
    address: r.address,
    city: r.city,
    lat: num(r.lat),
    lng: num(r.lng),
    listingStatus: r.listing_status,
    openingHours: r.opening_hours,
    is24h: Boolean(r.is_24h),
    access: r.access,
    amenities: (r.amenities as string[] | null) ?? [],
    deal: opt(r.deal),
    isDemo: Boolean(r.is_demo),
    source: r.source,
    updatedAt: r.updated_at,
    photoUrl: opt(r.photo_url),
    chargers,
    connectors: ((r.connectors as Json[] | null) ?? []).map((k) => mapConnector(k, online.get(k.charger_id as string) ?? false)),
    tariffs: ((r.tariffs as Json[] | null) ?? []).map((t) => ({
      id: t.id,
      pricePerKwh: num(t.price_per_kwh),
      idleFeePerMin: optNum(t.idle_fee_per_min),
      idleGraceMin: optNum(t.idle_grace_min),
      label: opt(t.label),
    })),
  };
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
