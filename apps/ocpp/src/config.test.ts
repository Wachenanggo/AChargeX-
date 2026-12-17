/** Production config guard: unsafe settings must refuse to start; demo mode stays permissive. */
import { describe, it, expect } from 'vitest';
import { loadConfig } from './config';

const SUPA = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'srv-test' };
const SAFE_PROD = {
  ...SUPA,
  DEMO_MODE: 'false',
  CORS_ORIGIN: 'https://wachenanggo.github.io,https://app.example.com',
  PUBLIC_APP_URL: 'https://app.example.com',
  SIMULATOR: 'false',
};

describe('loadConfig — demo mode', () => {
  it('stays permissive with no Supabase configured', () => {
    const c = loadConfig({});
    expect(c.demoMode).toBe(true);
    expect(c.corsOrigin).toBe('*');
    expect(c.simulator).toBe(true);
  });
});

describe('loadConfig — production refusals', () => {
  it('refuses wildcard CORS', () => {
    expect(() => loadConfig({ ...SAFE_PROD, CORS_ORIGIN: '*' })).toThrow(/CORS_ORIGIN/);
  });
  it('refuses wildcard inside an origin list', () => {
    expect(() => loadConfig({ ...SAFE_PROD, CORS_ORIGIN: 'https://a.example, *' })).toThrow(/CORS_ORIGIN/);
  });
  it('refuses missing CORS_ORIGIN (defaults to wildcard)', () => {
    const { CORS_ORIGIN: _omit, ...rest } = SAFE_PROD;
    expect(() => loadConfig(rest)).toThrow(/CORS_ORIGIN/);
  });
  it('refuses a missing PUBLIC_APP_URL', () => {
    const { PUBLIC_APP_URL: _omit, ...rest } = SAFE_PROD;
    expect(() => loadConfig(rest)).toThrow(/PUBLIC_APP_URL/);
  });
  it('refuses the simulator without SIM_SECRET', () => {
    expect(() => loadConfig({ ...SAFE_PROD, SIMULATOR: 'true' })).toThrow(/SIM_SECRET/);
  });
  it('refuses demo payments on real chargers without the pilot wallet flag', () => {
    expect(() => loadConfig({ ...SAFE_PROD, ALLOW_DEMO_PAYMENT_ON_REAL: 'true' })).toThrow(/PILOT_DEMO_WALLET/);
  });
  it('reports every problem at once', () => {
    try {
      loadConfig({ ...SUPA, DEMO_MODE: 'false' });
      throw new Error('expected refusal');
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toMatch(/CORS_ORIGIN/);
      expect(msg).toMatch(/PUBLIC_APP_URL/);
    }
  });
});

describe('loadConfig — production happy path', () => {
  it('starts with exact origins, public URL, simulator off', () => {
    const c = loadConfig(SAFE_PROD);
    expect(c.demoMode).toBe(false);
    expect(c.corsOrigin).toBe('https://wachenanggo.github.io,https://app.example.com');
    expect(c.publicAppUrl).toBe('https://app.example.com');
    expect(c.publicOcppUrl).toBe('wss://app.example.com/ocpp');
    expect(c.allowUnregistered).toBe(false);
    expect(c.simulator).toBe(false);
  });
  it('allows the simulator when SIM_SECRET is set', () => {
    expect(loadConfig({ ...SAFE_PROD, SIMULATOR: 'true', SIM_SECRET: 'sim-test-secret' }).simulator).toBe(true);
  });
  it('allows demo payments on real chargers only with PILOT_DEMO_WALLET=true', () => {
    const c = loadConfig({ ...SAFE_PROD, ALLOW_DEMO_PAYMENT_ON_REAL: 'true', PILOT_DEMO_WALLET: 'true' });
    expect(c.allowDemoPaymentOnReal).toBe(true);
  });
});
