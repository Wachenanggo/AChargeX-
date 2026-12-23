/**
 * PayMongo adapter: hosted Checkout (QR Ph, GCash, Maya, card), prepaid, refunds through the API.
 *
 * Two gateway names, so a test payment can never be recorded as real money:
 *   paymongo_test   mode sandbox in the database (DEMO), only with an sk_test_ key
 *   paymongo        mode live, only with an sk_live_ key and ENVIRONMENT "production" (env.ts)
 *
 * Built from PayMongo's published documentation and its own Node SDK (paymongo-node 10.17.0, webhook
 * signature). It has NOT been run against PayMongo yet: docs/payments/PAYMONGO_ADAPTER.md lists what the
 * first test-mode run must confirm.
 *
 * Facts it depends on:
 *   - Checkout sessions do not expire by themselves; the payment job closes overdue ones (expireCheckout).
 *   - A lost webhook is not sent again once PayMongo gives up; the job asks (lookup).
 *   - QR Ph refunds answer "processing" with a transfer_link the customer opens within 3 days.
 *   - Idempotency keys last 24 hours; the job's ten attempts fit in about 15.
 */
import {
  type CheckoutRequest, type CheckoutResult, EVENT_ID_RE, type GatewayEvent, type GatewayLookup, type GatewayResult,
  type PaymentGateway, REF_RE, type RefundRequest, type SettleRequest,
} from './gateway';
import { verifyHmacSignature } from './hmac';

export const PAYMONGO_API = 'https://api.paymongo.com/v1';
export const PAYMONGO_SIGNATURE_HEADER = 'Paymongo-Signature';
/** PayMongo refuses refunds below PHP 1.00. */
const MIN_REFUND_CENTAVOS = 100;
const CLAIM_DAYS = 3;
const TIMEOUT_MS = 8000;
const METHODS: Record<string, string> = { qrph: 'qrph', gcash: 'gcash', maya: 'paymaya', card: 'card' };

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const attrs = (v: unknown): Json => obj(obj(v).attributes);
const centavos = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null);

/** An HTTP failure. The message holds the status and PayMongo's error code only, never a body or a key. */
class PayMongoError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`PayMongo HTTP ${status}${code ? ` ${code}` : ''}`);
    this.name = 'PayMongoError';
  }
  /** The request itself was refused; repeating it unchanged cannot help. */
  get final(): boolean {
    return this.status === 400 || this.status === 404 || this.status === 422;
  }
}

/** The one paid payment of a checkout session resource, or null. */
function paidPayment(session: unknown): { id: string; amount: number; currency: string; fee: number | null } | null {
  const list = attrs(session).payments;
  for (const p of Array.isArray(list) ? list : []) {
    const a = attrs(p);
    const id = obj(p).id;
    const amount = centavos(a.amount);
    if (a.status === 'paid' && typeof id === 'string' && REF_RE.test(id) && amount !== null) {
      return { id, amount, currency: typeof a.currency === 'string' ? a.currency.slice(0, 3) : '', fee: centavos(a.fee) };
    }
  }
  return null;
}

export class PayMongoGateway implements PaymentGateway {
  readonly name: 'paymongo' | 'paymongo_test';
  private readonly live: boolean;

  constructor(private readonly secretKey: string, private readonly webhookSecret: string) {
    this.live = secretKey.startsWith('sk_live_');
    this.name = this.live ? 'paymongo' : 'paymongo_test';
  }

  private async call(method: 'GET' | 'POST', path: string, body?: Json, idempotencyKey?: string): Promise<unknown> {
    const headers: Record<string, string> = { Accept: 'application/json', Authorization: `Basic ${btoa(`${this.secretKey}:`)}` };
    if (body) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const res = await fetch(`${PAYMONGO_API}${path}`, {
      method, headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      body: body ? JSON.stringify({ data: { attributes: body } }) : undefined,
    });
    const json = obj(await res.json().catch(() => null));
    if (!res.ok) {
      const code = Array.isArray(json.errors) ? obj(json.errors[0]).code : undefined;
      throw new PayMongoError(res.status, typeof code === 'string' && /^[a-z0-9_]{1,60}$/i.test(code) ? code : '');
    }
    return json.data;
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    const type = METHODS[req.method];
    if (!type) throw new Error('unsupported method');
    const session = await this.call('POST', '/checkout_sessions', {
      line_items: [{ name: 'AChargeX EV charging (prepaid)', amount: req.amountCentavos, currency: req.currency, quantity: 1 }],
      payment_method_types: [type],
      description: 'Prepaid charging limit. The unused part is refunded.',
      reference_number: req.paymentId,
      metadata: { achargex_payment_id: req.paymentId },
      success_url: req.returnUrl,
      cancel_url: req.returnUrl,
      send_email_receipt: false,
      show_line_items: true,
      show_description: true,
    }, `checkout:${req.paymentId}`);
    const id = obj(session).id;
    const url = attrs(session).checkout_url;
    if (typeof id !== 'string' || !REF_RE.test(id) || typeof url !== 'string' || !/^https:\/\/\S{1,990}$/.test(url)) {
      throw new Error('unexpected checkout answer');
    }
    return { providerRef: id, checkoutUrl: url };
  }

