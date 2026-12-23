/**
 * Owner (Network) API on the Worker, served when OWNER_API = "true". Same paths
 * as the Node service (apps/ocpp/src/api.ts) where the shapes allow it; see
 * docs/cloudflare-owner-operator-api.md.
 *
 *   GET   /api/owner/profile                       role + owner application
 *   POST  /api/owner/apply                         { businessName, tin?, contactEmail?, contactPhone? }
 *   GET   /api/stations?scope=mine                 the caller's stations (any listing state)
 *   POST  /api/stations                            onboarding; charger passwords returned once
 *   GET   /api/owner/stations/:id                  station + review history
 *   PATCH /api/stations/:id                        { name?, address?, openingHours?, is24h?, tariffs? }
 *   POST  /api/stations/:id/status                 { to, note? }
 *   GET   /api/stations/:id/qr                     label metadata (never tokens)
 *   POST  /api/stations/:id/qr                     { connectorId?, expiresInHours?, forceNew? } → token once
 *   POST  /api/qr/:ref/revoke                      ref = label id or token
 *   GET   /api/qr/:token                           public, read-only resolution
 *   POST  /api/stations/:id/chargers/:cid/rotate-password
 *   POST  /api/stations/:id/chargers/:cid/commission   (admin)
 *   GET   /api/stations/:id/chargers/:cid/connection
 *   GET   /api/network/sessions                    sessions at the caller's stations, no driver identity
 *   GET   /api/network/summary?from&to             revenue, energy, availability per station
 *   GET   /api/admin/owner-applications            (admin)
 *   POST  /api/admin/owner-applications/:userId    { approve, note? } (admin)
 *
 * Every rule (role, ownership, listing transitions, validation, audit) is enforced
 * in the SQL functions of migration 0008, which see the caller's own JWT. The
 * Worker adds the Worker token, generates charger passwords (only verifiers go to
 * the database) and reads live connection state from the charger's Durable Object.
 */
import { dispatchToCharger, reconcileCommand } from './operator-api';
import { CHARGER_SALT_BYTES, formatChargerHash, generateChargerPassword, parseQrPayload } from '@achargex/shared';
import { ApiError, type Caller, type Json, mapStation, readJsonBody, requireCaller, rest } from './api-common';
import type { Env } from './env';
import { registryWritable } from './registry';
import type { ConnectionInfo } from './charger-do';

export function ownerApiEnabled(env: Env): boolean {
  return env.OWNER_API === 'true';
}

const SAFE_ID = /^[A-Za-z0-9._:-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_BODY_BYTES = 64 * 1024;

/** Server-generated charger password and its salted verifier (the format in packages/shared). */
export async function newChargerCredential(): Promise<{ password: string; verifier: string }> {
  const password = generateChargerPassword();
  const salt = crypto.getRandomValues(new Uint8Array(CHARGER_SALT_BYTES));
  const key = await crypto.subtle.importKey('raw', salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(password)));
  return { password, verifier: formatChargerHash(salt, mac) };
}

const readBody = (request: Request) => readJsonBody(request, MAX_BODY_BYTES);

function needRegistry(env: Env): void {
  if (!registryWritable(env)) throw new ApiError(503, 'Owner service is not configured.', 'not_configured');
}

function rpc(env: Env, name: string, caller: Caller | null, body: Json): Promise<unknown> {
  return rest(env, `rpc/${name}`, { jwt: caller?.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN, ...body } });
}

function safeId(v: string, what: string): string {
  const id = decodeURIComponent(v);
  if (!SAFE_ID.test(id)) throw new ApiError(404, `${what} not found.`, 'not_found');
  return id;
}

function ocppUrl(request: Request, identity: string): string {
  return `wss://${new URL(request.url).host}/ocpp/${identity}`;
}

function qrUrl(env: Env, token: string | null | undefined): string | undefined {
  const base = (env.PUBLIC_APP_URL ?? '').replace(/\/+$/, '');
  return token && /^https:\/\/[^/]+/.test(base) ? `${base}/q/${token}` : undefined;
}

