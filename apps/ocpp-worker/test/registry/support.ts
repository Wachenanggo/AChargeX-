/** Shared by the registry-backed API tests: a mocked Supabase (fetchMock, never real) and SELF requests. */
import { SELF, env, fetchMock } from 'cloudflare:test';
import { expect } from 'vitest';

export const REGISTRY = 'https://registry.test';
export const ORIGIN = 'http://localhost:5173';
export const USER = '11111111-2222-4333-8444-555555555555';

export const b64url = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
/** Shape of a Supabase access token. The signature is not checked here: PostgREST (mocked) does that. */
export const JWT = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: USER, role: 'authenticated' })}.c2lnbmF0dXJl`;

export type Check = { headers?: (h: Record<string, string>) => boolean; body?: (b: Record<string, unknown>) => boolean };
export const seen: Record<string, unknown>[] = [];

/** Same pathname, and every query parameter in `want` present with the same value (the mock layer sorts them). */
export function pathMatches(actual: string, want: string): boolean {
  const a = new URL(actual, REGISTRY);
  const w = new URL(want, REGISTRY);
  return a.pathname === w.pathname && [...w.searchParams].every(([k, v]) => a.searchParams.get(k) === v);
}

/** One PostgREST call, matched by pathMatches. */
export function sb(method: string, path: string, reply: unknown, opts: Check & { status?: number; persist?: boolean } = {}) {
  const scope = fetchMock
    .get(REGISTRY)
    .intercept({
      method,
      path: (p) => pathMatches(p, path),
      headers: (h) => h.apikey === env.SUPABASE_PUBLISHABLE_KEY && (!opts.headers || opts.headers(h)),
      ...(method === 'POST'
        ? {
            body: (raw: string) => {
              const b = JSON.parse(raw) as Record<string, unknown>;
              const hit = !opts.body || opts.body(b);
              if (hit) seen.push(b);
              return hit;
            },
          }
        : {}),
    })
    .reply(opts.status ?? 200, JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
  if (opts.persist) scope.persist();
}

export const asUser = (h: Record<string, string>) => h.authorization === `Bearer ${JWT}`;
export const withToken = (b: Record<string, unknown>) => b.p_token === env.OCPP_LOOKUP_TOKEN;

export const mirrorOk = (identity: string) => {
  for (const k of ['connected', 'boot', 'heartbeat', 'status', 'disconnected']) {
    sb('POST', '/rest/v1/rpc/ocpp_worker_call', { ok: true }, { persist: true, body: (b) => b.p_identity === identity && b.p_kind === k });
  }
};

export function api(path: string, init: { method?: string; body?: unknown; auth?: boolean; origin?: string } = {}) {
  const headers: Record<string, string> = { Origin: init.origin ?? ORIGIN };
  if (init.auth !== false) headers.Authorization = `Bearer ${JWT}`;
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  return SELF.fetch(`https://ocpp.test${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

export type Frame = unknown[];
export async function connect(identity: string) {
  const res = await SELF.fetch(`https://ocpp.test/ocpp/${identity}`, { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'ocpp1.6' } });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  const inbox: Frame[] = [];
  const waiters: ((f: Frame) => void)[] = [];
  ws.addEventListener('message', (e) => {
    const f = JSON.parse(e.data as string) as Frame;
    const w = waiters.shift();
    if (w) w(f);
    else inbox.push(f);
  });
  ws.accept();
  const next = () =>
    new Promise<Frame>((resolve, reject) => {
      const f = inbox.shift();
      if (f) return resolve(f);
      const t = setTimeout(() => reject(new Error('timed out waiting for a frame')), 3000);
      waiters.push((x) => {
        clearTimeout(t);
        resolve(x);
      });
    });
  return { ws, next, inbox };
}
export const settle = () => new Promise((r) => setTimeout(r, 60));
