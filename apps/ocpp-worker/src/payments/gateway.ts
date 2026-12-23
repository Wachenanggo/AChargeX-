/**
 * What a payment gateway adapter must implement (docs/payments/GATEWAY_ADAPTERS.md).
 *
 * Money is passed in centavos (integers) between the Worker and an adapter, never as
 * floating-point pesos. The database keeps numeric(10,2) and does every money rule itself:
 * the adapter only talks to the gateway and reports what the gateway said.
 *
 * Adapters must be stateless (no Maps, timers or globals) and cheap: the Worker runs on the
 * Workers Free plan with a 10 ms CPU budget per request. Network time does not count.
 */

export type GatewayEventType = 'paid' | 'failed' | 'expired' | 'other';

/** A webhook event after the signature was verified. Never holds raw bodies or card data. */
export interface GatewayEvent {
  /** The gateway's unique event id (deduplication key), [A-Za-z0-9_:.-]{1,128}. */
  eventId: string;
  type: GatewayEventType;
  /** The reference returned by createCheckout, [A-Za-z0-9_:.-]{4,128}. */
  providerRef: string;
  /** Amount the gateway says was paid, in centavos; null when the event carries none. */
  amountCentavos: number | null;
  /** ISO 4217 code as reported by the gateway (the database refuses anything but PHP). */
  currency: string;
}

export interface CheckoutRequest {
  paymentId: string;
  sessionId: string;
  amountCentavos: number;
  currency: 'PHP';
  /** The database's checkout expiry; the gateway's own expiry must not be later. */
  expiresAt: Date;
  /** Payment method the customer chose: gcash | maya | card | qrph. */
  method: string;
  /** Where the gateway sends the customer afterwards (an allowed app origin). */
  returnUrl: string;
  /** Public origin of this Worker (for gateways that need a webhook or page URL). */
  workerOrigin: string;
}

export interface CheckoutResult {
  providerRef: string;
  checkoutUrl: string;
}

export interface SettleRequest {
  providerRef: string;
  /** What the customer authorized or prepaid, in centavos. */
  holdCentavos: number;
  /** What to keep, in centavos (0 = release the hold entirely). Never more than the hold. */
  amountCentavos: number;
  supportsHold: boolean;
  /** Stable per payment; repeating a settle with the same key must not move money twice. */
  idempotencyKey: string;
}

export interface RefundRequest {
  providerRef: string;
  amountCentavos: number;
  /** Stable per refund row; repeating a refund with the same key must not refund twice. */
  idempotencyKey: string;
  reason: 'unused_prepayment' | 'refund';
}

/**
 * `pending`: the gateway accepted a refund and will finish it later (providerRef is required then). `claimUrl` is a
 * page where the customer says where the money goes; anyone holding it can take the money, so never log it.
 * `final`: the gateway refused for good; the job must not retry.
 */
export type GatewayResult =
  | { ok: true; providerRef?: string; pending?: boolean; claimUrl?: string; claimExpiresAt?: Date }
  | { ok: false; detail: string; final?: boolean };

export type GatewayLookup =
  | { state: 'open' | 'expired' }
  | { state: 'paid'; paymentRef: string; amountCentavos: number; currency: string; feeCentavos: number | null };

export interface PaymentGateway {
  /** Matches ocpp_private.payment_gateways.gateway. */
  readonly name: string;
  createCheckout(req: CheckoutRequest): Promise<CheckoutResult>;
  /**
   * Verifies the gateway's signature over the exact raw body and returns the event, or null
   * for anything unsigned, tampered, stale or malformed. Must not throw on bad input.
   */
  verifyWebhook(rawBody: string, headers: Headers): Promise<GatewayEvent | null>;
  /**
   * Gateways with holds: capture amount (≤ hold) or void when amount is 0.
   * Gateways without holds: the money was taken at checkout; settle confirms it (no transfer),
   * and the database queues the unused part as a refund.
   */
  settle(req: SettleRequest): Promise<GatewayResult>;
  refund(req: RefundRequest): Promise<GatewayResult>;
  /** What the gateway knows about a checkout (missed webhooks, its fee). Throws when it cannot tell. */
  lookup?(providerRef: string): Promise<GatewayLookup>;
  /** For gateways whose checkouts do not expire by themselves. False: it could not be closed (maybe paid). */
  expireCheckout?(providerRef: string): Promise<boolean>;
  /** Required when refund() can answer `pending`. */
  refundStatus?(refundRef: string): Promise<'succeeded' | 'failed' | 'pending'>;
}

/** Centavos from the database's numeric text ("123.45"), without floating-point pesos. */
export function toCentavos(v: unknown): number | null {
  const s = typeof v === 'number' ? v.toFixed(2) : typeof v === 'string' ? v.trim() : '';
  const m = s.match(/^(\d{1,8})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

/** "123.45" from centavos, for the database. */
export function fromCentavos(c: number): string {
  return `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
}

export const REF_RE = /^[A-Za-z0-9_:.-]{4,128}$/;
export const EVENT_ID_RE = /^[A-Za-z0-9_:.-]{1,128}$/;
