/**
 * Request authentication.
 *  - Production: Supabase access token verified either with the project's JWKS
 *    (asymmetric ES256/RS256 signing keys — default for newer projects) or the legacy
 *    HS256 JWT secret. Role comes from app_metadata.role (server-controlled; never user_metadata).
 *  - Demo mode: x-demo-role header (or ?role= for SSE). Clearly demo-only.
 *    When DEMO_STAFF_PASSCODE is set, staff roles (owner/operator/admin/super_admin) also need
 *    a signed demo staff token (x-demo-token header or ?demo_token= for SSE); otherwise the
 *    request is downgraded to driver. Driver/guest stay open so anyone can test charging.
 */
import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as cryptoVerify, type KeyObject, type JsonWebKey } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isRole, type Role } from '@achargex/shared';
import type { Principal } from './csms';

export interface AuthConfig {
  demoMode: boolean;
  /** Legacy HS256 secret (optional). */
  jwtSecret?: string;
  /** Supabase project URL — enables JWKS verification. */
  supabaseUrl?: string;
  /** Demo mode only: passcode required for staff roles. Unset = staff roles open (local dev). */
  demoStaffPasscode?: string;
}

const STAFF_ROLES: Role[] = ['owner', 'operator', 'admin', 'super_admin'];
const DEMO_TOKEN_TTL_MS = 7 * 24 * 3600_000;

/** Signed demo staff tokens. The key derives from the passcode, so tokens survive restarts
 *  and changing the passcode revokes every token. Format: <expiryMs>.<base64url HMAC>. */
export function createDemoStaffLock(passcode: string | undefined) {
  const key = passcode ? createHash('sha256').update(`achargex-demo-staff:${passcode}`).digest() : undefined;
  const sign = (exp: number) => createHmac('sha256', key!).update(`staff:${exp}`).digest('base64url');
  return {
    locked: !!key,
    /** Timing-safe passcode check. Returns a token or null. */
    unlock(candidate: unknown, now = Date.now()): { token: string; expiresAt: string } | null {
      if (!key || typeof candidate !== 'string' || candidate.length > 200) return null;
      const a = createHash('sha256').update(candidate).digest();
      const b = createHash('sha256').update(passcode!).digest();
      if (!timingSafeEqual(a, b)) return null;
      const exp = now + DEMO_TOKEN_TTL_MS;
      return { token: `${exp}.${sign(exp)}`, expiresAt: new Date(exp).toISOString() };
    },
    verify(token: string | null | undefined, now = Date.now()): boolean {
      if (!key || !token) return false;
      const [expStr, sig] = token.split('.');
      const exp = Number(expStr);
      if (!Number.isFinite(exp) || exp <= now || !sig) return false;
      const expected = Buffer.from(sign(exp));
      const given = Buffer.from(sig);
      return expected.length === given.length && timingSafeEqual(expected, given);
    },
  };
}

function b64urlDecode(s: string): Buffer {
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** Cached JWKS keys from <SUPABASE_URL>/auth/v1/.well-known/jwks.json */
export class Jwks {
  private keys = new Map<string, { key: KeyObject; alg: string }>();
  private lastFetch = 0;
  constructor(private url: string) {}

  async refresh(force = false) {
    if (!force && Date.now() - this.lastFetch < 60_000) return;
    this.lastFetch = Date.now();
    try {
      const r = await fetch(this.url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const body = (await r.json()) as { keys?: (JsonWebKey & { kid?: string; alg?: string })[] };
      const next = new Map<string, { key: KeyObject; alg: string }>();
      for (const k of body.keys ?? []) {
        if (!k.kid) continue;
        next.set(k.kid, { key: createPublicKey({ key: k, format: 'jwk' }), alg: k.alg ?? (k.kty === 'EC' ? 'ES256' : 'RS256') });
      }
      this.keys = next;
    } catch (e) {
      console.warn('[auth] JWKS fetch failed:', (e as Error).message);
    }
  }

  get(kid: string | undefined) {
    if (!kid) return undefined;
    const k = this.keys.get(kid);
    if (!k) void this.refresh(); // key rotation: fetch in background; this request fails closed
    return k;
  }
}

export function verifyJwt(token: string, opts: { secret?: string; jwks?: Jwks }): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, sig] = parts;
  let header: { alg?: string; kid?: string };
  try {
    header = JSON.parse(b64urlDecode(h).toString('utf8'));
  } catch {
    return null;
  }
  const signed = Buffer.from(`${h}.${p}`);
  const given = b64urlDecode(sig);
  let ok = false;
  if (header.alg === 'HS256' && opts.secret) {
    const expected = createHmac('sha256', opts.secret).update(signed).digest();
    ok = given.length === expected.length && timingSafeEqual(given, expected);
  } else if ((header.alg === 'ES256' || header.alg === 'RS256') && opts.jwks) {
    const k = opts.jwks.get(header.kid);
    if (k && k.alg === header.alg) {
      ok = cryptoVerify('sha256', signed, header.alg === 'ES256' ? { key: k.key, dsaEncoding: 'ieee-p1363' } : k.key, given);
    }
  }
  if (!ok) return null;
  try {
    const payload = JSON.parse(b64urlDecode(p).toString('utf8')) as Record<string, unknown>;
    if (typeof payload.exp === 'number' && payload.exp * 1000 < Date.now()) return null;
    if (payload.role === 'anon') return null; // anon key is not a user
    return payload;
  } catch {
    return null;
  }
}

/** @deprecated kept for tests */
export function verifyHs256(token: string, secret: string) {
  return verifyJwt(token, { secret });
}

const DEMO_USER: Record<Role, string> = {
  guest: 'demo-guest',
  driver: 'demo-driver',
  owner: 'demo-owner',
  operator: 'demo-operator',
  admin: 'demo-admin',
  super_admin: 'demo-super',
};

export function createAuthenticator(cfg: AuthConfig, lock = createDemoStaffLock(cfg.demoStaffPasscode)) {
  const jwks = cfg.supabaseUrl ? new Jwks(`${cfg.supabaseUrl.replace(/\/$/, '')}/auth/v1/.well-known/jwks.json`) : undefined;
  if (jwks) void jwks.refresh(true);

  return function authenticate(req: IncomingMessage, url: URL): Principal {
    const authz = req.headers.authorization;
    const bearer = authz?.startsWith('Bearer ') ? authz.slice(7) : url.searchParams.get('token') ?? undefined;
    if (bearer && (cfg.jwtSecret || jwks)) {
      const claims = verifyJwt(bearer, { secret: cfg.jwtSecret, jwks });
      if (claims && typeof claims.sub === 'string') {
        const appRole = (claims.app_metadata as { role?: string } | undefined)?.role;
        return { userId: claims.sub, role: isRole(appRole) ? appRole : 'driver', isDemo: false };
      }
    }
    if (cfg.demoMode) {
      const r = (req.headers['x-demo-role'] as string | undefined) ?? url.searchParams.get('role') ?? 'guest';
      let role: Role = isRole(r) ? r : 'guest';
      if (lock.locked && STAFF_ROLES.includes(role)) {
        const t = (req.headers['x-demo-token'] as string | undefined) ?? url.searchParams.get('demo_token');
        if (!lock.verify(t)) role = 'driver';
      }
      return { userId: DEMO_USER[role], role, isDemo: true };
    }
    return { userId: 'anonymous', role: 'guest', isDemo: false };
  };
}
