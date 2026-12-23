/**
 * Contract every payment gateway adapter must pass (docs/payments/GATEWAY_ADAPTERS.md).
 * A real adapter's test supplies a fixture that signs events exactly as that gateway
 * documents (its secret, header and message format), then calls gatewayContract().
 */
import { describe, expect, it } from 'vitest';
import { EVENT_ID_RE, type PaymentGateway, REF_RE } from '../../src/payments/gateway';

export interface ContractFixture {
  gateway: PaymentGateway;
  workerOrigin: string;
  /** Events this gateway sends besides 'paid'. Default: both. */
  otherEvents?: ('failed' | 'expired')[];
  /** A webhook signed as the gateway would send it, at time nowMs (default: now). */
  sign(type: 'paid' | 'failed' | 'expired', providerRef: string, amountCentavos: number, nowMs?: number): Promise<{ rawBody: string; headers: Record<string, string> }>;
  /** The same, signed with a different (wrong) secret. */
  signWithWrongSecret(type: 'paid', providerRef: string, amountCentavos: number): Promise<{ rawBody: string; headers: Record<string, string> }>;
}

const checkout = (f: ContractFixture, amountCentavos = 12_345) =>
  f.gateway.createCheckout({
    paymentId: crypto.randomUUID(), // a gateway may answer the same payment with the same checkout
    sessionId: '1c0d4e2f-3a5b-4d6c-9f70-8b9cad0e1f30',
    amountCentavos,
    currency: 'PHP',
    expiresAt: new Date(Date.now() + 15 * 60_000),
    method: 'gcash',
    returnUrl: 'http://localhost:5173/session/1c0d4e2f-3a5b-4d6c-9f70-8b9cad0e1f30',
    workerOrigin: f.workerOrigin,
  });

export function gatewayContract(name: string, make: () => ContractFixture): void {
  describe(`payment gateway contract: ${name}`, () => {
    it('createCheckout returns a valid reference and an http(s) checkout URL, unique per call', async () => {
      const f = make();
      const a = await checkout(f);
      const b = await checkout(f);
      expect(a.providerRef).toMatch(REF_RE);
      expect(a.checkoutUrl).toMatch(/^https?:\/\/\S+$/);
      expect(a.checkoutUrl.length).toBeLessThanOrEqual(1000);
      expect(a.providerRef).not.toBe(b.providerRef);
    });

    it('verifyWebhook accepts a correctly signed event and maps it', async () => {
      const f = make();
      const { providerRef } = await checkout(f);
      const ev = await f.sign('paid', providerRef, 12_345);
      const out = await f.gateway.verifyWebhook(ev.rawBody, new Headers(ev.headers));
      expect(out).toMatchObject({ type: 'paid', providerRef, amountCentavos: 12_345, currency: 'PHP' });
      expect(out!.eventId).toMatch(EVENT_ID_RE);
      for (const t of f.otherEvents ?? (['failed', 'expired'] as const)) {
        const e = await f.sign(t, providerRef, 12_345);
        expect((await f.gateway.verifyWebhook(e.rawBody, new Headers(e.headers)))?.type).toBe(t);
      }
    });

    it('rejects a tampered body, a wrong secret and missing signature headers', async () => {
      const f = make();
      const ev = await f.sign('paid', 'ref_contract_1', 10_000);
      const tampered = ev.rawBody.replace('10000', '1');
      expect(tampered).not.toBe(ev.rawBody);
      expect(await f.gateway.verifyWebhook(tampered, new Headers(ev.headers))).toBeNull();
      const wrong = await f.signWithWrongSecret('paid', 'ref_contract_1', 10_000);
      expect(await f.gateway.verifyWebhook(wrong.rawBody, new Headers(wrong.headers))).toBeNull();
      expect(await f.gateway.verifyWebhook(ev.rawBody, new Headers({ 'Content-Type': 'application/json' }))).toBeNull();
    });

    it('rejects timestamps outside ±300 s and accepts them inside', async () => {
      const f = make();
      const now = Date.now();
      // Real clock, so keep clear of the limit: a second may pass between signing and checking. payments.test.ts tests 301 s with a fixed clock.
      for (const [skew, ok] of [[-310_000, false], [310_000, false], [-290_000, true], [290_000, true]] as const) {
        const ev = await f.sign('paid', 'ref_contract_2', 10_000, now + skew);
        expect(await f.gateway.verifyWebhook(ev.rawBody, new Headers(ev.headers)) !== null, `skew ${skew}`).toBe(ok);
      }
    });

    it('never throws on garbage input', async () => {
      const f = make();
      const ev = await f.sign('paid', 'ref_contract_3', 10_000);
      for (const body of ['', 'not json', '[]', '{"id":1}', 'x'.repeat(70_000)]) {
        await expect(f.gateway.verifyWebhook(body, new Headers(ev.headers))).resolves.toBeNull();
      }
    });

    it('settle and refund give the same answer when repeated with the same key', async () => {
      const f = make();
      const { providerRef } = await checkout(f, 10_000);
      const s = { providerRef, holdCentavos: 10_000, amountCentavos: 4_000, supportsHold: false, idempotencyKey: 'settle:contract' };
      expect(await f.gateway.settle(s)).toEqual(await f.gateway.settle(s));
      const r = { providerRef, amountCentavos: 6_000, idempotencyKey: 'prepay:contract', reason: 'unused_prepayment' as const };
      const r1 = await f.gateway.refund(r);
      expect(r1.ok).toBe(true);
      expect(await f.gateway.refund(r)).toEqual(r1);
    });
  });
}