/** The connection card shown to the owner. The password appears only on create/rotate. */
function connectionCard(request: Request, identity: string, password?: string): Json {
  return {
    identity,
    url: ocppUrl(request, identity),
    password,
    supportedVersions: ['OCPP 1.6J'],
    security: 'Security Profile 1: HTTP Basic auth over TLS (username = charge point identity).',
  };
}

function chargerStub(env: Env, identity: string) {
  return env.CHARGER.get(env.CHARGER.idFromName(identity));
}

async function liveInfo(env: Env, identity: string): Promise<ConnectionInfo | null> {
  try {
    return (await chargerStub(env, identity).connectionInfo()) as unknown as ConnectionInfo;
  } catch {
    return null; // never infer "online" when the Durable Object cannot be asked
  }
}

async function createStation(env: Env, request: Request, caller: Caller): Promise<Json> {
  const body = await readBody(request);
  const key = String(body.idempotencyKey ?? request.headers.get('Idempotency-Key') ?? '');
  if (!IDEMPOTENCY_KEY.test(key)) throw new ApiError(400, 'idempotencyKey is required (8-64 letters, digits, - or _).', 'invalid');
  const chargers = Array.isArray(body.chargers) ? body.chargers : [];
  if (chargers.length < 1 || chargers.length > 20) throw new ApiError(400, 'Add between 1 and 20 chargers.', 'invalid');
  const creds = await Promise.all(chargers.map(() => newChargerCredential()));
  const { idempotencyKey: _k, ...station } = body;
  const r = (await rpc(env, 'cf_owner_station_create', caller, {
    p_station: station,
    p_verifiers: creds.map((c) => c.verifier),
    p_idempotency_key: key,
  })) as { replayed: boolean; station: Json; credentials: { chargerId: string; ocppIdentity: string }[] };
  // Pair each new identity with the password generated for it, in charger order.
  const credentials = r.replayed ? [] : r.credentials.map((c, i) => ({ chargerId: c.chargerId, ...connectionCard(request, c.ocppIdentity, creds[i].password) }));
  return { station: mapStation(r.station), credentials, replayed: r.replayed };
}

function mapQrLabel(env: Env, label: Json, token?: string | null): Json {
  return { ...label, token: token ?? undefined, url: qrUrl(env, token) };
}

async function chargerRow(env: Env, caller: Caller, stationId: string, chargerId: string): Promise<Json> {
  return (await rpc(env, 'cf_owner_charger', caller, { p_station_id: stationId, p_charger_id: chargerId })) as Json;
}

