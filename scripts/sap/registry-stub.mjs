// Local, in-memory stand-in for the Supabase registry RPC `ocpp_worker_call`, for CI runs of
// the SAP simulator against `wrangler dev`. Test double only: it holds no real data, is never
// deployed, and exists so the Worker → registry path can be exercised end to end.
//
//   node scripts/sap/registry-stub.mjs [port]      (default 54321, loopback only)
//   GET /__state     recorded events and transactions (for scripts/sap/check-run.mjs)
//
// Accepted idTags: any starting with "SAP-TEST-". Everything else is Invalid.
import { createServer } from 'node:http';

const port = Number(process.argv[2] ?? 54321);
const state = { events: [], transactions: {} };
let nextTx = 5000;

const handlers = {
  authorize: (d) => ({ status: String(d.idTag ?? '').startsWith('SAP-TEST-') ? 'Accepted' : 'Invalid' }),
  start: (d, identity) => {
    if (!String(d.idTag ?? '').startsWith('SAP-TEST-')) return { status: 'Invalid', transactionId: nextTx++ };
    const id = nextTx++;
    state.transactions[id] = { identity, connectorId: d.connectorId, idTag: d.idTag, meterStart: d.meterStart, meters: [], startedAt: d.timestamp };
    return { status: 'Accepted', transactionId: id };
  },
  meter: (d) => {
    const t = state.transactions[Number(d.transactionId)];
    if (t && d.energyWh !== undefined) t.meters.push(d.energyWh);
    return { ok: true };
  },
  stop: (d) => {
    const t = state.transactions[Number(d.transactionId)];
    if (t) Object.assign(t, { meterStop: d.meterStop, stoppedAt: d.timestamp, reason: d.reason });
    return { ok: true };
  },
};

createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/__state') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state));
    return;
  }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.method !== 'POST' || req.url !== '/rest/v1/rpc/ocpp_worker_call') {
      res.writeHead(404, { 'content-type': 'application/json' }).end('{"code":"PGRST202"}');
      return;
    }
    let p;
    try {
      p = JSON.parse(body);
    } catch {
      res.writeHead(400).end('{}');
      return;
    }
    state.events.push({ identity: p.p_identity, kind: p.p_kind, at: new Date().toISOString() });
    const h = handlers[p.p_kind];
    const out = h ? h(p.p_data ?? {}, p.p_identity) : { ok: true };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
}).listen(port, '127.0.0.1', () => console.log(`registry stub on http://127.0.0.1:${port}`));
