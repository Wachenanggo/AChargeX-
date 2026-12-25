/**
 * Operator console (Control) API on the Worker, served when CONTROL_API = "true".
 * Same paths and response shapes as the Node service where the data exists.
 *
 *   GET  /api/control/overview
 *   GET  /api/stations?scope=all
 *   GET  /api/control/chargers
 *   GET  /api/control/chargers/:identity            + live state from the charger's DO
 *   POST /api/control/chargers/:identity/commands   { command, params?, id? }
 *   GET  /api/control/chargers/:identity/diagnostics  (admin) the last diagnostic file (0034, diagnostics.ts)
 *   GET  /api/control/commands/:id
 *   GET  /api/control/sessions
 *   GET  /api/control/payments                      (admin) with refunds and the refundable amount
 *   POST /api/control/payments/:id/refund           (admin) { amount, reason, idempotencyKey } (0012)
 *   POST /api/control/refunds/:id/retry             (admin) { reason, checked } re-issue a failed refund (0026)
 *   GET  /api/control/settlements                   (admin) owner balances, terms and payouts (0027)
 *   POST /api/control/owners/:id/terms|adjust       (admin) commission terms; ledger correction with a reason
 *   POST /api/control/payouts, /payouts/:id         (admin) make drafts; { action: approve|paid|cancel|returned, text }
 *   POST /api/control/id-tags/block                 (admin) { tag, blocked, reason } (0014)
 *   GET  /api/control/account-deletions             (admin) open deletion requests (0018)
 *   POST /api/control/account-deletions/:id/complete (admin) remove personal data, keep financial records
 *   GET/POST /api/control/vouchers, POST /api/control/vouchers/off   (admin) (0016)
 *   GET/POST /api/control/alert-email              own choice of alerts by email { level } (0034)
 *   GET  /api/control/users?q=                      (super admin) staff, or people found by name or email (0034)
 *   POST /api/control/users/:id/role                (super admin) { role, reason }
 *   GET  /api/control/alerts
 *   POST /api/control/alerts/:id/ack
 *   /api/control/directory…                         stations of others (evcs-api.ts)
 *   GET  /api/control/audit                         (admin)
 *   GET  /api/control/reconciliation                (admin)
 *
 * Roles and validation live in migration 0009. A command row is written (pending)
 * before the Durable Object is asked to send anything; the answer is recorded by the
 * DO (registryCommandResult) and copied again here when a read finds the DB behind.
 * The per-charger message log lives in the charger's DO (frame-log.ts), with card numbers masked.
 */
import { ApiError, type Caller, type Json, mapConnector, mapPayment, mapSession, mapStation, opt, readJsonBody, requireCaller, rest } from './api-common';
import type { ConnectionInfo } from './charger-do';
import { evcsControlRoute } from './evcs-api';
import type { CommandRecord } from './commands16';
import type { Env } from './env';
import type { DiagnosticsInfo } from './diagnostics';
import type { LoggedFrame } from './frame-log';
import { registryCommandResult, registryStartFailed, registryWritable } from './registry';
import { notificationJobsEnabled } from './notifications';