/** Returns undefined when the path is not an owner route, so the customer API can answer. */
export async function ownerRoute(request: Request, env: Env, path: string): Promise<unknown> {
  const m = request.method;
  const url = new URL(request.url);
  let p: RegExpMatchArray | null;

  // Public QR resolution: read-only; never starts or authorizes charging.
  if ((p = path.match(/^\/api\/qr\/([^/]+)$/)) && m === 'GET') {
    needRegistry(env);
    let raw: string;
    try {
      raw = decodeURIComponent(p[1]);
    } catch {
      return { ok: false, reason: 'malformed' };
    }
    const token = parseQrPayload(raw);
    if (!token) return { ok: false, reason: 'malformed' };
    return rpc(env, 'cf_qr_resolve', null, { p_qr: token });
  }

  const isOwnerPath =
    path.startsWith('/api/owner/') ||
    path.startsWith('/api/network/') ||
    path.startsWith('/api/admin/owner-applications') ||
    (path === '/api/stations' && (m === 'POST' || url.searchParams.get('scope') === 'mine')) ||
    /^\/api\/stations\/[^/]+(\/status|\/qr|\/chargers\/[^/]+\/(rotate-password|commission|connection|availability))$/.test(path) ||
    (/^\/api\/stations\/[^/]+$/.test(path) && m === 'PATCH') ||
    /^\/api\/qr\/[^/]+\/revoke$/.test(path);
  if (!isOwnerPath) return undefined;

  const caller = requireCaller(request);
  needRegistry(env);

  if (path === '/api/owner/profile' && m === 'GET') return rpc(env, 'cf_owner_profile', caller, {});
  if (path === '/api/owner/apply' && m === 'POST') return rpc(env, 'cf_owner_apply', caller, { p_application: await readBody(request) });

  if (path === '/api/stations' && m === 'GET') {
    const rows = (await rpc(env, 'cf_owner_stations', caller, {})) as Json[];
    return rows.map(mapStation);
  }
  if (path === '/api/stations' && m === 'POST') return createStation(env, request, caller);

  if ((p = path.match(/^\/api\/owner\/stations\/([^/]+)$/)) && m === 'GET') {
    const r = (await rpc(env, 'cf_owner_station', caller, { p_station_id: safeId(p[1], 'Station') })) as Json;
    return { ...mapStation(r), reviews: r.reviews };
  }
  if ((p = path.match(/^\/api\/stations\/([^/]+)$/)) && m === 'PATCH') {
    const body = await readBody(request);
    const patch: Json = {};
    for (const k of ['name', 'address', 'openingHours', 'is24h', 'tariffs']) if (k in body) patch[k] = body[k];
    return mapStation((await rpc(env, 'cf_owner_station_update', caller, { p_station_id: safeId(p[1], 'Station'), p_patch: patch })) as Json);
  }
  if ((p = path.match(/^\/api\/stations\/([^/]+)\/status$/)) && m === 'POST') {
    const body = await readBody(request);
    const note = typeof body.note === 'string' ? body.note.slice(0, 300) : null;
    return mapStation(
      (await rpc(env, 'cf_station_transition', caller, { p_station_id: safeId(p[1], 'Station'), p_to: String(body.to ?? ''), p_note: note })) as Json,
    );
  }

  if ((p = path.match(/^\/api\/stations\/([^/]+)\/qr$/))) {
    const stationId = safeId(p[1], 'Station');
    if (m === 'GET') return ((await rpc(env, 'cf_owner_qr_list', caller, { p_station_id: stationId })) as Json[]).map((l) => mapQrLabel(env, l));
    if (m === 'POST') {
      const body = await readBody(request);
      const connectorId = body.connectorId === undefined || body.connectorId === null ? null : safeId(String(body.connectorId), 'Connector');
      const hours = body.expiresInHours === undefined || body.expiresInHours === null ? null : Number(body.expiresInHours);
      if (hours !== null && !Number.isInteger(hours)) throw new ApiError(400, 'expiresInHours must be a whole number of hours.', 'invalid');
      const r = (await rpc(env, 'cf_owner_qr_create', caller, {
        p_station_id: stationId,
        p_connector_id: connectorId,
        p_expires_hours: hours,
        p_force_new: body.forceNew === true,
      })) as { reused: boolean; label: Json; token: string | null };
      return { ...mapQrLabel(env, r.label, r.token), reused: r.reused };
    }
  }
  if ((p = path.match(/^\/api\/qr\/([^/]+)\/revoke$/)) && m === 'POST') {
    const ref = decodeURIComponent(p[1]);
    if (!UUID.test(ref) && !/^[A-Za-z0-9_-]{16,64}$/.test(ref)) throw new ApiError(404, 'QR label not found.', 'not_found');
    return mapQrLabel(env, (await rpc(env, 'cf_owner_qr_revoke', caller, { p_ref: ref })) as Json);
  }

  // Out of service / back in service (0022): durable command row, then the same dispatch as Control.
  if ((p = path.match(/^\/api\/owner\/commands\/([^/]+)$/)) && m === 'GET') {
    if (!UUID.test(p[1])) throw new ApiError(404, 'Command not found.', 'not_found');
    return reconcileCommand(env, (await rpc(env, 'cf_owner_command', caller, { p_command_id: p[1].toLowerCase() })) as Json);
  }
  if ((p = path.match(/^\/api\/stations\/([^/]+)\/chargers\/([^/]+)\/availability$/)) && m === 'POST') {
    const stationId = safeId(p[1], 'Station');
    const chargerId = safeId(p[2], 'Charger');
    const b = (await readJsonBody(request, 1024)) as { id?: unknown; type?: unknown };
    if (b.type !== 'Operative' && b.type !== 'Inoperative') throw new ApiError(400, 'type must be Operative or Inoperative.', 'bad_request');
    const id = typeof b.id === 'string' && UUID.test(b.id) ? b.id.toLowerCase() : crypto.randomUUID();
    const identity = String((await chargerRow(env, caller, stationId, chargerId)).ocpp_identity);
    const row = (await rpc(env, 'cf_owner_charger_availability', caller, {
      p_command_id: id, p_station_id: stationId, p_identity: identity, p_type: b.type,
    })) as Json & { created: boolean };
    if (!row.created) return reconcileCommand(env, row);
    return dispatchToCharger(env, row, identity, id, 'availability', row.params as Json);
  }

  if ((p = path.match(/^\/api\/stations\/([^/]+)\/chargers\/([^/]+)\/(rotate-password|commission|connection)$/))) {
    const stationId = safeId(p[1], 'Station');
    const chargerId = safeId(p[2], 'Charger');
    const action = p[3];
    if (action === 'connection' && m === 'GET') {
      const c = await chargerRow(env, caller, stationId, chargerId);
      const identity = String(c.ocpp_identity);
      return {
        ...connectionCard(request, identity),
        hasPassword: Boolean(c.has_password),
        passwordRotatedAt: c.password_rotated_at ?? undefined,
        commissioned: Boolean(c.commissioned),
        live: await liveInfo(env, identity),
      };
    }
    if (action === 'rotate-password' && m === 'POST') {
      const cred = await newChargerCredential();
      const r = (await rpc(env, 'cf_owner_rotate_password', caller, { p_station_id: stationId, p_charger_id: chargerId, p_verifier: cred.verifier })) as {
        ocppIdentity: string;
      };
      // The old password no longer works for new logins; close any socket that used it.
      let disconnected = 0;
      try {
        disconnected = await chargerStub(env, r.ocppIdentity).dropConnection('Charger password rotated');
      } catch {
        /* the rotation is committed; the socket closes on its next reconnect anyway */
      }
      return { chargerId, ...connectionCard(request, r.ocppIdentity, cred.password), disconnected };
    }
    if (action === 'commission' && m === 'POST') {
      const c = await chargerRow(env, caller, stationId, chargerId);
      const live = await liveInfo(env, String(c.ocpp_identity));
      if (!live?.connected || !live.bootedThisConnection) {
        throw new ApiError(409, 'The charger must be connected with an accepted BootNotification before commissioning.', 'conflict');
      }
      return mapStation((await rpc(env, 'cf_admin_commission', caller, { p_station_id: stationId, p_charger_id: chargerId })) as Json);
    }
  }

  if (path === '/api/owner/earnings' && m === 'GET') return rpc(env, 'cf_owner_earnings', caller, {}); // 0027: the caller's own ledger
  if (path === '/api/network/sessions' && m === 'GET') {
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? 100) || 100));
    return rpc(env, 'cf_owner_sessions', caller, { p_limit: limit });
  }
  if (path === '/api/network/summary' && m === 'GET') {
    const to = url.searchParams.get('to') ?? new Date().toISOString();
    const from = url.searchParams.get('from') ?? new Date(Date.parse(to) - 30 * 86_400_000).toISOString();
    if (Number.isNaN(Date.parse(from)) || Number.isNaN(Date.parse(to))) throw new ApiError(400, 'from and to must be ISO dates.', 'invalid');
    return rpc(env, 'cf_owner_summary', caller, { p_from: from, p_to: to });
  }

  if (path === '/api/admin/owner-applications' && m === 'GET') return rpc(env, 'cf_admin_owner_applications', caller, {});
  if ((p = path.match(/^\/api\/admin\/owner-applications\/([^/]+)$/)) && m === 'POST') {
    const userId = decodeURIComponent(p[1]);
    if (!UUID.test(userId)) throw new ApiError(404, 'Application not found.', 'not_found');
    const body = await readBody(request);
    if (typeof body.approve !== 'boolean') throw new ApiError(400, 'approve must be true or false.', 'invalid');
    return rpc(env, 'cf_admin_owner_decide', caller, {
      p_user_id: userId,
      p_approve: body.approve,
      p_note: typeof body.note === 'string' ? body.note.slice(0, 300) : null,
    });
  }

  throw new ApiError(404, 'Not found.', 'not_found');
}
