/**
 * Worker side of the web contract (packages/shared/src/web-worker-calls.ts): every call the web app
 * sends to the Worker reaches a handler. Supabase is not mocked for these requests, so a handler that
 * runs answers with an upstream error or a validation error; what must never come back is the router's
 * own fall-through, 404 "Not found." (route missing) or a 405.
 * Signed-in calls also need a session: without one they are refused with 401 before any handler runs.
 */
import { fetchMock } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { WEB_WORKER_CALLS } from '@achargex/shared';
import { api } from './support';

beforeAll(() => {
  fetchMock.activate();
  fetchMock.disableNetConnect();
});

const bodyFor = (method: string) => (method === 'POST' || method === 'PATCH' ? {} : undefined);

describe('web → Worker contract', () => {
  it('every web call reaches a Worker handler (no router 404/405)', async () => {
    const missing: string[] = [];
    for (const c of WEB_WORKER_CALLS) {
      const res = await api(c.sample, { method: c.method, body: bodyFor(c.method) });
      const text = await res.text();
      const fellThrough = res.status === 405 || (res.status === 404 && /"error":"Not found\."/.test(text));
      if (fellThrough) missing.push(`${c.method} ${c.sample} → ${res.status} ${text.slice(0, 80)}`);
    }
    expect(missing).toEqual([]);
  });

  it('signed-in calls are refused with 401 without a session', async () => {
    const wrong: string[] = [];
    for (const c of WEB_WORKER_CALLS.filter((x) => x.access === 'user')) {
      const res = await api(c.sample, { method: c.method, body: bodyFor(c.method), auth: false });
      if (res.status !== 401) wrong.push(`${c.method} ${c.sample} → ${res.status}`);
      await res.arrayBuffer();
    }
    expect(wrong).toEqual([]);
  });

  it('a path the web app does not use falls through to 404 "Not found." (the check above can fail)', async () => {
    const res = await api('/api/not-a-route');
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('"error":"Not found."');
  });
});
