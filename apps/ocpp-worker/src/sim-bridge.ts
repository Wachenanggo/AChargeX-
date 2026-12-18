/**
 * WebSocket bridge for the browser charger simulator (/sim).
 *
 * Browsers cannot send an Authorization header on a WebSocket, so the page
 * sends {identity, password} as its first message. The bridge then performs
 * the SAME upgrade a physical charger does (Basic auth → registry lookup →
 * password check → throttle → charger Durable Object) and, once that returns
 * 101, relays OCPP frames unchanged in both directions. The simulator gets no
 * shortcut: it can only do what a real charger with that password could do.
 *
 * Limits: test identities only (CF-TEST-*), same-origin page only, frames up
 * to 64 KiB, login within 10 s. Enabled only with OCPP_TEST_CONSOLE=true.
 */
import type { Env } from './env';
import { TEST_IDENTITY_RE, basicHeader } from './test-console';
import { registryStartFailed, registryTestSession } from './registry';

export type Handler = (request: Request, env: Env) => Promise<Response>;

const MAX_FRAME = 64 * 1024;
const LOGIN_TIMEOUT_MS = 10_000;

/** Close codes a script may send: 1000 or 3000–4999. Anything else becomes 1000. */
function safeClose(ws: WebSocket | null, code: number, reason: string) {
  if (!ws) return;
  const c = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
  try {
    ws.close(c, reason.slice(0, 120));
  } catch {
    /* already closed */
  }
}

const control = (ws: WebSocket, msg: Record<string, unknown>) => {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    /* closed */
  }
};

export async function simBridge(request: Request, env: Env, handle: Handler): Promise<Response> {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected a WebSocket upgrade\n', { status: 426 });
  }
  const self = new URL(request.url);
  // Cross-site WebSocket hijacking guard: only the simulator page on this origin may connect.
  if (request.headers.get('Origin') !== self.origin) {
    return new Response('Forbidden\n', { status: 403 });
  }

  const [client, server] = Object.values(new WebSocketPair());
  server.accept();

  let upstream: WebSocket | null = null;
  let loggedInAs = '';
  let testBusy = false;
  let loginStarted = false;
  let closed = false;
  const timer = setTimeout(() => {
    if (!upstream) {
      control(server, { type: 'error', detail: 'No login within 10 s' });
      safeClose(server, 4400, 'No login');
    }
  }, LOGIN_TIMEOUT_MS);

  const onMessage = async (e: MessageEvent) => {
    if (typeof e.data !== 'string' || e.data.length > MAX_FRAME) {
      safeClose(server, 4009, 'Frame too large or not text');
      safeClose(upstream, 1000, 'Simulator closed');
      return;
    }
    if (upstream) {
      // Bridge commands are JSON objects; OCPP frames are arrays and pass through untouched.
      if (e.data.trimStart().startsWith('{')) {
        await bridgeCommand(e.data);
        return;
      }
      try {
        upstream.send(e.data);
      } catch {
        safeClose(server, 1011, 'Charger connection lost');
      }
      return;
    }
    if (loginStarted) return; // frames before "connected" are dropped; the page waits for it
    loginStarted = true;

    let login: { identity?: unknown; password?: unknown };
    try {
      login = JSON.parse(e.data);
    } catch {
      login = {};
    }
    const identity = typeof login.identity === 'string' ? login.identity.trim() : '';
    const password = typeof login.password === 'string' ? login.password : '';
    if (!TEST_IDENTITY_RE.test(identity)) {
      control(server, { type: 'error', status: 403, detail: 'The simulator only runs as CF-TEST-* test chargers' });
      safeClose(server, 4403, 'Forbidden');
      return;
    }

    let res: Response;
    try {
      res = await handle(
        new Request(`${self.origin}/ocpp/${encodeURIComponent(identity)}`, {
          headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'ocpp1.6', Authorization: basicHeader(identity, password) },
        }),
        env,
      );
    } catch {
      control(server, { type: 'error', status: 500, detail: 'Login failed' });
      safeClose(server, 4500, 'Login failed');
      return;
    }
    if (res.status !== 101 || !res.webSocket) {
      control(server, { type: 'error', status: res.status, detail: (await res.text()).trim() });
      safeClose(server, 4000 + (res.status % 1000), 'Login refused');
      return;
    }
    if (closed) {
      safeClose(res.webSocket, 1000, 'Simulator closed');
      return;
    }

    upstream = res.webSocket;
    loggedInAs = identity;
    upstream.accept();
    clearTimeout(timer);
    upstream.addEventListener('message', (m) => {
      try {
        server.send(m.data as string);
      } catch {
        safeClose(upstream, 1000, 'Simulator closed');
      }
    });
    upstream.addEventListener('close', (c) => safeClose(server, c.code, c.reason || 'Charger connection closed'));
    control(server, { type: 'connected', identity, protocol: res.headers.get('Sec-WebSocket-Protocol') });
  };
  /**
   * {type:'start_test', limitPhp}: create a DEMO session for this charger in the
   * registry (supabase/migrations/0004), then have its Durable Object send
   * RemoteStartTransaction, exactly as the CSMS would for a driver.
   */
  const bridgeCommand = async (text: string) => {
    let cmd: { type?: unknown; limitPhp?: unknown };
    try {
      cmd = JSON.parse(text);
    } catch {
      return control(server, { type: 'test_session', ok: false, detail: 'Unreadable command' });
    }
    if (cmd.type !== 'start_test') return control(server, { type: 'test_session', ok: false, detail: 'Unknown command' });
    if (testBusy) return control(server, { type: 'test_session', ok: false, detail: 'A test start is already in progress' });
    const limit = Number(cmd.limitPhp);
    if (!Number.isFinite(limit) || limit < 1 || limit > 200) {
      return control(server, { type: 'test_session', ok: false, detail: 'Limit must be 1 to 200 PHP' });
    }
    testBusy = true;
    try {
      const r = await registryTestSession(env, loggedInAs, Math.round(limit * 100) / 100);
      if (!r.ok) return control(server, { type: 'test_session', ok: false, detail: `Registry refused: ${r.detail}` });
      if (r.result.ok !== true) {
        return control(server, { type: 'test_session', ok: false, detail: r.result.reason === 'busy' ? 'Connector already has an active session' : 'Not created' });
      }
      const sessionId = String(r.result.sessionId);
      const idTag = String(r.result.idTag);
      const connectorId = Number(r.result.connectorId);
      const stub = env.CHARGER.get(env.CHARGER.idFromName(loggedInAs));
      const sent = await stub.remoteStart(sessionId, idTag, connectorId);
      if (!sent.ok) {
        await registryStartFailed(env, loggedInAs, sessionId, sent.detail ?? 'Not sent');
        return control(server, { type: 'test_session', ok: false, detail: sent.detail ?? 'Not sent' });
      }
      control(server, {
        type: 'test_session', ok: true, sessionId, idTag, connectorId,
        limitPhp: r.result.limitPhp, pricePerKwh: r.result.pricePerKwh,
      });
    } finally {
      testBusy = false;
    }
  };

  server.addEventListener('message', (e) => {
    onMessage(e).catch(() => safeClose(server, 4500, 'Bridge error'));
  });

  server.addEventListener('close', () => {
    closed = true;
    clearTimeout(timer);
    safeClose(upstream, 1000, 'Simulator closed');
  });

  return new Response(null, { status: 101, webSocket: client });
}
