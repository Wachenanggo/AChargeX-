/**
 * Writes to the Supabase charger registry through public.ocpp_worker_call
 * (supabase/migrations/0003_ocpp_worker_events.sql). Every call carries the
 * Worker token; the database derives energy, cost and session state itself.
 * Never logs the token, the key or payloads.
 */
import type { Env } from './env';

export type RegistryKind =
  | 'connected' | 'boot' | 'heartbeat' | 'status' | 'disconnected'
  | 'authorize' | 'start' | 'meter' | 'stop' | 'stop_failed';

export type RegistryResult = { ok: true; result: Record<string, unknown> } | { ok: false; detail: string };

/** True when the Worker can write charger events (requires the lookup token). */
export function registryWritable(env: Env): boolean {
  const key = env.SUPABASE_PUBLISHABLE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  return Boolean(env.SUPABASE_URL && /^https:\/\//.test(env.SUPABASE_URL) && key && env.OCPP_LOOKUP_TOKEN && env.OCPP_LOOKUP_TOKEN.length >= 32);
}

export async function registryCall(
  env: Env,
  identity: string,
  kind: RegistryKind,
  data: Record<string, unknown> = {},
  timeoutMs = 5000,
): Promise<RegistryResult> {
  if (!registryWritable(env)) return { ok: false, detail: 'registry not configured' };
  const key = (env.SUPABASE_PUBLISHABLE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY)!;
  const headers: Record<string, string> = { apikey: key, Accept: 'application/json', 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;

  let res: Response;
  try {
    res = await fetch(`${env.SUPABASE_URL!.replace(/\/+$/, '')}/rest/v1/rpc/ocpp_worker_call`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ p_token: env.OCPP_LOOKUP_TOKEN, p_identity: identity, p_kind: kind, p_data: data }),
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
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, detail: 'unexpected shape' };
    return { ok: true, result: body as Record<string, unknown> };
  } catch {
    return { ok: false, detail: 'invalid JSON' };
  }
}
