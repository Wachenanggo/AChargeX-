/**
 * The last OCPP messages of one charger, for operators (Control → charger). Kept in the charger's Durable Object.
 * Card numbers and passwords never reach it: they are masked before anything is stored.
 */
export interface LoggedFrame {
  id: string;
  at: string;
  direction: 'in' | 'out';
  frame: string;
}

export const FRAME_LOG_SIZE = 100;
const MAX_TEXT = 600;

function mask(value: unknown, key = ''): unknown {
  if (/^(idTag|parentIdTag)$/i.test(key) && typeof value === 'string') return value.length > 8 ? `…${value.slice(-4)}` : '…';
  // User and password in a file address, and the one-time part of our own upload address.
  if (typeof value === 'string') return value.replace(/\/\/[^/@\s]*@/g, '//…@').replace(/(\/ocpp-files\/[^/]+\/)[0-9a-f]{32}/g, '$1…');
  if (Array.isArray(value)) return value.map((v) => mask(v));
  if (!value || typeof value !== 'object') return value;
  const o = value as Record<string, unknown>;
  const secret = typeof o.key === 'string' && /key|pass|secret|token/i.test(o.key);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, secret && k === 'value' ? '…' : mask(v, k)]));
}

/** The text to keep for a message. What cannot be read cannot be masked, so only its length is kept. */
export function maskFrame(text: string): string {
  try {
    const frame: unknown = JSON.parse(text);
    if (!Array.isArray(frame)) throw new Error('not a frame');
    // Vendor data has no known format and may hold anything.
    const payload = frame[3] as { data?: unknown } | undefined;
    if (frame[2] === 'DataTransfer' && typeof payload?.data === 'string') frame[3] = { ...payload, data: `(${payload.data.length} characters)` };
    const out = JSON.stringify(mask(frame));
    return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT)}… (${text.length} characters)` : out;
  } catch {
    return `(unreadable message, ${text.length} characters)`;
  }
}
