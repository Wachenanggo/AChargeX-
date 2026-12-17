/**
 * AChargeX OCPP Worker — entrypoint. Validates the charger upgrade request,
 * then hands the socket to the Durable Object for that charger identity.
 *
 *   wss://<host>/ocpp/<identity>   Sec-WebSocket-Protocol: ocpp1.6
 *   GET /health                    liveness (no secrets, no charger data)
 */
import { type Env, checkConfig } from './env';
import { H_IDENTITY, H_OFFERED, H_PROTOCOL } from './charger-do';

export { ChargerDO } from './charger-do';

/** Same identity rule as the Node service (apps/ocpp/src/app.ts). */
export const IDENTITY_RE = /^[A-Za-z0-9._:\-*]{1,48}$/;

/** OCPP 1.6J only in this slice. Returns the offered token to echo back, or null. */
export function pickV16Subprotocol(header: string | null): string | null {
  const offered = (header ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return offered.find((p) => ['ocpp1.6', 'ocpp1.6j'].includes(p.toLowerCase())) ?? null;
}

const text = (status: number, body: string) =>
  new Response(body + '\n', { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cfg = checkConfig(env);
    if (!cfg.ok) {
      console.error(`[config] refusing to serve: ${cfg.reason}`);
      return text(503, 'Service misconfigured');
    }

    const url = new URL(request.url);

    if (url.pathname === '/health' && request.method === 'GET') {
      return Response.json({
        ok: true,
        service: 'achargex-ocpp-worker',
        environment: env.ENVIRONMENT,
        ocpp: ['ocpp1.6'],
        supabaseConfigured: Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY),
      });
    }

    const m = url.pathname.match(/^\/ocpp\/([^/]+)\/?$/);
    if (!m) return text(404, 'Not Found — chargers connect to /ocpp/<identity>');

    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return text(426, 'Expected a WebSocket upgrade');
    }
    if (url.protocol !== 'https:' && !cfg.devMode) return text(400, 'WSS (TLS) required');

    let identity: string;
    try {
      identity = decodeURIComponent(m[1]);
    } catch {
      return text(400, 'Bad Identity');
    }
    if (!IDENTITY_RE.test(identity)) return text(400, 'Bad Identity');

    const offered = pickV16Subprotocol(request.headers.get('Sec-WebSocket-Protocol'));
    if (!offered) return text(400, 'Unsupported OCPP subprotocol (this endpoint accepts ocpp1.6 only)');

    // Charger authentication (Basic auth against the Supabase charger registry)
    // is Phase 2 and NOT implemented yet. Fail closed: outside dev mode every
    // charger is refused, so a deploy cannot accept unknown hardware.
    if (!cfg.devMode) return text(401, 'Charger authentication is not available on this endpoint yet');

    // Forward only headers the DO needs, set by us — never client copies.
    const headers = new Headers(request.headers);
    headers.delete(H_IDENTITY);
    headers.delete(H_PROTOCOL);
    headers.delete(H_OFFERED);
    headers.set(H_IDENTITY, identity);
    headers.set(H_PROTOCOL, 'ocpp1.6');
    headers.set(H_OFFERED, offered);

    const stub = env.CHARGER.get(env.CHARGER.idFromName(identity));
    return stub.fetch(new Request(request.url, { method: 'GET', headers }));
  },
} satisfies ExportedHandler<Env>;
