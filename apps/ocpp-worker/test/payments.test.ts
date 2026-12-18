/** Payment building blocks: HMAC verifier, centavo conversion, config refusal, sandbox contract. */
import { describe, expect, it } from 'vitest';
import { checkConfig, type Env } from '../src/env';
import { fromCentavos, toCentavos } from '../src/payments/gateway';
import { hmacHex, parseSignatureHeader, timingSafeEqual, verifyHmacSignature } from '../src/payments/hmac';
import { SandboxGateway } from '../src/payments/sandbox';
import { gatewayAdapter, sandboxEnabled } from '../src/payments';
import { gatewayContract } from './payments/contract';

const SECRET = 'sandbox-secret-for-tests-0123456789abcdef';

describe('HMAC webhook verifier', () => {
  it('accepts the right signature within ±300 s, refuses anything else', async () => {
    const body = '{"a":1}';
    const now = 1_766_000_000_000;
    const t = String(now / 1000);
    const sig = await hmacHex(SECRET, `${t}.${body}`);
    const v = (o: Partial<Parameters<typeof verifyHmacSignature>[0]>) => verifyHmacSignature({ secret: SECRET, rawBody: body, timestamp: t, signatureHex: sig, nowMs: now, ...o });
    expect(await v({})).toBe(true);
    expect(await v({ nowMs: now + 300_000 })).toBe(true);
    expect(await v({ nowMs: now + 301_000 })).toBe(false);
    expect(await v({ nowMs: now - 301_000 })).toBe(false);
    expect(await v({ rawBody: '{"a":2}' })).toBe(false);
    expect(await v({ secret: SECRET + 'x' })).toBe(false);
    expect(await v({ signatureHex: sig.toUpperCase() })).toBe(false);
    expect(await v({ signatureHex: sig.slice(0, 63) })).toBe(false);
    expect(await v({ timestamp: null })).toBe(false);
    expect(await v({ timestamp: '1e9' })).toBe(false);
    expect(await v({ secret: '' })).toBe(false);
  });

  it('constant-time comparison and header parsing', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true);
    expect(timingSafeEqual('abc', 'abd')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
    expect(parseSignatureHeader('t=12,v1=ff')).toEqual({ t: '12', v1: 'ff' });
    expect(parseSignatureHeader('v1=ff')).toBeNull();
    expect(parseSignatureHeader(null)).toBeNull();
    expect(parseSignatureHeader('t=1,v1=' + 'a'.repeat(400))).toBeNull();
  });
});

describe('money in centavos', () => {
  it('converts database numerics without floating-point pesos', () => {
    expect(toCentavos('100.00')).toBe(10_000);
    expect(toCentavos('0.1')).toBe(10);
    expect(toCentavos('1500')).toBe(150_000);
    expect(toCentavos(40)).toBe(4_000);
    expect(toCentavos('1.005')).toBeNull();
    expect(toCentavos('-1')).toBeNull();
    expect(toCentavos(null)).toBeNull();
    expect(fromCentavos(10_005)).toBe('100.05');
    expect(fromCentavos(7)).toBe('0.07');
  });
});

describe('sandbox gateway availability', () => {
  const env = (o: Partial<Env>) => ({ ENVIRONMENT: 'development', OCPP_DEV_MODE: 'false', HEARTBEAT_INTERVAL_S: '60', ...o }) as Env;
  it('only in development with a secret of at least 32 characters', () => {
    expect(sandboxEnabled(env({ PAYMENT_SANDBOX_SECRET: SECRET }))).toBe(true);
    expect(sandboxEnabled(env({ PAYMENT_SANDBOX_SECRET: 'short' }))).toBe(false);
    expect(sandboxEnabled(env({ ENVIRONMENT: 'preview', PAYMENT_SANDBOX_SECRET: SECRET }))).toBe(false);
    expect(gatewayAdapter(env({ PAYMENT_SANDBOX_SECRET: SECRET }), 'paymongo')).toBeNull();
  });
  it('checkConfig refuses the sandbox secret in production', () => {
    const c = checkConfig(env({ ENVIRONMENT: 'production', PAYMENT_SANDBOX_SECRET: SECRET }));
    expect(c).toEqual({ ok: false, reason: 'PAYMENT_SANDBOX_SECRET is not allowed when ENVIRONMENT is production' });
    expect(checkConfig(env({ ENVIRONMENT: 'production' })).ok).toBe(true);
  });
});

const TYPE = { paid: 'payment.paid', failed: 'payment.failed', expired: 'payment.expired' } as const;
gatewayContract('sandbox', () => {
  const gateway = new SandboxGateway(SECRET);
  return {
    gateway,
    workerOrigin: 'https://ocpp.test',
    sign: (type, ref, amount, nowMs) => gateway.signEvent(TYPE[type], ref, amount, 'PHP', nowMs),
    signWithWrongSecret: (type, ref, amount) => new SandboxGateway(SECRET + 'wrong').signEvent(TYPE[type], ref, amount),
  };
});
