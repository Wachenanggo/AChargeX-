/**
 * Sandbox payment gateway: moves no money. Only served when ENVIRONMENT is "development" and
 * PAYMENT_SANDBOX_SECRET (≥ 32 characters) is set; checkConfig refuses the secret in
 * production. Its payments are DEMO (gateway mode 'sandbox' in the database).
 *
 *   GET  /pay/sandbox/:ref?amount&exp&session&ret&sig   hosted checkout page (signed parameters)
 *   POST /pay/sandbox/:ref?…  outcome=paid|failed        sends a signed webhook to this Worker
 *
 * The browser never sees the secret: the page posts the outcome back here, and the Worker
 * signs the webhook body and runs it through the same verification as any gateway.
 */
import type { CheckoutRequest, CheckoutResult, GatewayEvent, GatewayResult, PaymentGateway, RefundRequest, SettleRequest } from './gateway';
import { EVENT_ID_RE, REF_RE, fromCentavos } from './gateway';
import { hmacHex, parseSignatureHeader, timingSafeEqual, verifyHmacSignature } from './hmac';

export const SANDBOX_SIGNATURE_HEADER = 'X-AChargeX-Sandbox-Signature';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TYPES: Record<string, GatewayEvent['type']> = { 'payment.paid': 'paid', 'payment.failed': 'failed', 'payment.expired': 'expired' };

const randomHex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

interface CheckoutParams {
  ref: string;
  amount: number;
  exp: number;
  session: string;
  ret: string;
}

export class SandboxGateway implements PaymentGateway {
  readonly name = 'sandbox';
  constructor(private readonly secret: string) {}

  private checkoutMessage(p: CheckoutParams): string {
    return `checkout:${p.ref}:${p.amount}:${p.exp}:${p.session}:${p.ret}`;
  }

  async createCheckout(req: CheckoutRequest): Promise<CheckoutResult> {
    const p: CheckoutParams = {
      ref: `sbx_${randomHex(12)}`,
      amount: req.amountCentavos,
      exp: Math.floor(req.expiresAt.getTime() / 1000),
      session: req.sessionId,
      ret: req.returnUrl,
    };
    const q = new URLSearchParams({ amount: String(p.amount), exp: String(p.exp), session: p.session, ret: p.ret, sig: await hmacHex(this.secret, this.checkoutMessage(p)) });
    return { providerRef: p.ref, checkoutUrl: `${req.workerOrigin}/pay/sandbox/${p.ref}?${q}` };
  }

