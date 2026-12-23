/**
 * Helpers shared by the customer API (customer-api.ts) and the owner API (owner-api.ts):
 * the error type, the caller's JWT, the PostgREST call and the station mapping.
 */
import { type Env, registryUrlAllowed } from './env';

export type Json = Record<string, unknown>;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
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

export function bearer(request: Request): string | null {
  const m = (request.headers.get('Authorization') ?? '').match(/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/);
  return m ? m[1] : null;
}

export interface Caller {
  jwt: string;
  userId: string;
}

/** Reads a JSON object body of at most maxBytes (413 above, 400 if not a JSON object; empty = {}). */
export async function readJsonBody(request: Request, maxBytes: number): Promise<Json> {
  const len = Number(request.headers.get('Content-Length') ?? '0');
  if (len > maxBytes) throw new ApiError(413, 'Request too large.', 'too_large');
  const text = await request.text();
  if (text.length > maxBytes) throw new ApiError(413, 'Request too large.', 'too_large');
  if (!text) return {};
  try {
    const v = JSON.parse(text) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v as Json;
  } catch {
    throw new ApiError(400, 'Invalid JSON body.', 'invalid');
  }
}

export function requireCaller(request: Request): Caller {
  const jwt = bearer(request);
  const userId = jwt ? jwtSubject(jwt) : null;
  if (!jwt || !userId) throw new ApiError(401, 'Sign in to continue.', 'unauthenticated');
  return { jwt, userId };
}

/** PostgREST call with the customer's token (or anonymous). Never logs tokens or bodies. */
export async function rest(env: Env, path: string, opts: { jwt?: string; method?: string; body?: unknown } = {}): Promise<unknown> {
  const key = env.SUPABASE_PUBLISHABLE_KEY;
  // https only, except the loopback test registry that registryUrlAllowed permits in local development.
  if (!env.SUPABASE_URL || !registryUrlAllowed(env) || !key) {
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
  const ours = /^(28000|42501|55000|22023|54000|P0002|23505)$/.test(code);
  const msg = ours && typeof err.message === 'string' ? err.message.slice(0, 200) : undefined;
  if (res.status === 401 || code === 'PGRST301' || code === 'PGRST303') throw new ApiError(401, 'Your sign-in has expired. Sign in again.', 'unauthenticated');
  if (code === '28000') throw new ApiError(401, msg ?? 'Sign in to continue.', 'unauthenticated');
  if (code === '42501') throw new ApiError(403, msg ?? 'Not allowed.', 'forbidden');
  if (code === 'P0002') throw new ApiError(404, msg ?? 'Not found.', 'not_found');
  if (code === '55000') throw new ApiError(409, msg ?? 'Not possible right now.', 'conflict');
  // Our own unique-rule messages are shown; Postgres' "duplicate key …" text (constraint names) is not.
  if (code === '23505') throw new ApiError(409, msg && !msg.startsWith('duplicate key') ? msg : 'Already exists.', 'conflict');
  if (code === '22023') throw new ApiError(400, msg ?? 'Invalid request.', 'invalid');
  if (code === '54000') throw new ApiError(429, msg ?? 'Too many attempts. Wait a minute.', 'rate_limited');
  if (res.status >= 500) throw new ApiError(503, 'Charging service is temporarily unavailable. Try again shortly.', 'db_unavailable');
  throw new ApiError(502, 'Unexpected response from the charging service.', 'upstream');
}

export const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
export const opt = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);
export const optNum = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));

export function mapConnector(r: Json, chargerConnected: boolean): Json {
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
    startMode: r.start_mode === 'card' ? 'card' : undefined,
    cardTapExpiresAt: r.start_mode === 'card' ? opt(r.card_tap_expires_at) : undefined,
    discountPhp: Number(r.discount_php ?? 0) > 0 ? Number(r.discount_php) : undefined,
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
    gateway: opt(r.gateway),
    // The checkout link only while it can still be paid.
    checkoutUrl: r.state === 'pending' && typeof r.checkout_url === 'string' && Date.parse(String(r.checkout_expires_at)) > Date.now() ? r.checkout_url : undefined,
    checkoutExpiresAt: opt(r.checkout_expires_at),
    settleAmount: optNum(r.settle_amount),
    settleRequestedAt: opt(r.settle_requested_at),
    settleAttempts: r.settle_attempts === undefined ? undefined : num(r.settle_attempts),
    settleError: opt(r.settle_error),
    reviewNote: opt(r.review_note),
    refundable: optNum(r.refundable),
    refunds: Array.isArray(r.refunds) ? (r.refunds as Json[]).map(mapRefund) : undefined,
  };
}

export function mapRefund(r: Json): Json {
  return {
    id: r.id,
    amount: num(r.amount),
    state: r.state,
    kind: r.kind ?? 'refund',
    reason: opt(r.reason),
    error: opt(r.error),
    claimExpiresAt: opt(r.claimExpiresAt),
    gatewayFailed: r.gatewayFailed === true ? true : undefined,
    createdAt: r.created_at ?? r.createdAt,
  };
}
