/**
 * Notification delivery (src/notifications.ts) against a fetchMock Supabase (never real) and a
 * fetchMock Resend API. Nothing is sent anywhere.
 */
import { env, fetchMock } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from '../../src/env';
import { type EmailProvider, emailProvider, logProvider, render, resendProvider, runNotificationJobs } from '../../src/notifications';
import { sb, seen, withToken } from './support';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});
afterEach(() => {
  const missed = fetchMock.pendingInterceptors().filter((i) => !i.persist);
  expect(missed.map((i) => `${i.method} ${i.path}`)).toEqual([]);
});

const on = { ...env, NOTIFICATION_JOBS: 'true' } as Env;
const row = (id: string, event: string, extra: Record<string, unknown> = {}) => ({
  id, event, channel: 'email', data: { station: 'SM Davao', costPhp: 50, energyWh: 2500, demo: false }, email: 'driver@example.ph', full_name: 'Ana', attempts: 1, ...extra,
});
const results = () => seen.filter((b) => 'p_ok' in b);

describe('render', () => {
  it('formats PHP and kWh and marks DEMO sessions', () => {
    const r = render('charging_completed', { station: 'SM Davao', costPhp: 1234.5, energyWh: 2500, demo: true }, 'Ana')!;
    expect(r.subject).toBe('Charging complete: ₱1,234.50');
    expect(r.text).toContain('2.50 kWh');
    expect(r.text).toContain('DEMO');
  });
  it('strips control characters from database values', () => {
    expect(render('station_approved', { station: 'A\r\nBcc: x@y' }, null)!.subject).toBe('A  Bcc: x@y is approved');
  });
  it('returns null for an unknown event', () => {
    expect(render('nope', {}, null)).toBeNull();
  });
});

describe('runNotificationJobs', () => {
  it('does nothing while NOTIFICATION_JOBS is off', async () => {
    expect((await runNotificationJobs(env as Env)).ran).toBe(false);
  });

  it('claims with the Worker token, sends through the provider, reports each answer', async () => {
    seen.length = 0;
    sb('POST', '/rest/v1/rpc/ocpp_worker_offline_sweep', { offline: 0, back: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_notifications_due', [
      row('n1', 'charging_completed'),
      row('n2', 'welcome', { email: 'not-an-address' }),
      row('n3', 'welcome', { channel: 'sms' }),
      row('n4', 'mystery'),
    ], { body: withToken });
    for (let i = 0; i < 4; i++) sb('POST', '/rest/v1/rpc/ocpp_worker_notification_result', { status: 'sent' }, { body: withToken });
    const sent: string[] = [];
    const fake: EmailProvider = { name: 'fake', send: async (m, key) => (sent.push(`${m.to}|${m.subject}|${key}`), { ok: true, ref: 'r1' }) };
    const rep = await runNotificationJobs(on, fake);
    expect(rep).toMatchObject({ ran: true, sent: 1, failed: 3, errors: [] });
    expect(sent).toEqual(['driver@example.ph|Charging complete: ₱50.00|ntf-n1']);
    const by = Object.fromEntries(results().map((b) => [b.p_id, b]));
    expect(by.n1).toMatchObject({ p_ok: true, p_ref: 'r1', p_provider: 'fake' });
    expect(by.n2).toMatchObject({ p_ok: false, p_permanent: true, p_error: 'no valid email address' });
    expect(by.n3).toMatchObject({ p_ok: false, p_permanent: true });
    expect(by.n4).toMatchObject({ p_ok: false, p_permanent: true, p_error: 'unknown event' });
  });

  it('a throwing provider is a retryable failure, not a crash', async () => {
    seen.length = 0;
    sb('POST', '/rest/v1/rpc/ocpp_worker_offline_sweep', { offline: 0, back: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_notifications_due', [row('n5', 'welcome')], { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_notification_result', { status: 'queued' }, { body: withToken });
    const boom: EmailProvider = { name: 'boom', send: async () => { throw new TypeError('x'); } };
    const rep = await runNotificationJobs(on, boom);
    expect(rep.failed).toBe(1);
    expect(results()[0]).toMatchObject({ p_ok: false, p_permanent: false, p_error: 'provider error: TypeError' });
  });

  it('reports a database failure without sending', async () => {
    sb('POST', '/rest/v1/rpc/ocpp_worker_offline_sweep', { offline: 0, back: 0 }, { body: withToken });
    sb('POST', '/rest/v1/rpc/ocpp_worker_notifications_due', { message: 'down' }, { status: 503 });
    const rep = await runNotificationJobs(on, logProvider);
    expect(rep.sent).toBe(0);
    expect(rep.errors[0]).toMatch(/^notifications_due:/);
  });
});

describe('providers', () => {
  it('defaults to the log provider; resend needs key and sender', () => {
    expect(emailProvider(env as Env)?.name).toBe('log');
    expect(emailProvider({ ...env, EMAIL_PROVIDER: 'resend' } as Env)).toBeNull();
    expect(emailProvider({ ...env, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.ph' } as Env)?.name).toBe('resend');
    expect(emailProvider({ ...env, EMAIL_PROVIDER: 'smtp' } as Env)).toBeNull();
  });

  it('resend: sends with an idempotency key; 4xx is permanent, 429/5xx retry', async () => {
    const p = resendProvider('re_test_only', 'AChargeX <no-reply@test.ph>');
    const api = fetchMock.get('https://api.resend.com');
    api.intercept({ method: 'POST', path: '/emails', headers: (h) => h.authorization === 'Bearer re_test_only' && h['idempotency-key'] === 'k1',
      body: (b) => JSON.parse(b).to[0] === 'a@b.ph' }).reply(200, JSON.stringify({ id: 'em_1' }));
    expect(await p.send({ to: 'a@b.ph', subject: 's', text: 't' }, 'k1')).toEqual({ ok: true, ref: 'em_1' });
    api.intercept({ method: 'POST', path: '/emails' }).reply(422, '{}');
    expect(await p.send({ to: 'a@b.ph', subject: 's', text: 't' }, 'k2')).toMatchObject({ ok: false, permanent: true });
    api.intercept({ method: 'POST', path: '/emails' }).reply(429, '{}');
    expect(await p.send({ to: 'a@b.ph', subject: 's', text: 't' }, 'k3')).toMatchObject({ ok: false, permanent: false });
    api.intercept({ method: 'POST', path: '/emails' }).reply(500, '{}');
    expect(await p.send({ to: 'a@b.ph', subject: 's', text: 't' }, 'k4')).toMatchObject({ ok: false, permanent: false });
  });
});
