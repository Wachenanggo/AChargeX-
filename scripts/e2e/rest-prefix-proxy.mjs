// Loopback-only test proxy: serves a local PostgREST under /rest/v1 like Supabase does.
//   node scripts/e2e/rest-prefix-proxy.mjs <listen-port> <postgrest-port>
// Used by scripts/e2e/control-integration.sh only. Logs method, path and status, never headers or bodies.
import { createServer, request } from 'node:http';

const [listen, target] = process.argv.slice(2).map(Number);
createServer((req, res) => {
  if (!req.url?.startsWith('/rest/v1/')) {
    res.writeHead(404).end();
    return;
  }
  const path = req.url.slice('/rest/v1'.length);
  const headers = { ...req.headers, host: `127.0.0.1:${target}` };
  const up = request({ host: '127.0.0.1', port: target, method: req.method, path, headers }, (r) => {
    console.log(req.method, path.split('?')[0], r.statusCode);
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => res.writeHead(502).end());
  req.pipe(up);
}).listen(listen, '127.0.0.1');
