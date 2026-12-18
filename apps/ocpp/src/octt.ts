/**
 * Test-only tzi-OCTT support for the Node CSMS (the reference implementation).
 * Same contract as apps/ocpp-worker/src/test-triggers.ts:
 *
 *   POST /__octt/<token>/api/octt/1.6/<stationId>/<kebab-action>   body = OCPP 1.6 payload
 *
 * Guardrails:
 * - Only in DEMO mode; loadConfig refuses OCTT_TRIGGERS=true in production mode.
 * - The token (≥ 32 characters) must be in the path; compared in constant time; 404 otherwise.
 * - Only SIM-OCTT-* identities: they are seeded as simulated chargers on a draft
 *   (never listed) DEMO station, so they can never meet a real charger, driver or payment.
 * - These test chargers log in with Basic auth using OCTT_CHARGER_PASSWORD, because
 *   tzi-OCTT cannot send the simulator secret. The password is hashed like any other
 *   charger credential and is never logged.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CHARGER_SALT_BYTES, CallTimeoutError, OcppError, formatChargerHash, type StationWithDetail } from '@achargex/shared';
import type { Store } from './store';
import type { Csms } from './csms';

export const OCTT_IDENTITY_RE = /^SIM-OCTT-[A-Za-z0-9-]{1,32}$/;
export const OCTT_STATION_ID = 'stn-octt-test';
/** The 1.6 stations tzi-OCTT uses with security profile 1 (CSMS_SETUP.md step 3), mapped to SIM-OCTT-* ids. */
export const OCTT_V16_IDENTITIES = ['SIM-OCTT-16-SP1'] as const;
export const TRIGGER_TIMEOUT_MS = 28_000;
const MAX_BODY = 16 * 1024;

export const V16_TRIGGER_ACTIONS: Readonly<Record<string, string>> = {
  'cancel-reservation': 'CancelReservation',
  'change-availability': 'ChangeAvailability',
  'change-configuration': 'ChangeConfiguration',
  'clear-cache': 'ClearCache',
  'clear-charging-profile': 'ClearChargingProfile',
  'get-composite-schedule': 'GetCompositeSchedule',
  'get-configuration': 'GetConfiguration',
  'get-diagnostics': 'GetDiagnostics',
  'get-local-list-version': 'GetLocalListVersion',
  'remote-start-transaction': 'RemoteStartTransaction',
  'remote-stop-transaction': 'RemoteStopTransaction',
  'reserve-now': 'ReserveNow',
  reset: 'Reset',
  'send-local-list': 'SendLocalList',
  'set-charging-profile': 'SetChargingProfile',
  'trigger-message': 'TriggerMessage',
  'unlock-connector': 'UnlockConnector',
  'update-firmware': 'UpdateFirmware',
};

export interface OcttOptions {
  token: string;
  chargerPassword: string;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

/** A draft (never listed) DEMO station holding the simulated OCTT test chargers. */
export function seedOcttStation(store: Store, chargerPassword: string): void {
  const now = new Date().toISOString();
  const station: StationWithDetail = {
    id: OCTT_STATION_ID,
    ownerId: 'demo-admin',
    name: 'DEMO tzi-OCTT test station',
    address: 'Test only',
    city: 'Test',
    lat: 7.07,
    lng: 125.6,
    listingStatus: 'draft',
    openingHours: '24/7',
    is24h: true,
    access: 'private',
    amenities: [],
    isDemo: true,
    source: 'simulator',
    updatedAt: now,
    chargers: [],
    connectors: [],
    tariffs: [{ id: 'trf-octt', pricePerKwh: 25 }],
  };
  for (const identity of OCTT_V16_IDENTITIES) {
    const chargerId = `chg-${identity.toLowerCase()}`;
    station.chargers.push({ id: chargerId, stationId: station.id, ocppIdentity: identity, isSimulated: true, connected: false, commissioned: true });
    station.connectors.push({
      id: `con-${identity.toLowerCase()}-1`, chargerId, ocppConnectorId: 1, label: `${identity}-1`, type: 'Type2', current: 'AC',
      powerKw: 22, status: 'Offline', statusUpdatedAt: now, tariffId: 'trf-octt',
    });
    // Hashed exactly like a generated credential (HMAC-SHA256, random salt).
    const salt = randomBytes(CHARGER_SALT_BYTES);
    const mac = createHmac('sha256', salt).update(chargerPassword, 'utf8').digest();
    store.chargerSecrets.set(identity, formatChargerHash(salt, mac));
  }
  store.putStation(station);
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Returns true when the request was a trigger path (handled or refused). */
export async function handleOcttTrigger(req: IncomingMessage, res: ServerResponse, csms: Csms, opts: OcttOptions | undefined): Promise<boolean> {
  const path = (req.url ?? '').split('?')[0];
  if (!path.startsWith('/__octt/')) return false;
  const m = path.match(/^\/__octt\/([^/]+)\/api\/octt\/(.+)$/);
  if (!opts || !m || !safeEqual(m[1], opts.token)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not Found\n');
    return true;
  }
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' }), true;
  const rest = m[2].split('/');
  if (rest[0] === 'set-basic-auth-password' || rest[0] === 'create-token') {
    return send(res, 501, { error: `${rest[0]} is not supported` }), true;
  }
  if (rest[0] !== '1.6' || rest.length !== 3) return send(res, 501, { error: 'Only /api/octt/1.6/<stationId>/<action> is supported' }), true;
  const identity = decodeURIComponent(rest[1]);
  if (!OCTT_IDENTITY_RE.test(identity)) return send(res, 403, { error: 'Only SIM-OCTT-* stations' }), true;
  const action = V16_TRIGGER_ACTIONS[rest[2]];
  if (!action) return send(res, 501, { error: `Action ${rest[2]} is not supported` }), true;

  const raw = await readBody(req);
  if (raw === null) return send(res, 413, { error: 'Body too large' }), true;
  let payload: unknown = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      return send(res, 400, { error: 'Body must be JSON' }), true;
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return send(res, 400, { error: 'Body must be a JSON object' }), true;

  const conn = csms.connections.get(identity);
  if (!conn || conn.version !== '1.6') return send(res, 409, { error: 'Station is not connected (OCPP 1.6)' }), true;
  try {
    const r = await conn.rpc.call(action, payload as Record<string, unknown>, TRIGGER_TIMEOUT_MS);
    send(res, 200, r);
  } catch (e) {
    if (e instanceof CallTimeoutError) send(res, 504, { error: `Station did not answer ${action}` });
    else if (e instanceof OcppError) send(res, 502, { error: `Station answered CALLERROR ${e.code}`, description: e.message });
    else send(res, 409, { error: 'Station connection closed' });
  }
  return true;
}
