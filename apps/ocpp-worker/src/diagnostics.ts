/**
 * Diagnostic files (migration 0034). Control asks a charger for its log with GetDiagnostics; the charger sends the
 * file to a one-time address on this Worker, and the charger's own Durable Object keeps it for a week.
 *
 *   PUT|POST /ocpp-files/<identity>/<token>[/<file name>]
 *
 * The token is made for one request, works for an hour and for one file, and only its SHA-256 is stored.
 * Chargers that can send files only by FTP cannot use this; they answer UploadFailed, which Control shows.
 */
import type { Env } from './env';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const UPLOAD_WINDOW_MS = 60 * 60_000;
export const FILE_RETENTION_MS = 7 * 24 * 60 * 60_000;
/** Below the largest value a Durable Object stores under one key. */
export const CHUNK_BYTES = 96 * 1024;

export interface DiagnosticsRecord {
  /** asked: the CALL was sent. The next three are the charger's own words. received: the file is here. */
  state: 'asked' | 'uploading' | 'uploaded' | 'failed' | 'received';
  requestedAt: string;
  expiresAt: number;
  tokenHash?: string;
  /** The name the charger gave in its answer or in the address. */
  fileName?: string;
  size?: number;
  receivedAt?: string;
  chunks?: number;
}
export type DiagnosticsInfo = Pick<DiagnosticsRecord, 'state' | 'requestedAt' | 'fileName' | 'size' | 'receivedAt'>;

export async function tokenHash(token: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A name that is safe in a download header, whatever the charger sent. */
export function safeFileName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined;
  const base = name.split(/[\\/]/).pop()!.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(-80);
  return base || undefined;
}

const PATH = /^\/ocpp-files\/([^/]+)\/([0-9a-f]{32})(?:\/([^/]*))?$/;
export const isUploadPath = (path: string) => path.startsWith('/ocpp-files/');
const answer = (status: number, body: string) => new Response(`${body}\n`, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

/** Reads at most `max` bytes; null when there is more. */
async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

export async function receiveUpload(request: Request, env: Env, path: string, validIdentity: RegExp): Promise<Response> {
  if (request.method !== 'PUT' && request.method !== 'POST') return answer(405, 'Method Not Allowed');
  const m = path.match(PATH);
  let identity = '';
  let name: string | undefined;
  try {
    identity = m ? decodeURIComponent(m[1]) : '';
    name = m?.[3] ? decodeURIComponent(m[3]) : undefined;
  } catch {
    return answer(404, 'Not Found');
  }
  if (!m || !validIdentity.test(identity)) return answer(404, 'Not Found');
  const stub = env.CHARGER.get(env.CHARGER.idFromName(identity));
  // Before reading a single byte: an unknown, used or old address gets nothing.
  if (!(await stub.uploadOpen(m[2]))) return answer(404, 'Not Found');
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_FILE_BYTES) return answer(413, 'File too large');
  if (!request.body) return answer(400, 'Empty file');
  let bytes = await readCapped(request.body, MAX_FILE_BYTES);
  if (!bytes) return answer(413, 'File too large');
  const type = request.headers.get('Content-Type') ?? '';
  if (/^multipart\/form-data/i.test(type)) {
    try {
      const form = await new Response(bytes, { headers: { 'Content-Type': type } }).formData();
      const file = [...form.values()].find((v): v is File => typeof v !== 'string');
      if (!file) return answer(400, 'No file in the form');
      name ??= file.name;
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return answer(400, 'Unreadable form');
    }
  }
  if (!bytes.byteLength) return answer(400, 'Empty file');
  return (await stub.saveDiagnostics(m[2], bytes, safeFileName(name))) ? answer(201, 'Stored') : answer(404, 'Not Found');
}
