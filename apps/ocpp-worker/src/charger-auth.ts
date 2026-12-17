/**
 * Charger authentication: OCPP Security Profile 1 (HTTP Basic auth over TLS).
 *
 * Credentials live in Supabase `public.charger_credentials`, which has RLS on
 * with no policies, so only the service-role key can read it. The Node service
 * (apps/ocpp/src/store.ts) writes `password_hash` as `saltHex:hashHex`, scrypt
 * with Node's defaults (N=16384, r=8, p=1, 32-byte key). This verifier must
 * accept exactly those hashes while both servers share the table; changing the
 * scheme needs a coordinated migration of both, not a silent switch here.
 */
import { scryptSync, timingSafeEqual } from 'node:crypto';
import type { Env } from './env';

/** Pinned to Node's scryptSync defaults so a change in either runtime cannot drift. */
export const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 } as const;
const HASH_RE = /^([0-9a-f]{32}):([0-9a-f]{64})$/;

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

export type HashCheck = 'match' | 'mismatch' | 'malformed';

export function verifyPasswordHash(password: string, stored: string): HashCheck {
  const m = HASH_RE.exec(stored);
  if (!m) return 'malformed';
  const salt = hexToBytes(m[1]);
  const expected = hexToBytes(m[2]);
  const actual = scryptSync(password, salt, expected.length, SCRYPT_PARAMS);
  return timingSafeEqual(actual, expected) ? 'match' : 'mismatch';
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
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
