/**
 * Connector reservations on the Worker (migration 0015).
 *
 *   GET  /api/reservations                 the caller's reservations (newest first)
 *   POST /api/reservations                 { connectorId, provider?, idempotencyKey, returnUrl? }
 *   POST /api/reservations/:id/cancel
 *
 * The database decides everything (who may reserve, the fee, the length). The Worker only
 * sends what the database asked for: ReserveNow for a 'requested' reservation, a checkout for
 * an 'authorizing' one (the signed 'paid' webhook then answers action 'reserve'), and
 * CancelReservation when the holder cancels. A CALL that cannot be sent is reported to the
 * database at once, so nothing waits on a request that never left.
 */
import { ApiError, type Caller, type Json, readJsonBody, rest } from './api-common';
import type { Env } from './env';
import { registryReservationEvent, registryWritable } from './registry';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const PROVIDERS = new Set(['demo', 'gcash', 'maya', 'card', 'qrph']);

/** Fields the browser may see: never the idTag, the OCPP reservation id or checkout internals. */
export function mapReservation(r: Json): Json {
  const out: Json = {
    id: r.id,
    state: r.state,
    stationId: r.stationId,
    stationName: r.stationName,
    connectorId: r.connectorId,
    ocppConnectorId: r.ocppConnectorId,
    minutes: r.minutes,
    feePhp: Number(r.feePhp ?? 0),
    expiresAt: r.expiresAt ?? undefined,
    cancelRequested: r.cancelRequested === true,
    error: r.error ?? undefined,
    isTest: r.isTest === true,
    createdAt: r.createdAt,
    endedAt: r.endedAt ?? undefined,
  };
  const p = r.payment as Json | null | undefined;
  if (p) {
    out.payment = {
      id: p.id,
      provider: p.provider,
      state: p.state,
      isDemo: p.isDemo === true,
      holdAmount: Number(p.holdAmount),
      capturedAmount: p.capturedAmount === null || p.capturedAmount === undefined ? undefined : Number(p.capturedAmount),
    };
  }
  return out;
}

function stub(env: Env, identity: string) {
  return env.CHARGER.get(env.CHARGER.idFromName(identity));
}

/** ReserveNow for a 'requested' reservation; a CALL that cannot be sent fails it in the database. */
export async function sendReserveNow(env: Env, r: Json): Promise<boolean> {
  const identity = String(r.chargerIdentity ?? r.identity);
  const reservationId = String(r.id ?? r.reservationId);
  let sent: { ok: boolean; detail?: string };
  try {
    sent = await stub(env, identity).reserveNow({
      reservationId,
      ocppReservationId: Number(r.ocppReservationId),
      connectorId: Number(r.ocppConnectorId),
      idTag: String(r.idTag),
      expiresAt: String(r.expiresAt),
    });
  } catch {
    sent = { ok: false, detail: 'Charger connection unavailable' };
  }
  if (!sent.ok) {
    const f = await registryReservationEvent(env, identity, reservationId, 'rejected', sent.detail ?? 'Reservation not sent');
    if (!f.ok) console.error(`[reservation] reject for ${identity} not recorded: ${f.detail}`);
  }
  return sent.ok;
}

async function list(env: Env, caller: Caller): Promise<Json[]> {
  const rows = (await rest(env, 'rpc/cf_reservations', { jwt: caller.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN } })) as Json[];
  return rows.map(mapReservation);
}

async function create(
  env: Env,
  request: Request,
  caller: Caller,
  checkout: (r: Json, returnUrl: string) => Promise<string | undefined>,
): Promise<Json> {
  const b = (await readJsonBody(request, 2048)) as Json;
  const connectorId = typeof b.connectorId === 'string' && SAFE_ID.test(b.connectorId) ? b.connectorId : null;
  const provider = typeof b.provider === 'string' && PROVIDERS.has(b.provider) ? b.provider : null;
  const key = typeof b.idempotencyKey === 'string' ? b.idempotencyKey : '';
  const returnTemplate = typeof b.returnUrl === 'string' && b.returnUrl.length <= 300 ? b.returnUrl : '';
  if (!connectorId) throw new ApiError(400, 'connectorId is required.', 'invalid');
  if (b.provider !== undefined && b.provider !== null && !provider) throw new ApiError(400, 'Unknown payment method.', 'invalid');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new ApiError(400, 'idempotencyKey is required.', 'invalid');

  const r = (await rest(env, 'rpc/cf_reservation_create', {
    jwt: caller.jwt,
    method: 'POST',
    body: { p_token: env.OCPP_LOOKUP_TOKEN, p_connector_id: connectorId, p_provider: provider, p_idempotency_key: key },
  })) as Json;

  let checkoutUrl = typeof r.checkoutUrl === 'string' ? r.checkoutUrl : undefined;
  if (r.created === true && r.state === 'requested') {
    await sendReserveNow(env, r);
  } else if (r.created === true && r.state === 'authorizing') {
    checkoutUrl = await checkout({ ...r, sessionId: r.id, paymentId: r.paymentId }, returnTemplate.replace('{reservationId}', String(r.id)));
  }
  const fresh = (await list(env, caller)).find((x) => x.id === r.id) ?? mapReservation(r);
  return fresh.state === 'authorizing' && checkoutUrl ? { ...fresh, checkoutUrl } : fresh;
}

async function cancel(env: Env, caller: Caller, id: string): Promise<Json> {
  if (!UUID.test(id)) throw new ApiError(404, 'Reservation not found.', 'not_found');
  const r = (await rest(env, 'rpc/cf_reservation_cancel', { jwt: caller.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN, p_reservation_id: id } })) as Json;
  if (r.action === 'cancel') {
    const identity = String(r.chargerIdentity);
    let sent: { ok: boolean; detail?: string };
    try {
      sent = await stub(env, identity).cancelReservation(id, Number(r.ocppReservationId));
    } catch {
      sent = { ok: false, detail: 'Charger connection unavailable' };
    }
    if (!sent.ok) {
      // Not sent: the reservation stays active (the charger still holds it) and says why.
      const f = await registryReservationEvent(env, identity, id, 'cancel_failed', sent.detail ?? 'Cancel not sent');
      if (!f.ok) console.error(`[reservation] cancel_failed for ${identity} not recorded: ${f.detail}`);
    }
  }
  return (await list(env, caller)).find((x) => x.id === id) ?? mapReservation(r);
}

/** Routes for /api/reservations*, or undefined when the path is not a reservation path. */
export async function reservationRoute(
  request: Request,
  env: Env,
  path: string,
  caller: () => Caller,
  checkout: (r: Json, returnUrl: string) => Promise<string | undefined>,
): Promise<unknown> {
  const m = request.method;
  if (path === '/api/reservations' && m === 'GET') return list(env, caller());
  if (path === '/api/reservations' && m === 'POST') {
    const c = caller();
    if (!registryWritable(env)) throw new ApiError(503, 'Charging service is not configured.', 'not_configured');
    return create(env, request, c, checkout);
  }
  const p = path.match(/^\/api\/reservations\/([^/]+)\/cancel$/);
  if (p && m === 'POST') {
    const c = caller();
    if (!registryWritable(env)) throw new ApiError(503, 'Charging service is not configured.', 'not_configured');
    return cancel(env, c, p[1]);
  }
  return undefined;
}
