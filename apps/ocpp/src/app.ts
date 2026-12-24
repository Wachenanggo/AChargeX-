/**
 * AChargeX OCPP service factory.
 *   ws(s)://<host>/ocpp/<chargePointId>   — chargers (OCPP 2.0.1 / 1.6J, negotiated)
 *   http(s)://<host>/api/...               — REST + SSE for the web app
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { negotiateSubprotocol, DEMO_INITIAL_STATUS, type OcppVersion } from '@achargex/shared';
import { Store } from './store';
import { Csms } from './csms';
import { createApi } from './api';
import { SimulatedChargePoint } from './sim/simulator';
import { startSupabaseMirror } from './supabase-mirror';
import { createStaticHandler } from './static';
import { OCTT_IDENTITY_RE, handleOcttTrigger, seedOcttStation, type OcttOptions } from './octt';

export interface OcppServerOptions {
  port: number;
  demoMode: boolean;
  simulator: boolean;
  simSpeed: number;
  simMeterIntervalMs?: number;
  simSecret?: string;
  allowUnregistered: boolean;
  publicOcppUrl?: string;
  publicAppUrl: string;
  heartbeatS: number;
  corsOrigin: string;
  allowDemoPaymentOnReal: boolean;
  /** How long to wait for a charger to start after accepting a remote start (default 60 s). */
  startTimeoutMs?: number;
  supabase?: { url: string; serviceKey: string; jwtSecret?: string };
  quiet?: boolean;
  /** Serve the built web app from this directory (single-service deployment). */
  staticDir?: string;
  /** Demo mode: passcode that unlocks staff roles. */
  demoStaffPasscode?: string;
  /** Test-only tzi-OCTT trigger API and SIM-OCTT-* chargers (octt.ts). Demo mode only. */
  octt?: OcttOptions;
}

