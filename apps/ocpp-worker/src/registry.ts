/**
 * Writes to the Supabase charger registry through public.ocpp_worker_call
 * (supabase/migrations/0003_ocpp_worker_events.sql) and the DEMO test-charge
 * functions (0004). Every call carries the
 * Worker token; the database derives energy, cost and session state itself.
 * Never logs the token, the key or payloads.
 */
import { type Env, registryUrlAllowed } from './env';

export type RegistryKind =
  | 'connected' | 'boot' | 'heartbeat' | 'status' | 'disconnected'
  | 'authorize' | 'start' | 'meter' | 'stop' | 'stop_failed';

export type RegistryResult = { ok: true; result: Record<string, unknown> } | { ok: false; detail: string };

/** True when the Worker can write charger events (requires the lookup token). */
export function registryWritable(env: Env): boolean {
  const key = env.SUPABASE_PUBLISHABLE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  return Boolean(registryUrlAllowed(env) && key && env.OCPP_LOOKUP_TOKEN && env.OCPP_LOOKUP_TOKEN.length >= 32);
}

export async function registryCall(
  env: Env,
  identity: string,
  kind: RegistryKind,
  data: Record<string, unknown> = {},
  timeoutMs = 5000,
): Promise<RegistryResult> {
  return registryRpc(env, 'ocpp_worker_call', { p_identity: identity, p_kind: kind, p_data: data }, timeoutMs);
}

/**
 * DEMO test charge for a CF-TEST-* charger (supabase/migrations/0004). Creates a
 * 'starting' session with a demo hold; the charger then starts it via RemoteStart.
 */
export function registryTestSession(env: Env, identity: string, limitPhp: number): Promise<RegistryResult> {
  return registryRpc(env, 'ocpp_worker_test_session', { p_identity: identity, p_limit_php: limitPhp });
}

/** A session the charger did not start: failed, demo hold voided. No-op unless still 'starting'. */
export function registryStartFailed(env: Env, identity: string, sessionId: string, error: string): Promise<RegistryResult> {
  return registryRpc(env, 'ocpp_worker_start_failed', { p_identity: identity, p_session_id: sessionId, p_error: error.slice(0, 200) });
}

/** Final status of an operator command (migration 0009). The first report wins in SQL. */
export function registryCommandResult(env: Env, commandId: string, status: string, detail: unknown): Promise<RegistryResult> {
  return registryRpc(env, 'ocpp_worker_command_result', { p_command_id: commandId, p_status: status, p_detail: detail ?? null });
}

/** A connection attempt with an identity nobody registered (migration 0029), so that operators can spot a typo. */
export function registryUnregistered(env: Env, identity: string): Promise<RegistryResult> {
  return registryRpc(env, 'ocpp_worker_unregistered', { p_identity: identity }, 2000);
}

export type ReservationEventKind = 'accepted' | 'rejected' | 'cancelled' | 'cancel_failed' | 'expired';

/** What the charger answered about a reservation (migration 0015). Only that charger may report. */
export function registryReservationEvent(env: Env, identity: string, reservationId: string, kind: ReservationEventKind, detail?: string): Promise<RegistryResult> {
  return registryRpc(env, 'ocpp_worker_reservation_event', { p_identity: identity, p_reservation_id: reservationId, p_kind: kind, p_detail: detail ? detail.slice(0, 200) : null });
}

/** A Worker-only function (Worker token) that returns a JSON array, e.g. the payment job queues. */
export async function registryRpcList(env: Env, fn: string, args: Record<string, unknown> = {}): Promise<{ ok: true; rows: Record<string, unknown>[] } | { ok: false; detail: string }> {
  const r = await registryRpc(env, fn, args, 8000, true);
  if (!r.ok) return r;
  return Array.isArray(r.result) ? { ok: true, rows: r.result as Record<string, unknown>[] } : { ok: false, detail: 'unexpected shape' };
}

export async function registryRpc(env: Env, fn: string, args: Record<string, unknown>, timeoutMs = 5000, allowArray = false): Promise<RegistryResult> {
  if (!registryWritable(env)) return { ok: false, detail: 'registry not configured' };
  const key = (env.SUPABASE_PUBLISHABLE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY)!;
  const headers: Record<string, string> = { apikey: key, Accept: 'application/json', 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;

  let res: Response;
  try {
    res = await fetch(`${env.SUPABASE_URL!.replace(/\/+$/, '')}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ p_token: env.OCPP_LOOKUP_TOKEN, ...args }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { ok: false, detail: (e as Error).name };
  }
  if (!res.ok) {
    // PostgREST error bodies carry the SQL error code/message, never secrets; keep only the code.
    let code = '';
    try {
      code = String(((await res.json()) as { code?: unknown }).code ?? '');
    } catch {
      /* not JSON */
    }
    return { ok: false, detail: `HTTP ${res.status}${code ? ` ${code}` : ''}` };
  }
  try {
    const body = (await res.json()) as unknown;
    if (!body || typeof body !== 'object' || (Array.isArray(body) && !allowArray)) return { ok: false, detail: 'unexpected shape' };
    return { ok: true, result: body as Record<string, unknown> };
  } catch {
    return { ok: false, detail: 'invalid JSON' };
  }
}