  /**
   * Header: t=<unix seconds>,te=<test signature>,li=<live signature>; HMAC-SHA256 over `${t}.${rawBody}`.
   * Only the signature for this key's mode counts. A verified event that is not one of our paid checkouts is
   * 'other': the webhook answers 200, because PayMongo switches off an endpoint that keeps refusing events.
   */
  async verifyWebhook(rawBody: string, headers: Headers): Promise<GatewayEvent | null> {
    const h = headers.get(PAYMONGO_SIGNATURE_HEADER);
    if (!h || h.length > 400) return null;
    const parts = new Map(h.split(',').map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1).trim()] as const));
    const ok = await verifyHmacSignature({ secret: this.webhookSecret, rawBody, timestamp: parts.get('t'), signatureHex: parts.get(this.live ? 'li' : 'te') });
    if (!ok) return null;
    let event: unknown;
    try {
      event = obj(JSON.parse(rawBody)).data;
    } catch {
      return null;
    }
    const eventId = obj(event).id;
    const a = attrs(event);
    const session = obj(a.data);
    if (typeof eventId !== 'string' || !EVENT_ID_RE.test(eventId) || a.livemode !== this.live) return null;
    if (typeof session.id !== 'string' || !REF_RE.test(session.id)) return null;
    const ours = typeof obj(attrs(session).metadata).achargex_payment_id === 'string';
    const paid = a.type === 'checkout_session.payment.paid' && ours ? paidPayment(session) : null;
    return paid
      ? { eventId, type: 'paid', providerRef: session.id, amountCentavos: paid.amount, currency: paid.currency }
      : { eventId, type: 'other', providerRef: session.id, amountCentavos: null, currency: '' };
  }

  /** Prepaid: the money was taken at checkout and confirmed by a signed event or a lookup. Nothing to move. */
  async settle(_req: SettleRequest): Promise<GatewayResult> {
    return { ok: true };
  }

  async lookup(providerRef: string): Promise<GatewayLookup> {
    const session = await this.call('GET', `/checkout_sessions/${encodeURIComponent(providerRef)}`);
    const paid = paidPayment(session);
    if (paid) return { state: 'paid', paymentRef: paid.id, amountCentavos: paid.amount, currency: paid.currency, feeCentavos: paid.fee };
    return { state: attrs(session).status === 'expired' ? 'expired' : 'open' };
  }

  async expireCheckout(providerRef: string): Promise<boolean> {
    try {
      await this.call('POST', `/checkout_sessions/${encodeURIComponent(providerRef)}/expire`);
      return true;
    } catch (e) {
      // 400: already expired, already paid, or a payment is going through. The next lookup tells which.
      if (e instanceof PayMongoError && e.status === 400) return false;
      throw e;
    }
  }

  async refund(req: RefundRequest): Promise<GatewayResult> {
    if (req.amountCentavos < MIN_REFUND_CENTAVOS) return { ok: false, final: true, detail: 'below the PHP 1.00 gateway minimum' };
    try {
      const paid = await this.lookup(req.providerRef);
      if (paid.state !== 'paid') return { ok: false, detail: 'no paid payment found for this checkout' };
      const refund = await this.call('POST', '/refunds', {
        payment_id: paid.paymentRef,
        amount: req.amountCentavos,
        reason: req.reason === 'refund' ? 'requested_by_customer' : 'others',
        notes: req.reason === 'refund' ? 'AChargeX refund' : 'AChargeX unused prepaid charging',
      }, req.idempotencyKey);
      const ref = obj(refund).id;
      if (typeof ref !== 'string' || !REF_RE.test(ref)) return { ok: false, detail: 'unexpected refund answer' };
      const a = attrs(refund);
      if (a.status === 'succeeded') return { ok: true, providerRef: ref };
      if (a.status === 'failed') return { ok: false, final: true, detail: 'refund failed at PayMongo' };
      const link = a.transfer_link;
      const claimUrl = typeof link === 'string' && /^https:\/\/[^\s"'<>]{4,990}$/.test(link) ? link : undefined;
      return { ok: true, pending: true, providerRef: ref, claimUrl, claimExpiresAt: claimUrl ? new Date(Date.now() + CLAIM_DAYS * 86_400_000) : undefined };
    } catch (e) {
      if (e instanceof PayMongoError) return { ok: false, final: e.final, detail: e.message };
      throw e;
    }
  }

  async refundStatus(refundRef: string): Promise<'succeeded' | 'failed' | 'pending'> {
    const s = attrs(await this.call('GET', `/refunds/${encodeURIComponent(refundRef)}`)).status;
    return s === 'succeeded' || s === 'failed' ? s : 'pending';
  }
}