export function createOcppServer(o: OcppServerOptions) {
  const log = (...a: unknown[]) => !o.quiet && console.log(...a);
  const SIM_SECRET = o.simSecret ?? randomBytes(24).toString('hex');
  const store = new Store();
  if (o.demoMode) store.seedDemo();
  const octt = o.demoMode ? o.octt : undefined; // never outside demo mode (loadConfig refuses it too)
  if (octt) seedOcttStation(store, octt.chargerPassword);
  const csms = new Csms(store, { allowDemoPaymentOnReal: o.allowDemoPaymentOnReal, heartbeatIntervalS: o.heartbeatS, startTimeoutMs: o.startTimeoutMs });
  let publicOcppUrl = o.publicOcppUrl ?? `ws://localhost:${o.port}/ocpp`;
  const apiCfg = {
    demoMode: o.demoMode,
    jwtSecret: o.supabase?.jwtSecret,
    supabaseUrl: o.supabase?.url,
    demoStaffPasscode: o.demoStaffPasscode,
    publicOcppUrl,
    publicAppUrl: o.publicAppUrl,
    corsOrigin: o.corsOrigin,
    supabaseConfigured: !!o.supabase,
  };
  const api = createApi(store, csms, apiCfg);

  const serveStatic = o.staticDir ? createStaticHandler(o.staticDir) : null;
  const server = createServer(async (req, res) => {
    if (req.url === '/healthz' || (!serveStatic && req.url === '/')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' }).end('AChargeX OCPP service — chargers connect to /ocpp/<identity>\n');
      return;
    }
    if (await handleOcttTrigger(req, res, csms, octt)) return;
    if (serveStatic && (await serveStatic(req, res))) return;
    void api(req, res);
  });

  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => negotiateSubprotocol([...protocols]) ?? false,
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    // Some chargers add their ID to a URL that already has it (same rule as the Worker).
    const m = url.pathname.match(/^\/ocpp\/([^/]+)(?:\/\1)?\/?$/);
    const reject = (code: number, msg: string) => {
      socket.write(`HTTP/1.1 ${code} ${msg}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    if (!m) return reject(404, 'Not Found');
    const identity = decodeURIComponent(m[1]);
    if (!/^[A-Za-z0-9._:\-*]{1,48}$/.test(identity)) return reject(400, 'Bad Identity');

    const offered = String(req.headers['sec-websocket-protocol'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const proto = negotiateSubprotocol(offered);

    // --- simulator isolation ---
    const simHeader = req.headers['x-achargex-simulator'];
    const isSimId = identity.startsWith('SIM-');
    // tzi-OCTT test chargers (demo mode, OCTT on): simulated, but log in with Basic auth below.
    const isOctt = !!octt && OCTT_IDENTITY_RE.test(identity) && !simHeader;
    const isSim = simHeader === SIM_SECRET || isOctt;
    if (isSimId && !isSim) return reject(403, 'Forbidden');
    if (!isSimId && simHeader) return reject(403, 'Forbidden');
    if (isOctt && !store.chargerSecrets.has(identity)) return reject(404, 'Unknown charger');

    // --- charger authentication (Security Profile 1) ---
    if (!isSim || isOctt) {
      const registered = store.findCharger(identity);
      if (registered) {
        const auth = req.headers.authorization;
        const decoded = auth?.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8') : '';
        const idx = decoded.indexOf(':');
        const user = idx >= 0 ? decoded.slice(0, idx) : '';
        const pass = idx >= 0 ? decoded.slice(idx + 1) : '';
        if (store.chargerSecrets.has(identity) && (user !== identity || !store.verifyChargerPassword(identity, pass))) return reject(401, 'Unauthorized');
      } else if (!o.allowUnregistered) {
        return reject(404, 'Unknown charger');
      }
    }

    // OCPP-J §3.2: no agreeable subprotocol → complete the handshake without
    // Sec-WebSocket-Protocol (handleProtocols returns false) and close at once.
    if (!proto) {
      wss.handleUpgrade(req, socket, head, (ws) => ws.close(1002, 'Unsupported OCPP subprotocol (offer ocpp2.0.1 or ocpp1.6)'));
      return;
    }
    const version: OcppVersion = proto === 'ocpp2.0.1' ? '2.0.1' : '1.6';

    wss.handleUpgrade(req, socket, head, (ws) => {
      const conn = csms.attach(identity, version, isSim, (t) => ws.send(t), () => ws.terminate());
      log(`[ocpp] ${identity} connected (OCPP ${version}${isSim ? ', SIMULATOR' : ''})`);
      ws.on('message', (data) => void conn.receive(data.toString()));
      ws.on('close', () => {
        conn.closed();
        log(`[ocpp] ${identity} disconnected`);
      });
      ws.on('error', (e) => log(`[ocpp] ${identity} socket error`, e.message));
    });
  });

  const sweep = setInterval(() => csms.sweepStale(), 30_000);
  sweep.unref();
  const sims: SimulatedChargePoint[] = [];

  async function start(): Promise<number> {
    await new Promise<void>((r) => server.listen(o.port, r));
    const port = (server.address() as AddressInfo).port;
    if (!o.publicOcppUrl) {
      publicOcppUrl = `ws://localhost:${port}/ocpp`;
      apiCfg.publicOcppUrl = publicOcppUrl;
    }
    log(`AChargeX OCPP service on :${port}${o.staticDir ? ` (also serving web app from ${o.staticDir})` : ''}`);
    log(`  mode: ${o.demoMode ? 'DEMO' : 'LIVE'} · supabase: ${o.supabase ? 'on' : 'off'} · simulator: ${o.simulator ? 'on' : 'off'}`);
    log(`  chargers connect to: ${publicOcppUrl}/<identity>`);

    if (o.supabase) {
      await startSupabaseMirror(store, { url: o.supabase.url, serviceKey: o.supabase.serviceKey }).catch((e) =>
        console.error('[supabase] mirror failed to start:', (e as Error).message),
      );
    }

    if (o.simulator) {
      // The simulator connects over a real socket to this same server.
      let i = 0;
      for (const station of store.stations.values()) {
        for (const charger of station.chargers.filter((c) => c.isSimulated)) {
          const cons = station.connectors.filter((c) => c.chargerId === charger.id);
          const version: OcppVersion = i++ % 3 === 1 ? '2.0.1' : '1.6';
          sims.push(
            new SimulatedChargePoint({
              url: `ws://127.0.0.1:${port}/ocpp`,
              identity: charger.ocppIdentity,
              version,
              secret: SIM_SECRET,
              speed: o.simSpeed,
              meterIntervalMs: o.simMeterIntervalMs,
              model: charger.model,
              connectors: cons.map((c) => {
                const s = DEMO_INITIAL_STATUS[c.label] ?? 'Available';
                return { id: c.ocppConnectorId, maxKw: c.powerKw, status: s, occupiedByOther: s === 'Charging' };
              }),
            }),
          );
        }
      }
      sims.forEach((s, idx) => setTimeout(() => s.start(), 50 + idx * 40));
      log(`  simulator: ${sims.length} simulated charge points (SIM-*), speed x${o.simSpeed}`);
    }
    return port;
  }

  async function stop() {
    for (const s of sims) s.stop();
    clearInterval(sweep);
    for (const c of wss.clients) c.terminate();
    await new Promise<void>((r) => server.close(() => r()));
  }

  return { store, csms, server, start, stop };
}
