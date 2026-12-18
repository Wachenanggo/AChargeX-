/**
 * Shared HMAC-SHA256 helpers for webhook signatures: hex digests, a constant-time
 * comparison and the timestamp window (±300 s). Signed message: `${timestamp}.${rawBody}`.
 */

const enc = new TextEncoder();

export const SIGNATURE_TOLERANCE_S = 300;

async function key(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

export async function hmacHex(secret: string, message: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await key(secret), enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compares two strings in time that depends only on their length. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * True when `signatureHex` is HMAC-SHA256(secret, `${timestamp}.${rawBody}`) and the
 * timestamp (Unix seconds) is within ±300 s of now.
 */
export async function verifyHmacSignature(opts: {
  secret: string;
  rawBody: string;
  timestamp: string | null | undefined;
  signatureHex: string | null | undefined;
  nowMs?: number;
  toleranceS?: number;
}): Promise<boolean> {
  const { secret, rawBody, timestamp, signatureHex } = opts;
  if (!secret || !timestamp || !signatureHex || !/^\d{1,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signatureHex)) return false;
  const now = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  if (Math.abs(now - Number(timestamp)) > (opts.toleranceS ?? SIGNATURE_TOLERANCE_S)) return false;
  return timingSafeEqual(await hmacHex(secret, `${timestamp}.${rawBody}`), signatureHex);
}

/** Parses `t=<unix seconds>,v1=<hex>` (the sandbox signature header). */
export function parseSignatureHeader(h: string | null): { t: string; v1: string } | null {
  if (!h || h.length > 300) return null;
  const parts = Object.fromEntries(
    h.split(',').map((p) => {
      const i = p.indexOf('=');
      return i > 0 ? [p.slice(0, i).trim(), p.slice(i + 1).trim()] : ['', ''];
    }),
  );
  return parts.t && parts.v1 ? { t: parts.t, v1: parts.v1 } : null;
}
