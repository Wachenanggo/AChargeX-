/**
 * Browser test console for the OCPP endpoint, so the charger path can be checked
 * from a phone or tablet (browsers cannot send Basic auth on a WebSocket).
 *
 *   GET  /test       HTML page: identity + password form
 *   POST /test/run   runs a real charger session through the normal upgrade path:
 *                    registry lookup, throttle, password check, Durable Object,
 *                    then BootNotification → Heartbeat → StatusNotification.
 *
 * Guardrails:
 * - Enabled only when OCPP_TEST_CONSOLE = "true" (turn it off before production).
 * - Only identities starting with "CF-TEST-": a run replaces that charger's live
 *   socket, so it must never be pointed at a real charger.
 * - The password is used for this one request only: not stored, logged or echoed.
 * - Failed logins count toward the same per-charger throttle as real chargers.
 */
import type { Env } from './env';

export const TEST_IDENTITY_RE = /^CF-TEST-[A-Za-z0-9-]{1,32}$/;

type Handler = (request: Request, env: Env) => Promise<Response>;

interface Step {
  step: string;
  sent?: unknown;
  received?: unknown;
  status?: number;
  detail?: string;
  ok: boolean;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });

export function basicHeader(user: string, pass: string): string {
  const bytes = new TextEncoder().encode(`${user}:${pass}`);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return 'Basic ' + btoa(bin);
}

/**
 * The browser test console (/test, /sim) is never served when ENVIRONMENT is exactly
 * "production", whatever OCPP_TEST_CONSOLE says. The shared test endpoint runs with
 * ENVIRONMENT "test" (still strict for dev mode, triggers and sandbox payments).
 */
export function testConsoleEnabled(env: Env): boolean {
  return env.OCPP_TEST_CONSOLE === 'true' && env.ENVIRONMENT !== 'production';
}

export async function runTestSession(request: Request, env: Env, handle: Handler): Promise<Response> {
  const len = Number(request.headers.get('Content-Length') ?? '0');
  if (len > 2048) return json({ error: 'Request too large' }, 413);
  let input: { identity?: unknown; password?: unknown };
  try {
    input = (await request.json()) as typeof input;
  } catch {
    return json({ error: 'Send JSON: {"identity": "...", "password": "..."}' }, 400);
  }
  const identity = typeof input.identity === 'string' ? input.identity.trim() : '';
  const password = typeof input.password === 'string' ? input.password : '';
  if (!TEST_IDENTITY_RE.test(identity)) {
    return json({ error: 'The test console only runs for identities starting with CF-TEST-' }, 403);
  }

  const steps: Step[] = [];
  const origin = new URL(request.url).origin;
  const upgrade = new Request(`${origin}/ocpp/${encodeURIComponent(identity)}`, {
    headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'ocpp1.6', Authorization: basicHeader(identity, password) },
  });
  const res = await handle(upgrade, env);
  if (res.status !== 101 || !res.webSocket) {
    steps.push({ step: 'Connect + log in', status: res.status, detail: (await res.text()).trim(), ok: false });
    return json({ identity, passed: false, steps });
  }
  steps.push({ step: 'Connect + log in', status: 101, detail: `Accepted, subprotocol ${res.headers.get('Sec-WebSocket-Protocol')}`, ok: true });

  const ws = res.webSocket;
  ws.accept();
  const inbox: unknown[] = [];
  const waiters: ((f: unknown) => void)[] = [];
  ws.addEventListener('message', (e) => {
    let f: unknown;
    try {
      f = JSON.parse(e.data as string);
    } catch {
      f = e.data;
    }
    const w = waiters.shift();
    if (w) w(f);
    else inbox.push(f);
  });
  const next = () =>
    new Promise<unknown>((resolve) => {
      if (inbox.length) return resolve(inbox.shift());
      const t = setTimeout(() => resolve(undefined), 5000);
      waiters.push((f) => {
        clearTimeout(t);
        resolve(f);
      });
    });

  const calls: [string, string, Record<string, unknown>, (r: unknown[]) => boolean][] = [
    ['BootNotification', 'b1', { chargePointVendor: 'AChargeX', chargePointModel: 'CF-Test-Console' },
      (r) => r[0] === 3 && (r[2] as { status?: string })?.status === 'Accepted'],
    ['Heartbeat', 'h1', {}, (r) => r[0] === 3 && typeof (r[2] as { currentTime?: string })?.currentTime === 'string'],
    ['StatusNotification', 's1', { connectorId: 1, status: 'Available', errorCode: 'NoError' }, (r) => r[0] === 3],
    // Round trip through the transaction path in Supabase: an idTag with no session must be refused.
    ['Authorize', 'a1', { idTag: 'CF-TEST-NO-SESSION' },
      (r) => r[0] === 3 && (r[2] as { idTagInfo?: { status?: string } })?.idTagInfo?.status === 'Invalid'],
  ];
  for (const [action, id, payload, check] of calls) {
    const sent = [2, id, action, payload];
    ws.send(JSON.stringify(sent));
    const received = await next();
    const ok = Array.isArray(received) && received[1] === id && check(received);
    steps.push({ step: action, sent, received: received ?? 'no reply within 5 s', ok });
    if (!ok) break;
  }
  try {
    ws.close(1000, 'Test console done');
  } catch {
    /* already closed */
  }
  return json({ identity, passed: steps.every((s) => s.ok), steps });
}

