/**
 * Test-only trigger API for the tzi-OCTT test suite (MIT, github.com/tzi-app/tzi-OCTT,
 * docs/trigger_api.openapi.yaml). OCTT test cases have "Manual Actions" in which a
 * person makes the CSMS send a request; this API lets the suite do that over HTTP:
 *
 *   POST /__octt/<token>/api/octt/1.6/<stationId>/<kebab-action>   body = OCPP 1.6 payload
 *
 * The answer is the station's reply, sent once the station has answered, timed out,
 * or was found offline. Nothing here moves money or changes a charger's registry
 * record: the CALL goes to the charger's Durable Object only. The one database write is
 * `create-token`, which stores a test card (migration 0013) for the test account.
 *
 * Guardrails (all enforced, all tested):
 * - Off unless OCPP_TEST_TRIGGERS = "true". checkConfig refuses the whole Worker if
 *   it is "true" while ENVIRONMENT is production.
 * - Needs OCPP_TEST_TRIGGER_TOKEN (≥ 32 characters, a Worker secret) in the path,
 *   compared in constant time. Without a valid token: 404, as if the route did not exist.
 * - Only CF-TEST-OCTT-* station identities.
 * - Only the 1.6 actions listed in V16_TRIGGER_ACTIONS; the payload is passed as is
 *   (it is a test of the station's handling), capped at 16 KiB.
 * - The token and payloads are never logged.
 */
import { registryRpc } from './registry';
import type { Env } from './env';
import type { TestCallOutcome } from './charger-do';

export const OCTT_IDENTITY_RE = /^CF-TEST-OCTT-[A-Za-z0-9-]{1,32}$/;
export const TRIGGER_TIMEOUT_MS = 30_000;
const MAX_BODY = 16 * 1024;

/** kebab-case trigger name → OCPP 1.6 action (CSMS_SETUP.md, step 7). */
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

export function testTriggersRequested(env: Env): boolean {
  return env.OCPP_TEST_TRIGGERS === 'true';
}

/** Enabled only outside production and with a long enough token. */
export function testTriggersEnabled(env: Env): boolean {
  return (
    testTriggersRequested(env) &&
    ['preview', 'development'].includes(env.ENVIRONMENT) &&
    typeof env.OCPP_TEST_TRIGGER_TOKEN === 'string' &&
    env.OCPP_TEST_TRIGGER_TOKEN.length >= 32
  );
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

const notFound = () => new Response('Not Found\n', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/** Constant-time string comparison (length is not secret: the token length is fixed by policy). */
export function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export const TRIGGER_PATH_RE = /^\/__octt\/([^/]+)\/api\/octt\/(.+)$/;

export function isTriggerPath(pathname: string): boolean {
  return pathname.startsWith('/__octt/');
}

export async function handleTrigger(request: Request, env: Env): Promise<Response> {
  if (!testTriggersEnabled(env)) return notFound();
  const url = new URL(request.url);
  const m = url.pathname.match(TRIGGER_PATH_RE);
  if (!m || !safeEqual(m[1], env.OCPP_TEST_TRIGGER_TOKEN!)) return notFound();
  if (request.method !== 'POST') return json({ error: 'POST only' }, 405);

  const rest = m[2].split('/');
  if (rest[0] === 'set-basic-auth-password') {
    // Charger credentials live hashed in Supabase and are only set through the owner API. Refuse instead of pretending.
    return json({ error: `${rest[0]} is not supported on the Cloudflare endpoint` }, 501);
  }
  if (rest[0] === 'create-token' && rest.length === 1) {
    // A test card (migration 0013): only usable on CF-TEST chargers at a draft station with test mode on;
    // the database refuses to touch a real card.
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: 'Body too large' }, 413);
    let b: Record<string, unknown>;
    try {
      b = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return json({ error: 'Body must be JSON' }, 400);
    }
    const tag = typeof b?.token_id === 'string' ? b.token_id : '';
    const status = typeof b?.status === 'string' ? b.status : '';
    if (!/^[A-Za-z0-9]{4,20}$/.test(tag) || !['Accepted', 'Blocked', 'Expired'].includes(status)) {
      return json({ error: 'token_id (4-20 letters/digits) and status Accepted|Blocked|Expired are required' }, 400);
    }
    const r = await registryRpc(env, 'ocpp_worker_test_id_tag', { p_tag: tag, p_status: status });
    return r.ok ? json({ ok: true, token_id: tag.toUpperCase(), status }) : json({ error: 'Token not stored', detail: r.detail }, 502);
  }
  if (rest[0] !== '1.6' || rest.length !== 3) {
    return json({ error: 'Only /api/octt/1.6/<stationId>/<action> is supported on this endpoint' }, 501);
  }
  let identity: string;
  try {
    identity = decodeURIComponent(rest[1]);
  } catch {
    return json({ error: 'Bad station id' }, 400);
  }
  if (!OCTT_IDENTITY_RE.test(identity)) return json({ error: 'Only CF-TEST-OCTT-* stations' }, 403);
  const action = V16_TRIGGER_ACTIONS[rest[2]];
  if (!action) return json({ error: `Action ${rest[2]} is not supported` }, 501);

  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: 'Body too large' }, 413);
  let payload: unknown = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      return json({ error: 'Body must be JSON' }, 400);
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return json({ error: 'Body must be a JSON object' }, 400);

  const stub = env.CHARGER.get(env.CHARGER.idFromName(identity));
  const r = (await stub.testCall(action, payload as Record<string, unknown>, TRIGGER_TIMEOUT_MS - 2000)) as TestCallOutcome;
  switch (r.outcome) {
    case 'result':
      return json(r.payload);
    case 'error':
      return json({ error: `Station answered CALLERROR ${r.code}`, description: r.description }, 502);
    case 'offline':
      return json({ error: 'Station is not connected' }, 409);
    case 'timeout':
      return json({ error: `Station did not answer ${action}` }, 504);
  }
}
