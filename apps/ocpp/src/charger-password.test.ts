import { describe, expect, it, vi } from 'vitest';
import { CHARGER_PASSWORD_BYTES, parseChargerHash } from '@achargex/shared';
import { Store } from './store';

// Same fixture as apps/ocpp-worker/test/auth.test.ts: one hash, verified by both servers.
const FIXTURE_PASSWORD = 'test-only-pw-Fixture1';
const FIXTURE_HASH = 'hmac-sha256$00112233445566778899aabbccddeeff$f5ba54f690acc7c8810e2ea7e597c08c5d2dec8e05ec06a97c23370d3166dee7';
const LEGACY_SCRYPT_HASH = '00112233445566778899aabbccddeeff:a50e0ef57e69d01b471061177334ed8dfa8c69299f0a64132916d9709513e566';

describe('charger Basic-auth passwords (HMAC-SHA256, shared with the Worker)', () => {
  it('generates 120-bit random passwords and stores only the hash', () => {
    const store = new Store();
    const pw = store.setChargerPassword('CP-1');
    expect(pw).toMatch(/^[A-Za-z0-9_-]{20}$/); // 15 bytes base64url
    expect(CHARGER_PASSWORD_BYTES).toBe(15);
    const stored = store.chargerSecrets.get('CP-1')!;
    expect(stored).toMatch(/^hmac-sha256\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(stored).not.toContain(pw);
    expect(store.setChargerPassword('CP-2')).not.toBe(pw);
  });

  it('verifies the right password and rejects others', () => {
    const store = new Store();
    const pw = store.setChargerPassword('CP-1');
    expect(store.verifyChargerPassword('CP-1', pw)).toBe(true);
    expect(store.verifyChargerPassword('CP-1', pw + 'x')).toBe(false);
    expect(store.verifyChargerPassword('CP-1', '')).toBe(false);
    expect(store.verifyChargerPassword('CP-UNKNOWN', pw)).toBe(false);
  });

  it('rotation invalidates the old password', () => {
    const store = new Store();
    const old = store.setChargerPassword('CP-1');
    const next = store.setChargerPassword('CP-1');
    expect(store.verifyChargerPassword('CP-1', old)).toBe(false);
    expect(store.verifyChargerPassword('CP-1', next)).toBe(true);
  });

  it('verifies the shared fixture, which the Worker also verifies', () => {
    const store = new Store();
    store.chargerSecrets.set('CP-FIX', FIXTURE_HASH);
    expect(store.verifyChargerPassword('CP-FIX', FIXTURE_PASSWORD)).toBe(true);
  });

  it('a hash written by Node verifies with Web Crypto HMAC (the Worker code path)', async () => {
    const store = new Store();
    const pw = store.setChargerPassword('CP-X');
    const parsed = parseChargerHash(store.chargerSecrets.get('CP-X')!);
    if (parsed.kind !== 'hmac-sha256') throw new Error('unexpected format');
    const key = await crypto.subtle.importKey('raw', parsed.salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    expect(await crypto.subtle.verify('HMAC', key, parsed.mac, new TextEncoder().encode(pw))).toBe(true);
  });

  it('refuses a legacy scrypt hash instead of accepting it', () => {
    const store = new Store();
    store.chargerSecrets.set('CP-OLD', LEGACY_SCRYPT_HASH);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(store.verifyChargerPassword('CP-OLD', 'test-only-pw-Fixture1')).toBe(false);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('legacy-scrypt'));
    err.mockRestore();
  });
});