export function testConsolePage(): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AChargeX OCPP test console</title>
<style>
  :root{--navy:#192338;--green:#2BD67B;--mint:#F4F9F6}
  body{margin:0;font:16px/1.45 system-ui,-apple-system,sans-serif;background:var(--mint);color:var(--navy)}
  main{max-width:640px;margin:0 auto;padding:20px}
  h1{font-size:1.3rem;margin:.2em 0}
  .note{font-size:.9rem;opacity:.8}
  label{display:block;margin-top:14px;font-weight:600}
  input{width:100%;box-sizing:border-box;padding:12px;margin-top:6px;border:1px solid #cbd5d0;border-radius:10px;font:inherit;font-family:ui-monospace,monospace}
  button{margin-top:18px;width:100%;padding:14px;border:0;border-radius:999px;background:var(--navy);color:#fff;font:inherit;font-weight:700}
  button:disabled{opacity:.5}
  .step{background:#fff;border-radius:12px;padding:12px;margin-top:10px;border-left:5px solid #cbd5d0}
  .ok{border-left-color:var(--green)} .bad{border-left-color:#E5484D}
  pre{white-space:pre-wrap;word-break:break-all;font-size:.8rem;margin:.4em 0 0}
  #summary{margin-top:18px;font-weight:700}
</style></head><body><main>
<h1>AChargeX OCPP 1.6J test console</h1>
<p class="note">Runs a real charger session against this Cloudflare Worker: registry lookup, password check,
Durable Object, then BootNotification, Heartbeat, StatusNotification and an Authorize that must be refused. Test identities (CF-TEST-…) only.
The password is used once and is not stored.</p>
<form id="f">
  <label for="id">Charger identity</label>
  <input id="id" value="CF-TEST-001" autocomplete="off" autocapitalize="off" spellcheck="false">
  <label for="pw">Password</label>
  <input id="pw" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
  <button id="go" type="submit">Run test</button>
</form>
<div id="summary"></div><div id="out"></div>
<script>
const f=document.getElementById('f'),go=document.getElementById('go'),out=document.getElementById('out'),sum=document.getElementById('summary');
const esc=s=>String(s).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
f.addEventListener('submit',async e=>{e.preventDefault();go.disabled=true;out.innerHTML='';sum.textContent='Running…';
  try{const r=await fetch('/test/run',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({identity:document.getElementById('id').value,password:document.getElementById('pw').value})});
    const d=await r.json();
    if(d.error){sum.textContent='Error: '+d.error;return;}
    sum.textContent=d.passed?'PASSED: charger connected and OCPP 1.6J replies are correct':'FAILED (see the red step)';
    for(const s of d.steps){const el=document.createElement('div');el.className='step '+(s.ok?'ok':'bad');
      el.innerHTML='<b>'+esc(s.step)+'</b>'+(s.status?' · HTTP '+esc(s.status):'')+(s.detail?'<pre>'+esc(s.detail)+'</pre>':'')+
      (s.sent?'<pre>→ '+esc(JSON.stringify(s.sent))+'</pre>':'')+(s.received!==undefined?'<pre>← '+esc(JSON.stringify(s.received))+'</pre>':'');
      out.appendChild(el);}
  }catch(err){sum.textContent='Request failed: '+err}finally{go.disabled=false}});
</script></main></body></html>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
    },
  });
}