  /** The checkout parameters of a page URL, or null if missing or not signed by this Worker. */
  async readCheckout(url: URL, ref: string): Promise<CheckoutParams | null> {
    const s = url.searchParams;
    const p: CheckoutParams = { ref, amount: Number(s.get('amount')), exp: Number(s.get('exp')), session: s.get('session') ?? '', ret: s.get('ret') ?? '' };
    const sig = s.get('sig') ?? '';
    if (!REF_RE.test(ref) || !Number.isInteger(p.amount) || p.amount < 100 || p.amount > 150_000 || !Number.isInteger(p.exp)) return null;
    if (!UUID.test(p.session) || !/^https?:\/\/[^\s"'<>]{1,500}$/.test(p.ret) || !/^[0-9a-f]{64}$/.test(sig)) return null;
    return timingSafeEqual(await hmacHex(this.secret, this.checkoutMessage(p)), sig) ? p : null;
  }

  /** A webhook exactly as a gateway would send it (used by the checkout page and tests). */
  async signEvent(type: 'payment.paid' | 'payment.failed' | 'payment.expired', ref: string, amountCentavos: number, currency = 'PHP', nowMs = Date.now()) {
    const rawBody = JSON.stringify({ id: `sbx_ev_${randomHex(12)}`, type, data: { reference: ref, amount: amountCentavos, currency } });
    const t = String(Math.floor(nowMs / 1000));
    return { rawBody, headers: { 'Content-Type': 'application/json', [SANDBOX_SIGNATURE_HEADER]: `t=${t},v1=${await hmacHex(this.secret, `${t}.${rawBody}`)}` } };
  }

  async verifyWebhook(rawBody: string, headers: Headers): Promise<GatewayEvent | null> {
    const sig = parseSignatureHeader(headers.get(SANDBOX_SIGNATURE_HEADER));
    if (!sig || !(await verifyHmacSignature({ secret: this.secret, rawBody, timestamp: sig.t, signatureHex: sig.v1 }))) return null;
    let body: { id?: unknown; type?: unknown; data?: { reference?: unknown; amount?: unknown; currency?: unknown } };
    try {
      body = JSON.parse(rawBody) as typeof body;
    } catch {
      return null;
    }
    const ref = body.data?.reference;
    const amount = body.data?.amount;
    if (typeof body.id !== 'string' || !EVENT_ID_RE.test(body.id) || typeof ref !== 'string' || !REF_RE.test(ref)) return null;
    return {
      eventId: body.id,
      type: (typeof body.type === 'string' && TYPES[body.type]) || 'other',
      providerRef: ref,
      amountCentavos: Number.isInteger(amount) ? (amount as number) : null,
      currency: typeof body.data?.currency === 'string' ? body.data.currency.slice(0, 3) : '',
    };
  }

  /** No money moves in the sandbox: settling always succeeds. */
  async settle(_req: SettleRequest): Promise<GatewayResult> {
    return { ok: true };
  }

  /** Deterministic reference per idempotency key, so a retried refund reports the same one. */
  async refund(req: RefundRequest): Promise<GatewayResult> {
    return { ok: true, providerRef: `sbx_rf_${(await hmacHex(this.secret, `refund:${req.idempotencyKey}`)).slice(0, 24)}` };
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * `returnOrigin`: the already-validated app origin the form's 303 redirects to. Browsers apply
 * form-action to redirects after a form submission, so it must be listed next to 'self'.
 */
function page(status: number, title: string, body: string, returnOrigin?: string): Response {
  const formAction = returnOrigin ? `'self' ${returnOrigin}` : "'self'";
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · AChargeX sandbox</title>
<style>body{font:16px/1.45 system-ui,sans-serif;margin:0;background:#f3fbf7;color:#0b1f3a}main{max-width:420px;margin:0 auto;padding:24px 16px}
.card{background:#fff;border-radius:16px;padding:20px;box-shadow:0 1px 3px #0b1f3a22}.demo{display:inline-block;background:#fde68a;color:#78350f;font-weight:700;font-size:12px;border-radius:6px;padding:2px 8px;letter-spacing:.04em}
.amt{font:600 32px/1.2 ui-monospace,monospace;margin:12px 0}.muted{color:#475569;font-size:14px}form{display:flex;gap:12px;margin-top:20px;flex-wrap:wrap}
button{flex:1;min-width:120px;border:0;border-radius:999px;padding:12px 16px;font:600 16px system-ui;cursor:pointer}.pay{background:#0b1f3a;color:#fff}.fail{background:#e2e8f0;color:#0b1f3a}a{color:#0b1f3a}</style>
</head><body><main><div class="card"><span class="demo">DEMO</span>${body}</div></main></body></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`,
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
}

/**
 * The hosted checkout page. `deliver` runs a webhook request through the Worker's own
 * webhook handler (signature verification included) and returns its response.
 */
export async function sandboxCheckout(
  request: Request,
  gateway: SandboxGateway,
  ref: string,
  allowedReturn: (url: string) => boolean,
  deliver: (req: Request) => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url);
  const p = await gateway.readCheckout(url, ref);
  if (!p || !allowedReturn(p.ret)) return page(404, 'Invalid checkout', '<h1>Checkout link is not valid</h1><p class="muted">Start the payment again from the AChargeX app.</p>');
  const expired = Date.now() / 1000 > p.exp;
  const back = `<p><a href="${esc(p.ret)}">Return to AChargeX</a></p>`;
  if (expired) return page(410, 'Checkout expired', `<h1>This checkout expired</h1><p class="muted">Nothing was charged.</p>${back}`);

  if (request.method === 'GET') {
    return page(200, 'Sandbox checkout',
      `<h1>Sandbox checkout</h1><p class="muted">No real money moves. This page stands in for a payment gateway while none is chosen.</p>
<div class="amt">₱${esc(fromCentavos(p.amount))}</div><p class="muted">Charging session ${esc(p.session.slice(0, 8))} · reference ${esc(p.ref)}</p>
<form method="post"><button class="pay" name="outcome" value="paid">Pay ₱${esc(fromCentavos(p.amount))} (DEMO)</button><button class="fail" name="outcome" value="failed">Fail payment</button></form>${back}`,
      new URL(p.ret).origin);
  }
  if (request.method !== 'POST') return page(405, 'Not allowed', '<h1>Not allowed</h1>');

  const form = (await request.text()).slice(0, 200);
  const outcome = new URLSearchParams(form).get('outcome');
  if (outcome !== 'paid' && outcome !== 'failed') return page(400, 'Choose an outcome', `<h1>Choose Pay or Fail</h1>${back}`);
  const ev = await gateway.signEvent(outcome === 'paid' ? 'payment.paid' : 'payment.failed', p.ref, p.amount);
  const res = await deliver(new Request(`${url.origin}/api/payments/webhook/sandbox`, { method: 'POST', headers: ev.headers, body: ev.rawBody }));
  if (!res.ok) {
    return page(502, 'Not recorded', `<h1>The payment was not recorded</h1><p class="muted">The server answered ${res.status}. Try again; nothing was charged.</p>${back}`);
  }
  return new Response(null, { status: 303, headers: { Location: p.ret, 'Cache-Control': 'no-store' } });
}
