/** Demo staff lock: with DEMO_STAFF_PASSCODE set, staff roles need a signed token. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createOcppServer } from './app';
import { createDemoStaffLock } from './auth';

let app: ReturnType<typeof createOcppServer>;
let base = '';

const call = async (path: string, headers: Record<string, string> = {}, init: RequestInit = {}) => {
  const r = await fetch(base + path, { ...init, headers: { 'content-type': 'application/json', ...headers } });
  return { status: r.status, body: (await r.json()) as any };
};

beforeAll(async () => {
  app = createOcppServer({
    port: 0, demoMode: true, simulator: false, simSpeed: 1, allowUnregistered: false, publicAppUrl: 'http://x',
    heartbeatS: 60, corsOrigin: '*', allowDemoPaymentOnReal: false, quiet: true, demoStaffPasscode: 'test-pass-123',
  });
  base = `http://127.0.0.1:${await app.start()}`;
});
afterAll(() => app.stop());

describe('demo staff lock', () => {
  it('reports the lock in /api/config', async () => {
    expect((await call('/api/config')).body.demoStaffLocked).toBe(true);
  });

  it('downgrades a staff role header without a token to driver', async () => {
    const r = await call('/api/control/overview', { 'x-demo-role': 'admin' });
    expect(r.status).toBe(403);
    expect((await call('/api/config', { 'x-demo-role': 'admin' })).body.principal.role).toBe('driver');
  });

  it('keeps driver testing open without a passcode', async () => {
    expect((await call('/api/vehicles', { 'x-demo-role': 'driver' })).status).toBe(200);
  });

  it('lets a driver change a car, its plate and clear the battery; a bad make changes nothing', async () => {
    const h = { 'x-demo-role': 'driver' };
    const id = (await call('/api/vehicles', h)).body[0].id as string;
    const patch = (body: object) => call(`/api/vehicles/${id}`, h, { method: 'PATCH', body: JSON.stringify(body) });
    const ok = await patch({ make: 'Nissan', model: 'Leaf', bodyType: 'sedan', plate: 'NAB 1234', batteryKwh: null });
    expect(ok.body).toMatchObject({ make: 'Nissan', model: 'Leaf', bodyType: 'sedan', plate: 'NAB 1234' });
    expect(ok.body.batteryKwh).toBeUndefined();
    expect((await patch({ make: '', plate: 'X' })).status).toBe(400);
    expect((await call('/api/vehicles', h)).body[0]).toMatchObject({ make: 'Nissan', plate: 'NAB 1234' });
  });

  it('rejects a wrong passcode and unlocks with the right one', async () => {
    expect((await call('/api/demo/unlock', {}, { method: 'POST', body: JSON.stringify({ passcode: 'nope' }) })).status).toBe(401);
    const ok = await call('/api/demo/unlock', {}, { method: 'POST', body: JSON.stringify({ passcode: 'test-pass-123' }) });
    expect(ok.status).toBe(200);
    const token = ok.body.token as string;
    expect((await call('/api/control/overview', { 'x-demo-role': 'admin', 'x-demo-token': token })).status).toBe(200);
    // SSE / query form
    expect((await call(`/api/config?role=admin&demo_token=${encodeURIComponent(token)}`)).body.principal.role).toBe('admin');
  });

  it('rejects tampered, expired and other-passcode tokens', () => {
    const lock = createDemoStaffLock('test-pass-123');
    const { token } = lock.unlock('test-pass-123')!;
    const [exp, sig] = token.split('.');
    expect(lock.verify(token)).toBe(true);
    expect(lock.verify(`${Number(exp) + 1000}.${sig}`)).toBe(false); // extended expiry, same signature
    expect(lock.verify(token, Number(exp) + 1)).toBe(false); // expired
    expect(createDemoStaffLock('changed').verify(token)).toBe(false); // passcode rotated
    expect(createDemoStaffLock(undefined).locked).toBe(false);
  });
});