export function controlApiEnabled(env: Env): boolean {
  return env.CONTROL_API === 'true';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTITY = /^[A-Za-z0-9._:\-*]{1,48}$/;
const MAX_BODY_BYTES = 16 * 1024;

function rpc(env: Env, name: string, caller: Caller, body: Json): Promise<unknown> {
  return rest(env, `rpc/${name}`, { jwt: caller.jwt, method: 'POST', body: { p_token: env.OCPP_LOOKUP_TOKEN, ...body } });
}

function chargerStub(env: Env, identity: string) {
  return env.CHARGER.get(env.CHARGER.idFromName(identity));
}

const readBody = (request: Request) => readJsonBody(request, MAX_BODY_BYTES);

function identityFrom(raw: string): string {
  const id = decodeURIComponent(raw);
  if (!IDENTITY.test(id)) throw new ApiError(404, 'Charger not found.', 'not_found');
  return id;
}

function mapCharger(c: Json): Json {
  return {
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
  };
}

function mapStationRef(s: Json): Json {
  return { id: s.id, name: s.name, city: s.city, listingStatus: s.listing_status };
}

/** Commands whose result is what the session did, written by the database. */
const SETTLED_BY_SESSION = new Set(['stopSession', 'startSession', 'testCharge']);

/** The DO's view of a command, copied into Supabase when the database still says pending. */
async function reconcile(env: Env, row: Json): Promise<Json> {
  if (row.status !== 'pending' || SETTLED_BY_SESSION.has(String(row.command)) || !registryWritable(env)) return row;
  let rec: CommandRecord | null = null;
  try {
    rec = (await chargerStub(env, String(row.chargerIdentity)).getCommand(String(row.id))) as unknown as CommandRecord | null;
  } catch {
    return row;
  }
  if (!rec || rec.status === 'pending') return row;
  const r = await registryCommandResult(env, String(row.id), rec.status, rec.detail ?? null);
  return r.ok ? (r.result as Json) : { ...row, status: rec.status, detail: rec.detail, completedAt: rec.completedAt };
}

/** Sends the start the database prepared. A start that was not sent fails the session, which settles the command. */
async function sendStart(env: Env, caller: Caller, identity: string, id: string, send: Json, row: Json): Promise<Json> {
  let sent: { ok: boolean; detail?: string };
  try {
    sent = await chargerStub(env, identity).remoteStart(String(send.sessionId), String(send.idTag), Number(send.ocppConnectorId));
  } catch {
    sent = { ok: false, detail: 'Charger connection unavailable' };
  }
  if (sent.ok) return row;
  const f = await registryStartFailed(env, identity, String(send.sessionId), sent.detail ?? 'Start not sent');
  if (!f.ok) console.error(`[control] start_failed for ${identity} failed: ${f.detail}`);
  return (await rpc(env, 'cf_control_command', caller, { p_command_id: id })) as Json;
}

async function runCommand(env: Env, request: Request, caller: Caller, identity: string): Promise<Json> {
  if (!registryWritable(env)) throw new ApiError(503, 'Control service is not configured.', 'not_configured');
  const body = await readBody(request);
  const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id.toLowerCase() : crypto.randomUUID();
  const command = String(body.command ?? '');
  const params = body.params && typeof body.params === 'object' && !Array.isArray(body.params) ? (body.params as Json) : {};

  // 1. The durable row, written before anything is sent. SQL checks role and params.
  const { send, ...row } = (await rpc(env, 'cf_control_command_create', caller, {
    p_command_id: id,
    p_identity: identity,
    p_command: command,
    p_params: params,
  })) as Json & { created: boolean; send?: Json };
  if (!row.created) return reconcile(env, row);
  if (send) return sendStart(env, caller, identity, id, send, row);
  const saved = row.params as Json;

  // 2. Dispatch. Each outcome is reported to SQL; only the charger's answer is success.
  const report = async (status: string, detail: unknown): Promise<Json> => {
    const r = await registryCommandResult(env, id, status, detail);
    return r.ok ? (r.result as Json) : { ...row, status, detail };
  };

  if (command === 'stopSession') {
    let stop: Json;
    try {
      stop = (await rpc(env, 'cf_session_stop', caller, { p_session_id: saved.sessionId })) as Json;
    } catch (e) {
      await report('error', { message: e instanceof ApiError ? e.message : 'Stop request failed' });
      throw e;
    }
    if (stop.action === 'stop') {
      const out = await chargerStub(env, String(stop.chargerIdentity)).remoteStop(Number(stop.transactionId));
      if (!out.ok) return report('dispatch_failed', { message: out.detail ?? 'RemoteStop not sent' });
      // Sent or queued for the next connection: the row stays pending until the session settles it.
      return { ...(await report('Accepted', null)), queued: out.queued === true };
    }
    return report('Accepted', null); // cancelled before charging started; settled from the session
  }

  // The charger uploads to this Worker, at the address this request came to.
  return dispatchToCharger(env, row, identity, id, command, command === 'diagnostics' ? { ...saved, origin: new URL(request.url).origin } : saved);
}

async function diagnosticsFile(env: Env, caller: Caller, identity: string): Promise<Response> {
  await rpc(env, 'cf_control_diagnostics_open', caller, { p_identity: identity });
  const file = (await chargerStub(env, identity).readDiagnostics()) as { fileName: string; bytes: Uint8Array } | null;
  if (!file) throw new ApiError(404, 'There is no diagnostic file for this charger.', 'not_found');
  return new Response(file.bytes, {
    headers: { 'Content-Type': 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Disposition': `attachment; filename="${file.fileName}"` },
  });
}

/**
 * Send a command whose durable row already exists to the charger DO and report the outcome to SQL.
 * Only the charger's CALLRESULT makes it Accepted; anything else is recorded as such.
 */
export async function dispatchToCharger(env: Env, row: Json, identity: string, id: string, command: string, saved: Json): Promise<Json> {
  const report = async (status: string, detail: unknown): Promise<Json> => {
    const r = await registryCommandResult(env, id, status, detail);
    return r.ok ? (r.result as Json) : { ...row, status, detail };
  };
  let rec: CommandRecord | { error: string };
  try {
    rec = (await chargerStub(env, identity).command(id, command, saved)) as unknown as CommandRecord | { error: string };
  } catch {
    return report('dispatch_failed', { message: 'Charger connection service unavailable' });
  }
  if ('error' in rec) return report('dispatch_failed', { message: rec.error });
  if (rec.status !== 'pending') return report(rec.status, rec.detail ?? null);
  return row;
}

/** Bring a pending command row up to date from the charger DO (exported for the owner routes). */
export const reconcileCommand = (env: Env, row: Json) => reconcile(env, row);

async function chargerDetail(env: Env, caller: Caller, identity: string): Promise<Json> {
  const r = (await rpc(env, 'cf_control_charger', caller, { p_identity: identity })) as Json;
  let live: ConnectionInfo | null = null;
  let log: LoggedFrame[] | undefined;
  let diagnostics: DiagnosticsInfo | null = null;
  try {
    const stub = chargerStub(env, identity);
    live = (await stub.connectionInfo()) as unknown as ConnectionInfo;
    log = (await stub.frameLog()) as LoggedFrame[];
    diagnostics = (await stub.diagnosticsInfo()) as DiagnosticsInfo | null;
  } catch {
    live = null; // unknown, never "online"
  }
  const charger = mapCharger(r.charger as Json);
  const connected = live?.connected === true;
  const commands = await Promise.all(((r.commands as Json[]) ?? []).map((c) => reconcile(env, c)));
  return {
    charger: { ...charger, connected },
    live: { ...(live ?? { connected: false }), version: connected ? charger.ocppVersion ?? '1.6' : undefined, since: live?.connectedAt },
    station: mapStationRef(r.station as Json),
    connectors: ((r.connectors as Json[]) ?? []).map((k) => mapConnector(k, connected)),
    sessions: ((r.sessions as Json[]) ?? []).map(mapSession),
    commands,
    diagnostics: diagnostics ?? undefined,
    log: log?.map((l) => ({ ...l, chargerIdentity: identity })),
  };
}

/** Returns undefined when the path is not a Control route. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function operatorRoute(request: Request, env: Env, path: string): Promise<unknown> {
  const m = request.method;
  const url = new URL(request.url);
  const isControl = path.startsWith('/api/control/') || (path === '/api/stations' && m === 'GET' && url.searchParams.get('scope') === 'all');
  if (!isControl) return undefined;
  const caller = requireCaller(request);
  let p: RegExpMatchArray | null;

  if (/^\/api\/control\/directory(\/|$)/.test(path)) return evcsControlRoute(request, env, path, caller);
  if (path === '/api/stations') return ((await rpc(env, 'cf_control_stations', caller, {})) as Json[]).map(mapStation);
  if (path === '/api/control/overview' && m === 'GET') return rpc(env, 'cf_control_overview', caller, {});
  if (path === '/api/control/chargers' && m === 'GET') {
    const rows = (await rpc(env, 'cf_control_chargers', caller, {})) as Json[];
    return rows.map((c) => {
      const ch = mapCharger(c);
      return {
        ...ch,
        live: { connected: ch.connected, version: ch.connected ? ch.ocppVersion : undefined },
        station: mapStationRef(c.station as Json),
        connectors: ((c.connectors as Json[]) ?? []).map((k) => mapConnector(k, Boolean(ch.connected))),
      };
    });
  }
  if ((p = path.match(/^\/api\/control\/chargers\/([^/]+)$/)) && m === 'GET') return chargerDetail(env, caller, identityFrom(p[1]));
  if ((p = path.match(/^\/api\/control\/chargers\/([^/]+)\/commands$/)) && m === 'POST') return runCommand(env, request, caller, identityFrom(p[1]));
  if ((p = path.match(/^\/api\/control\/chargers\/([^/]+)\/diagnostics$/)) && m === 'GET') return diagnosticsFile(env, caller, identityFrom(p[1]));
  if (path === '/api/control/alert-email' && (m === 'GET' || m === 'POST')) {
    const out = m === 'GET'
      ? await rpc(env, 'cf_control_alert_email', caller, {})
      : await rpc(env, 'cf_control_alert_email_set', caller, { p_level: String((await readBody(request)).level ?? '').slice(0, 20) });
    // Say it when this server does not send email yet, instead of letting people wait for one.
    return { ...(out as Json), sending: notificationJobsEnabled(env) && env.EMAIL_PROVIDER === 'resend' && Boolean(env.RESEND_API_KEY && env.EMAIL_FROM) };
  }
  if (path === '/api/control/users' && m === 'GET') return rpc(env, 'cf_admin_users', caller, { p_search: (url.searchParams.get('q') ?? '').slice(0, 100) });
  if ((p = path.match(/^\/api\/control\/users\/([^/]+)\/role$/)) && m === 'POST') {
    if (!UUID.test(p[1])) throw new ApiError(404, 'Person not found.', 'not_found');
    const b = await readBody(request);
    return rpc(env, 'cf_admin_user_role', caller, { p_user: p[1], p_role: String(b.role ?? '').slice(0, 20), p_reason: String(b.reason ?? '').slice(0, 201) });
  }
  if ((p = path.match(/^\/api\/control\/commands\/([^/]+)$/)) && m === 'GET') {
    if (!UUID.test(p[1])) throw new ApiError(404, 'Command not found.', 'not_found');
    return reconcile(env, (await rpc(env, 'cf_control_command', caller, { p_command_id: p[1] })) as Json);
  }
  if (path === '/api/control/sessions' && m === 'GET') return ((await rpc(env, 'cf_control_sessions', caller, {})) as Json[]).map(mapSession);
  if (path === '/api/control/payments' && m === 'GET') return ((await rpc(env, 'cf_control_payments', caller, {})) as Json[]).map(mapPayment);
  if ((p = path.match(/^\/api\/control\/payments\/([^/]+)\/refund$/)) && m === 'POST') {
    if (!UUID.test(p[1])) throw new ApiError(404, 'Payment not found.', 'not_found');
    const b = await readBody(request);
    const amount = typeof b.amount === 'number' && Number.isFinite(b.amount) ? Math.round(b.amount * 100) / 100 : NaN;
    const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 200) : '';
    const key = typeof b.idempotencyKey === 'string' ? b.idempotencyKey : '';
    if (!(amount > 0 && amount <= 1500)) throw new ApiError(400, 'Refund amount must be between PHP 0.01 and PHP 1500.', 'invalid');
    if (reason.length < 3) throw new ApiError(400, 'A reason is required.', 'invalid');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(key)) throw new ApiError(400, 'idempotencyKey is required.', 'invalid');
    return rpc(env, 'cf_admin_refund', caller, { p_payment_id: p[1], p_amount: amount, p_reason: reason, p_idempotency_key: key });
  }
  if ((p = path.match(/^\/api\/control\/refunds\/([^/]+)\/retry$/)) && m === 'POST') {
    if (!UUID.test(p[1])) throw new ApiError(404, 'Refund not found.', 'not_found');
    const b = await readBody(request);
    const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 200) : '';
    if (reason.length < 3) throw new ApiError(400, 'A reason is required.', 'invalid');
    return rpc(env, 'cf_admin_refund_retry', caller, { p_refund_id: p[1], p_reason: reason, p_checked: b.checked === true });
  }
  if (path === '/api/control/settlements' && m === 'GET') return rpc(env, 'cf_control_settlements', caller, {});
  if ((p = path.match(/^\/api\/control\/owners\/([^/]+)\/(terms|adjust)$/)) && m === 'POST') {
    if (!UUID.test(p[1])) throw new ApiError(404, 'Owner not found.', 'not_found');
    const b = await readBody(request);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : null);
    if (p[2] === 'adjust') return rpc(env, 'cf_admin_ledger_adjust', caller, { p_owner: p[1], p_amount: num(b.amount), p_reason: text(b.reason, 201), p_key: text(b.idempotencyKey, 65) });
    return rpc(env, 'cf_admin_owner_terms', caller, {
      p_owner: p[1], p_commission: num(b.commissionPercent), p_fee_bearer: text(b.feeBearer, 10), p_hold_days: Number.isInteger(b.holdDays) ? b.holdDays : null,
      p_min_payout: num(b.minPayout), p_payout_label: text(b.account, 61),
    });
  }
  if (path === '/api/control/payouts' && m === 'POST') return rpc(env, 'cf_admin_payouts_create', caller, {});
  if ((p = path.match(/^\/api\/control\/payouts\/([^/]+)$/)) && m === 'POST') {
    if (!UUID.test(p[1])) throw new ApiError(404, 'Payout not found.', 'not_found');
    const b = await readBody(request);
    return rpc(env, 'cf_admin_payout_set', caller, { p_payout: p[1], p_action: typeof b.action === 'string' ? b.action.slice(0, 20) : '', p_text: typeof b.text === 'string' ? b.text.slice(0, 201) : null });
  }
  if (path === '/api/control/id-tags/block' && m === 'POST') {
    const b = await readBody(request);
    const tag = typeof b.tag === 'string' ? b.tag.trim() : '';
    const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (!/^[A-Za-z0-9:.\s-]{4,40}$/.test(tag)) throw new ApiError(400, 'Enter the card number.', 'invalid');
    if (typeof b.blocked !== 'boolean') throw new ApiError(400, 'blocked must be true or false.', 'invalid');
    if (reason.length < 3 || reason.length > 200) throw new ApiError(400, 'A reason (3-200 characters) is required.', 'invalid');
    return rpc(env, 'cf_admin_id_tag_block', caller, { p_tag: tag, p_blocked: b.blocked, p_reason: reason });
  }
  if (path === '/api/control/notifications' && m === 'GET') return rpc(env, 'cf_control_notification_health', caller, {});
  if (path === '/api/control/account-deletions' && m === 'GET') return rpc(env, 'cf_admin_account_deletions', caller, {});
  const del = path.match(/^\/api\/control\/account-deletions\/([^/]+)\/complete$/);
  if (del && m === 'POST') {
    if (!UUID_RE.test(del[1])) throw new ApiError(404, 'Request not found.', 'not_found');
    return rpc(env, 'cf_admin_account_delete_complete', caller, { p_request: del[1] });
  }
  if (path === '/api/control/vouchers' && m === 'GET') return rpc(env, 'cf_admin_vouchers', caller, {});
  if (path === '/api/control/vouchers' && m === 'POST') {
    const b = await readBody(request);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
    const code = typeof b.code === 'string' ? b.code.trim().toUpperCase() : '';
    const amount = num(b.amount);
    const cap = b.capPhp === undefined || b.capPhp === null ? null : num(b.capPhp);
    const max = b.maxRedemptions === undefined || b.maxRedemptions === null ? null : b.maxRedemptions;
    const expires = typeof b.expiresAt === 'string' && !Number.isNaN(Date.parse(b.expiresAt)) ? new Date(b.expiresAt).toISOString() : '';
    if (!/^[A-Z0-9]{4,20}$/.test(code)) throw new ApiError(400, 'Code must be 4-20 letters or digits.', 'invalid');
    if (b.kind !== 'fixed' && b.kind !== 'percent') throw new ApiError(400, 'Kind must be fixed or percent.', 'invalid');
    if (amount === null || amount <= 0 || (b.kind === 'fixed' ? amount > 500 : amount > 100)) throw new ApiError(400, 'Amount is out of range.', 'invalid');
    if (b.kind === 'percent' && (cap === null || cap <= 0 || cap > 1500)) throw new ApiError(400, 'A percent voucher needs a cap of up to PHP 1500.', 'invalid');
    if (!expires) throw new ApiError(400, 'Expiry is required.', 'invalid');
    if (max !== null && !(typeof max === 'number' && Number.isInteger(max) && max > 0 && max <= 100000)) throw new ApiError(400, 'Max redemptions must be a whole number.', 'invalid');
    return rpc(env, 'cf_admin_voucher_create', caller, { p_code: code, p_kind: b.kind, p_amount: amount, p_cap: b.kind === 'percent' ? cap : null, p_expires: expires, p_max: max });
  }
  if (path === '/api/control/vouchers/off' && m === 'POST') {
    const b = await readBody(request);
    const code = typeof b.code === 'string' ? b.code.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{4,20}$/.test(code)) throw new ApiError(400, 'Code must be 4-20 letters or digits.', 'invalid');
    return rpc(env, 'cf_admin_voucher_off', caller, { p_code: code });
  }
  if (path === '/api/control/alerts' && m === 'GET') {
    return ((await rpc(env, 'cf_control_alerts', caller, {})) as Json[]).map((a) => ({
      id: a.id,
      at: a.at,
      severity: a.severity,
      chargerIdentity: opt(a.charger_identity),
      stationId: opt(a.station_id),
      message: a.message,
      acknowledged: Boolean(a.acknowledged),
      acknowledgedAt: opt(a.acknowledged_at),
    }));
  }
  if ((p = path.match(/^\/api\/control\/alerts\/([^/]+)\/ack$/)) && m === 'POST') {
    if (!UUID.test(p[1])) throw new ApiError(404, 'Alert not found.', 'not_found');
    const a = (await rpc(env, 'cf_control_alert_ack', caller, { p_alert_id: p[1] })) as Json;
    return { id: a.id, at: a.at, severity: a.severity, chargerIdentity: opt(a.charger_identity), message: a.message, acknowledged: Boolean(a.acknowledged) };
  }
  if (path === '/api/control/audit' && m === 'GET') {
    return ((await rpc(env, 'cf_control_audit', caller, {})) as Json[]).map((a) => ({
      id: a.id,
      at: a.at,
      actorId: a.actor_id,
      actorRole: a.actor_role,
      action: a.action,
      target: a.target,
      detail: opt(a.detail),
    }));
  }
  if (path === '/api/control/reconciliation' && m === 'GET') return rpc(env, 'cf_control_reconciliation', caller, {});
  throw new ApiError(404, 'Not found.', 'not_found');
}
