/**
 * Charger Basic-auth credential format, shared by the Node OCPP service and the
 * Cloudflare Worker so both accept exactly the same passwords.
 *
 *   password_hash = "hmac-sha256$" + saltHex(16 bytes) + "$" + hex(HMAC-SHA256(key = salt, message = UTF-8 password))
 *
 * Why a fast hash is sound here: charger passwords are never chosen by people.
 * The server generates them as CHARGER_PASSWORD_BYTES random bytes (120 bits), so
 * guessing is infeasible however fast the hash is. A slow KDF (scrypt, about 31 ms
 * of CPU) would protect only low-entropy passwords, and it exceeds the Workers Free
 * CPU budget (10 ms per request).
 *
 * RULE: never store a hash of a password that was not produced by
 * generateChargerPassword(). If user-chosen charger passwords are ever allowed,
 * this scheme must change to a slow KDF first.
 */

export const CHARGER_HASH_SCHEME = 'hmac-sha256';
export const CHARGER_PASSWORD_BYTES = 15; // 120 bits → 20 base64url characters
export const CHARGER_SALT_BYTES = 16;

const HASH_RE = /^hmac-sha256\$([0-9a-f]{32})\$([0-9a-f]{64})$/;
const LEGACY_SCRYPT_RE = /^[0-9a-f]{32}:[0-9a-f]{64}$/;

export type ParsedChargerHash =
  | { kind: 'hmac-sha256'; salt: Uint8Array; mac: Uint8Array }
  | { kind: 'legacy-scrypt' } // pre-2026-12-17 format: no longer accepted; rotate the password
  | { kind: 'malformed' };

export function parseChargerHash(stored: string): ParsedChargerHash {
  const m = HASH_RE.exec(stored);
  if (m) return { kind: 'hmac-sha256', salt: hexToBytes(m[1]), mac: hexToBytes(m[2]) };
  if (LEGACY_SCRYPT_RE.test(stored)) return { kind: 'legacy-scrypt' };
  return { kind: 'malformed' };
}

export function formatChargerHash(salt: Uint8Array, mac: Uint8Array): string {
  if (salt.length !== CHARGER_SALT_BYTES || mac.length !== 32) throw new Error('Invalid salt or MAC length');
  return `${CHARGER_HASH_SCHEME}$${bytesToHex(salt)}$${bytesToHex(mac)}`;
}

/** 120-bit random password, base64url without padding (20 characters). */
export function generateChargerPassword(): string {
  const bytes = new Uint8Array(CHARGER_PASSWORD_BYTES);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
