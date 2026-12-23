/**
 * POST /api/payments/webhook/:gateway — gateway notifications.
 *
 * - No CORS: gateways call this server to server; browsers get no CORS headers.
 * - Body at most 64 KiB, read once as raw text: the signature covers the exact bytes.
 * - A bad or missing signature is answered 401 before anything is written.
 * - The verified event goes to ocpp_worker_payment_event (Worker token). A database failure
 *   answers 5xx so the gateway retries; a reference the database does not know yet answers
 *   409 (also retried). On 'start' the charger's Durable Object sends RemoteStart; if that
 *   fails the session is failed and the payment queued for release (registryStartFailed).
 *   On 'reserve' (a reservation fee, 0015) it sends ReserveNow the same way.
 * - Never logs bodies, references or amounts.
 */
import type { Env } from '../env';
import { registryRpc, registryStartFailed } from '../registry';
import { type GatewayEvent, fromCentavos } from './gateway';
import { gatewayAdapter } from './index';
import { sendReserveNow } from '../reservations';

export const WEBHOOK_MAX_BYTES = 64 * 1024;
const GATEWAY_RE = /^[a-z][a-z0-9_]{1,31}$/;

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

export function webhookGateway(pathname: string): string | null {
  const m = pathname.match(/^\/api\/payments\/webhook\/([^/]+)\/?$/);
  return m ? m[1] : null;
}

export async function paymentWebhook(request: Request, env: Env, gateway: string): Promise<Response> {
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed.' });
  const adapter = GATEWAY_RE.test(gateway) ? gatewayAdapter(env, gateway) : null;
  if (!adapter) return reply(404, { error: 'Unknown gateway.' });

  if (Number(request.headers.get('Content-Length') ?? '0') > WEBHOOK_MAX_BYTES) return reply(413, { error: 'Too large.' });
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > WEBHOOK_MAX_BYTES) return reply(413, { error: 'Too large.' });

  const event = await adapter.verifyWebhook(raw, request.headers);
  if (!event) return reply(401, { error: 'Invalid signature.' });

  // Verified, but nothing we act on: accept it, or the gateway keeps retrying and may switch the endpoint off.
  if (event.type === 'other') return reply(200, { received: true, result: 'ignored' });

  const r = await applyPaymentEvent(env, gateway, event);
  if (r === 'not_recorded') return reply(503, { error: 'Not recorded; retry.' });
  if (r === 'unknown_payment') return reply(409, { error: 'Unknown payment reference; retry later.' });
  return reply(200, { received: true, result: r });
}

/**
 * Records a trusted gateway event (verified webhook, or the gateway's own answer to a lookup) and does what the
 * database asks: start the charger or send the reservation. Returns the result, or 'not_recorded'.
 */
export async function applyPaymentEvent(env: Env, gateway: string, event: GatewayEvent): Promise<string> {
  const r = await registryRpc(env, 'ocpp_worker_payment_event', {
    p_gateway: gateway,
    p_event_id: event.eventId,
    p_type: event.type,
    p_provider_ref: event.providerRef,
    p_amount: event.amountCentavos === null ? null : fromCentavos(event.amountCentavos),
    p_currency: event.currency,
  });
  if (!r.ok) {
    console.error(`[payments] event for ${gateway} not recorded: ${r.detail}`);
    return 'not_recorded';
  }
  const result = String(r.result.result ?? '');
  if (r.result.action === 'start') {
    const identity = String(r.result.identity);
    const sessionId = String(r.result.sessionId);
    let sent: { ok: boolean; detail?: string };
    try {
      sent = await env.CHARGER.get(env.CHARGER.idFromName(identity)).remoteStart(sessionId, String(r.result.idTag), Number(r.result.ocppConnectorId));
    } catch {
      sent = { ok: false, detail: 'Charger connection unavailable' };
    }
    if (!sent.ok) {
      const f = await registryStartFailed(env, identity, sessionId, sent.detail ?? 'Start not sent');
      if (!f.ok) console.error(`[payments] start_failed for ${identity} failed: ${f.detail}`);
      return 'start_failed';
    }
  }
  if (r.result.action === 'reserve') {
    // Reservation fee paid (0015): the charger's DO sends ReserveNow; if it cannot, the reservation fails and the fee is released.
    const sent = await sendReserveNow(env, r.result);
    if (!sent) return 'reserve_failed';
  }
  return result;
}
