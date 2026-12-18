/**
 * Charger authentication: OCPP Security Profile 1 (HTTP Basic auth over TLS).
 *
 * Credentials live in Supabase `public.charger_credentials`, which has RLS on
 * with no policies, so only the service-role key can read it. The hash format
 * is defined once in packages/shared/src/charger-credential.ts and is shared
 * with the Node service: HMAC-SHA256 with a random salt, which is sound because
 * charger passwords are server-generated 120-bit random secrets.
 */
import { parseChargerHash } from '@achargex/shared';
import { registryMode, type Env } from './env';

export interface BasicCredentials {
  user: string;
  pass: string;
}

/** Decode `Authorization: Basic …` the way Node's Buffer(base64).toString('utf8') does. */
export function parseBasicAuth(header: string | null): BasicCredentials | null {
  if (!header) return null;
  const m = header.match(/^Basic\s+([A-Za-z0-9+/=_-]{1,1024})$/i);
  if (!m) return null;
  let bin: string;
  try {
    bin = atob(m[1].replace(/-/g, '+').replace(/_/g, '/'));
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  const decoded = new TextDecoder('utf-8').decode(bytes);
  const idx = decoded.indexOf(':');
  if (idx < 0) return null;
  return { user: decoded.slice(0, idx), pass: decoded.slice(idx + 1) };
}

export type HashCheck = 'match' | 'mismatch' | 'malformed' | 'legacy';

/** Web Crypto HMAC verify: constant-time comparison inside the runtime, no node:crypto needed. */
export async function verifyPasswordHash(password: string, stored: string): Promise<HashCheck> {
  const parsed = parseChargerHash(stored);
  if (parsed.kind === 'legacy-scrypt') return 'legacy';
  if (parsed.kind !== 'hmac-sha256') return 'malformed';
  const key = await crypto.subtle.importKey('raw', parsed.salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('HMAC', key, parsed.mac, new TextEncoder().encode(password));
  return ok ? 'match' : 'mismatch';
}

export type ChargerLookup =
  | { kind: 'found'; isSimulated: boolean; passwordHash: string | null }
  | { kind: 'not_found' }
  | { kind: 'unavailable'; detail: string };

/**
 * One PostgREST call: the charger row plus its credential (one-to-one on ocpp_identity).
 * Never logs the key or the hash. Any failure is "unavailable" so the caller fails closed.
 */
export async function lookupCharger(env: Env, identity: string, timeoutMs = 5000): Promise<ChargerLookup> {
  const mode = registryMode(env);
  if (mode === 'lookup_token') return lookupViaToken(env, identity, timeoutMs);
  if (mode !== 'service_key') return { kind: 'unavailable', detail: 'registry not configured' };
  const base = env.SUPABASE_URL!.replace(/\/+$/, '');
  const key = env.SUPABASE_SERVICE_ROLE_KEY!;
  const url =
    `${base}/rest/v1/chargers?select=ocpp_identity,is_simulated,charger_credentials(password_hash)` +
    `&ocpp_identity=eq.${encodeURIComponent(identity)}&limit=1`;
  const headers: Record<string, string> = { apikey: key, Accept: 'application/json' };
  // Legacy service_role keys are JWTs and may also go in Authorization.
  // New sb_secret_ keys must not, so they are sent as apikey only.
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;

  let res: Response;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    return { kind: 'unavailable', detail: (e as Error).name };
  }
  if (!res.ok) return { kind: 'unavailable', detail: `HTTP ${res.status}` };

  let rows: unknown;
  try {
    rows = await res.json();
  } catch {
    return { kind: 'unavailable', detail: 'invalid JSON' };
  }
  if (!Array.isArray(rows)) return { kind: 'unavailable', detail: 'unexpected shape' };
  const row = rows[0] as { ocpp_identity?: string; is_simulated?: boolean; charger_credentials?: unknown } | undefined;
  if (!row) return { kind: 'not_found' };
  if (row.ocpp_identity !== identity) return { kind: 'unavailable', detail: 'identity mismatch' };

  // PostgREST returns a one-to-one embed as an object (or null); tolerate an array too.
  const cred = Array.isArray(row.charger_credentials) ? row.charger_credentials[0] : row.charger_credentials;
  const hash = cred && typeof (cred as { password_hash?: unknown }).password_hash === 'string'
    ? (cred as { password_hash: string }).password_hash
    : null;
  return { kind: 'found', isSimulated: row.is_simulated === true, passwordHash: hash };
}

/**
 * Option B: POST /rest/v1/rpc/ocpp_worker_charger_lookup with the publishable key
 * and the Worker token (supabase/migrations/0002_ocpp_worker_lookup.sql). The
 * function returns one JSON object, or null for an unknown charger, and rejects
 * a wrong token with 42501. Never logs the token or the hash.
 */
async function lookupViaToken(env: Env, identity: string, timeoutMs: number): Promise<ChargerLookup> {
  const base = env.SUPABASE_URL!.replace(/\/+$/, '');
  const key = env.SUPABASE_PUBLISHABLE_KEY!;
  const headers: Record<string, string> = { apikey: key, Accept: 'application/json', 'Content-Type': 'application/json' };
  // Legacy anon keys are JWTs; new sb_publishable_ keys go as apikey only.
  if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;

  let res: Response;
  try {
    res = await fetch(`${base}/rest/v1/rpc/ocpp_worker_charger_lookup`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ p_identity: identity, p_token: env.OCPP_LOOKUP_TOKEN }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    return { kind: 'unavailable', detail: (e as Error).name };
  }
  if (!res.ok) return { kind: 'unavailable', detail: `HTTP ${res.status}` };

  let row: unknown;
  try {
    row = await res.json();
  } catch {
    return { kind: 'unavailable', detail: 'invalid JSON' };
  }
  if (row === null) return { kind: 'not_found' };
  if (typeof row !== 'object' || Array.isArray(row)) return { kind: 'unavailable', detail: 'unexpected shape' };
  const r = row as { ocpp_identity?: unknown; is_simulated?: unknown; password_hash?: unknown };
  if (r.ocpp_identity !== identity) return { kind: 'unavailable', detail: 'identity mismatch' };
  return {
    kind: 'found',
    isSimulated: r.is_simulated === true,
    passwordHash: typeof r.password_hash === 'string' ? r.password_hash : null,
  };
}
