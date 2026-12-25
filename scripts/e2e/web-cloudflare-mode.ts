/**
 * Browser E2E: the built web app in Cloudflare mode (VITE_CHARGING_API_URL set).
 * The Worker API is mocked here (fake, checked per request); Node is unreachable.
 * Proves: routing to the Worker, Bearer token sent, no prices sent, honest offline
 * status, start → live → stop → receipt → history → wallet, and layouts at 5 widths.
 * Owner phase (VITE_OWNER_API_ON_WORKER=true): onboarding with an idempotency key and
 * no secrets in the request, submit for review, QR shown once then only as a hint,
 * reprint and revoke, password rotation shown once, and no owner call to Node.
 * Control phase (VITE_CONTROL_API_ON_WORKER=true): console reads from the Worker, a reset
 * shows pending until the (mocked) server reports the charger's answer, the frame log is
 * honestly absent, and no Control call goes to Node. The real-stack version of this flow
 * is scripts/e2e/control-integration.sh.
 */
import { chromium, type Page, type Route } from 'playwright';
// @ts-expect-error plain script without types
import { axeProblems } from '../axe.mjs';
import { mkdirSync } from 'node:fs';

const APP = process.env.APP_URL ?? 'http://localhost:4173';
const OUT = process.env.SHOTS ?? 'e2e-shots';
mkdirSync(OUT, { recursive: true });

const CF = 'https://cf.test';
const NODE = 'https://node.test';
const SB = 'https://abcdefghijklmnopqrst.supabase.co';
const USER = '11111111-2222-4333-8444-555555555555';
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const JWT = `${b64url({ alg: 'HS256' })}.${b64url({ sub: USER, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const OWNER = '22222222-3333-4444-8555-666666666666';
const ADMIN = '33333333-4444-4555-8666-777777777777';
const ADMIN_JWT = `${b64url({ alg: 'HS256' })}.${b64url({ sub: ADMIN, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
const OWNER_JWT = `${b64url({ alg: 'HS256' })}.${b64url({ sub: OWNER, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

const results: string[] = [];
const fail: string[] = [];
const check = (ok: boolean, what: string) => (ok ? results : fail).push(what);
/** Screenshot, and an accessibility scan of the same state. */
const shot = async (page: Page, name: string, fullPage = false) => {
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage });
  const problems: string[] = await axeProblems(page);
  check(problems.length === 0, `accessibility: ${name}${problems.map((x) => `\n      ${x}`).join('')}`);
};

const now = new Date().toISOString();
const testStation = {
  id: 'st-cf-test-001', name: 'CF test station', address: 'Test bench', city: 'Davao City', lat: 7.07, lng: 125.61,
  listingStatus: 'draft', openingHours: 'Open 24 hours', is24h: true, access: 'private', amenities: [], isDemo: true, testOnly: true,
  source: 'ocpp', updatedAt: now,
  chargers: [{ id: 'ch-cf-test-001', stationId: 'st-cf-test-001', ocppIdentity: 'CF-TEST-001', isSimulated: false, connected: true, commissioned: false }],
  connectors: [{ id: 'co-cf-test-001-1', chargerId: 'ch-cf-test-001', ocppConnectorId: 1, label: 'CF-TEST-001-1', type: 'Type2', current: 'AC', powerKw: 7.4, status: 'Available', statusUpdatedAt: now, tariffId: 'test-price' }],
  tariffs: [{ id: 'test-price', pricePerKwh: 20, label: 'DEMO test price' }],
};
const offlineStation = {
  ...testStation, id: 'st-real-1', name: 'Real station (charger offline)', listingStatus: 'approved', isDemo: false, testOnly: undefined, access: 'public',
  chargers: [{ ...testStation.chargers[0], id: 'ch-r1', stationId: 'st-real-1', ocppIdentity: 'CP-REAL-1', commissioned: true, connected: false }],
  connectors: [{ ...testStation.connectors[0], id: 'co-r1', chargerId: 'ch-r1', status: 'Offline', tariffId: 't-r1' }],
  tariffs: [{ id: 't-r1', pricePerKwh: 25 }],
};

// --- fake Worker state ---
const ctlPayment: any = {
  id: 'pay-ctl-0001-aaaa', userId: USER, sessionId: 'sess-ctl-1', provider: 'gcash', gateway: 'sandbox', state: 'captured', holdAmount: 200, capturedAmount: 48,
  idempotencyKey: 'idem-ctl-0001', isDemo: true, createdAt: now, updatedAt: now, refundable: 48,
  refunds: [{ id: 'rf-claiming', kind: 'unused_prepayment', amount: 11, state: 'processing', claimExpiresAt: now, createdAt: now }, { id: 'rf-failed-1', kind: 'refund', amount: 7, state: 'failed', error: 'gateway timeout', createdAt: now }, { id: 'rf-unused-1', kind: 'unused_prepayment', amount: 152, state: 'succeeded', createdAt: now }],
};
const ctlRefundBodies: any[] = [];
const terms = { commissionPercent: 10, feeBearer: 'owner', holdDays: 7, minPayout: 500, account: 'BPI 1234' };
const settlements: any = {
  payoutsEnabled: true, secondApprover: true,
  owners: [
    { ownerId: OWNER, name: 'Davao EV Hub', terms, available: 1250.5, pending: 320, payable: 1250.5, demoBalance: 43.2, unposted: 0 },
    { ownerId: ADMIN, name: 'New Owner Co', terms: null, available: 0, pending: 0, payable: 0, demoBalance: 0, unposted: 3 },
  ],
  payouts: [
    { id: '44444444-5555-4666-8777-888888888888', ownerId: OWNER, name: 'Davao EV Hub', amount: 900, state: 'draft', account: 'BPI 1234', createdAt: now, mine: false },
    { id: '44444444-5555-4666-8777-888888888889', ownerId: OWNER, name: 'Mine EV', amount: 700, state: 'draft', account: 'BPI 1234', createdAt: now, mine: true },
  ],
};
// Directory of stations not on AChargeX (0032). Made up for this test.
const DIR_ID = '99999999-9999-4999-8999-000000000001';
const dirStation = { id: DIR_ID, source: 'osm', externalId: 'test-1', name: 'Test Confirmed Hub', operator: 'Volt Test Co', address: '1 Sample Street', city: 'Davao City', lat: 7.0735, lng: 125.6131, state: 'active', is24h: true, operatingHours: '24/7', pricing: 'PHP 25 per kWh', verification: 'operator_verified', confidence: 100, sourceUpdatedAt: '2026-11-02', sourceUrl: 'https://www.openstreetmap.org/node/1', connectors: [{ type: 'CCS2', current: 'DC', powerKw: 120, quantity: 2 }, { type: 'Type2', current: 'AC', powerKw: 22 }] };
const dirAdmin = { ...dirStation, hidden: false, flags: [], duplicateState: 'none', updatedAt: '2026-12-20T00:00:00Z' };
const dirCopy = { ...dirAdmin, id: '99999999-9999-4999-8999-000000000002', externalId: 'test-2', name: 'Test Confirmed Hub (copy with a long name to wrap)', source: 'overture', operator: undefined, address: undefined, pricing: undefined, verification: 'source_listed', confidence: 40, connectors: [], flags: ['missing_operator', 'missing_address', 'missing_connectors'], duplicateState: 'suspected', duplicateOf: { id: DIR_ID, name: 'Test Confirmed Hub', onAchargex: false } };
const dirSources: any[] = [
  { id: 'doe-evindustry', name: 'EV Industry PH (Department of Energy)', url: 'https://evindustry.ph/evcs-locations', licenseStatus: 'unknown', syncStatus: 'never', stations: 0 },
  { id: 'osm', name: 'OpenStreetMap', license: 'ODbL 1.0', licenseStatus: 'permitted', licenseEvidence: 'Public licence: https://www.openstreetmap.org/copyright', attribution: '© OpenStreetMap contributors', lastSyncAt: '2026-12-20T00:00:00Z', syncStatus: 'partial', stations: 1 },
];
const dirReports: any[] = [{ id: '99999999-9999-4999-8999-0000000000aa', at: '2026-12-21T00:00:00Z', kind: 'suggestion', fields: { name: 'Test Suggested Place', lat: 8.48, lng: 124.65 }, message: 'Two chargers near the gate', status: 'pending' }];
const dirCalls: { path: string; body: any }[] = [];
const dirImport = { processed: 3, created: 1, updated: 1, unchanged: 0, rejected: 1, missing: 0, suspected: 1, withCoordinates: 2, errors: [{ row: 3, reason: 'no station name' }] };

const settlementCalls: { path: string; body: any }[] = [];
const line = (id: number, kind: string, amount: number, isDemo = false) => ({ id, kind, amount, isDemo, station: 'Owner live station', at: now, availableAt: now });
const earnings = {
  available: 1250.5, pending: 320, demoBalance: 43.2, terms,
  lines: [line(6, 'refund', -20), line(5, 'gateway_fee', -1.34), line(4, 'commission', -5), line(3, 'voucher', 10), line(2, 'charging', 50), line(1, 'charging', 48, true)],
  payouts: [{ id: 'po-1', ownerId: OWNER, amount: 900, state: 'paid', account: 'BPI 1234', reference: 'REF-0001', createdAt: now, paidAt: now }],
};
let session: any = null;
let vehicles: any[] = [];
const inbox: any = {
  email: true,
  items: [
    { id: 'n-2', event: 'charging_completed', data: { station: 'CF test station', costPhp: 30, demo: true }, status: 'sent', readAt: null, createdAt: now },
    { id: 'n-1', event: 'welcome', data: {}, status: 'queued', readAt: null, createdAt: now },
  ],
};
const inboxBodies: any[] = [];
let deletion: any = { status: 'none', blockers: [] };
let profile: any = { fullName: 'Test driver', mobile: null };
const profileBodies: any[] = [];
const deletionCompletes: string[] = [];
const deletionRequests: any[] = [{ id: '99999999-aaaa-4bbb-8ccc-dddddddddddd', email: 'leaving@example.test', name: 'Leaving Driver', requestedAt: now, reason: 'moving', blockers: [] }];
let payment: any = null;
const refundClaims: any[] = [
  { refundId: 'rf-claim-1', sessionId: 'sess-1', amount: 152, url: 'https://pay.test/claim/1', expiresAt: new Date(Date.now() + 2 * 86_400_000).toISOString(), isDemo: true },
  { refundId: 'rf-claim-2', sessionId: 'sess-other', amount: 20, url: 'https://pay.test/claim/2', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), isDemo: true },
];
const retryBodies: any[] = [];
let gets = 0;
const nodeHits: string[] = [];
const cfCalls: { method: string; path: string; auth: string | null; body?: any; at: number }[] = [];

async function cfRoute(route: Route) {
  const req = route.request();
  const url = new URL(req.url());
  const method = req.method();
  const auth = req.headers()['authorization'] ?? null;
  const body = req.postData() ? JSON.parse(req.postData()!) : undefined;
  cfCalls.push({ method, path: url.pathname + url.search, auth, body, at: Date.now() });
  const cors = { 'access-control-allow-origin': new URL(APP).origin, 'access-control-allow-headers': 'Authorization, Content-Type, X-Demo-Role, X-Demo-Token', 'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS' };
  const send = (status: number, data: unknown) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(data) });
  if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  const p = url.pathname;
  if (p === '/api/config') return send(200, { demoMode: false, supabaseConfigured: true, backend: 'cloudflare', ocppUrl: 'wss://cf.test/ocpp', demoOnLive: false, paymentProviders: [{ id: 'demo', name: 'DEMO payment (no real money)', short: 'DEMO', enabled: true, isDemo: true }] });
  if (p === '/api/stations' && method === 'GET' && url.searchParams.get('scope') !== 'mine') return send(200, [testStation, offlineStation]);
  if (p === '/api/directory' && method === 'GET') return send(200, { sources: [{ id: 'openchargemap', name: 'Open Charge Map', attribution: 'Open Charge Map contributors (CC BY 4.0)', url: 'https://creativecommons.org/licenses/by/4.0/', imported: false }, { id: 'osm', name: 'OpenStreetMap', attribution: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright', imported: false }, { id: 'overture', name: 'Overture Maps', attribution: 'Overture Maps Foundation', url: 'https://docs.overturemaps.org/attribution/', imported: false }], stations: [dirStation] });
  if (/^\/api\/stations\/[^/]+$/.test(p) && method === 'GET') return send(200, [testStation, offlineStation, ...ownerStations()].find((s) => p.endsWith(s.id)) ?? null);
  if (auth === `Bearer ${OWNER_JWT}`) return ownerRoute(p, method, url, body, send, () => route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: 'charger log' }));
  if (auth === `Bearer ${ADMIN_JWT}`) return controlRoute(p, method, url, body, send, () => route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: 'charger log' }));
  if (auth !== `Bearer ${JWT}`) return send(401, { error: 'Sign in to continue.', code: 'unauthenticated' });
  if (p === '/api/directory/reports' && method === 'POST') {
    dirCalls.push({ path: p, body });
    return send(200, { id: DIR_ID, status: 'pending' });
  }
  if (p === '/api/sessions' && method === 'POST') {
    payment = { id: 'pay-1', userId: USER, sessionId: 'sess-1', provider: 'demo', state: 'authorized', holdAmount: body.limitPhp, idempotencyKey: 'u:x', isDemo: true, createdAt: now, updatedAt: now };
    session = { id: 'sess-1', userId: USER, stationId: testStation.id, connectorId: body.connectorId, chargerIdentity: 'CF-TEST-001', state: 'starting', limitPhp: body.limitPhp, pricePerKwh: 20, paymentTransactionId: 'pay-1', energyWh: 0, powerW: 0, costPhp: 0, isSimulated: false, createdAt: now };
    return send(200, session);
  }
  const detail = () => ({ session, payment, station: { id: testStation.id, name: testStation.name, address: testStation.address, city: testStation.city }, connector: testStation.connectors[0] });
  if (p === '/api/sessions/sess-1' && method === 'GET') {
    gets++;
    if (session.state === 'starting' && gets >= 2) Object.assign(session, { state: 'charging', ocppTransactionId: '42', startedAt: now, energyWh: 1500, powerW: 7000, costPhp: 30 });
    else if (session.state === 'stopping') {
      Object.assign(session, { state: 'completed', stoppedAt: new Date().toISOString(), stopReason: 'Remote', energyWh: 1500, costPhp: 30 });
      Object.assign(payment, { state: 'captured', capturedAmount: 30 });
    }
    return send(200, detail());
  }
  if (p === '/api/sessions/sess-1/stop' && method === 'POST') {
    session.state = 'stopping';
    return send(200, session);
  }
  if (p === '/api/sessions' && method === 'GET') return send(200, session ? [{ ...session, isDemoPayment: true }] : []);
  if (p === '/api/refund-claims') return send(200, refundClaims);
  if (p === '/api/payments') return send(200, payment ? [payment] : []);
  if (p === '/api/profile' && method === 'GET') return send(200, profile);
  if (p === '/api/profile' && method === 'PATCH') {
    profileBodies.push(body);
    profile = { fullName: body.fullName, mobile: '+639171234567' };
    return send(200, profile);
  }
  if (p === '/api/account/deletion') {
    if (method === 'POST') deletion = { status: body.action === 'request' ? 'requested' : 'cancelled', requestedAt: now, blockers: ['active_session'] };
    return send(200, deletion);
  }
  if (p === '/api/notifications' && method === 'GET') return send(200, { ...inbox, unread: inbox.items.filter((n: any) => !n.readAt).length });
  if (p === '/api/notifications/read' && method === 'POST') {
    inboxBodies.push(body);
    for (const n of inbox.items) if (!body.ids || body.ids.includes(n.id)) n.readAt ??= now;
    return send(200, { marked: 1 });
  }
  if (p === '/api/notifications/preferences' && method === 'POST') {
    inboxBodies.push(body);
    inbox.email = body.email;
    return send(200, { email: body.email });
  }
  if (p === '/api/vehicles' && method === 'GET') return send(200, vehicles);
  if (p === '/api/vehicles' && method === 'POST') {
    const v = { id: `veh-${vehicles.length + 1}`, userId: USER, make: body.make, model: body.model, connectors: body.connectors, bodyType: body.bodyType, batteryKwh: body.batteryKwh ?? undefined, plate: body.plate || undefined, isSelected: vehicles.length === 0 };
    vehicles.push(v);
    return send(200, v);
  }
  const vm = p.match(/^\/api\/vehicles\/([^/]+)$/);
  if (vm && method === 'PATCH') return send(200, Object.assign(vehicles.find((v) => v.id === vm[1]), body));
  if (vm && method === 'DELETE') {
    vehicles = vehicles.filter((v) => v.id !== vm[1]);
    return send(200, { ok: true });
  }
  return send(404, { error: 'Not found.', code: 'not_found' });
}


// --- fake Worker: owner (Network) routes ---
const QR_TOKEN = 'QrTokenE2E0123456789abcd';
const QR_TOKEN_2 = 'QrTokenE2E2zyxwvutsrqpo';
let draft: any = null;
let qrLabels: any[] = [];
let qrCreates = 0;
const liveStation = {
  ...testStation, id: 'stn-e2e-live', name: 'Owner live station', listingStatus: 'approved', isDemo: false, testOnly: undefined, access: 'public', ownerId: OWNER,
  chargers: [{ id: 'chg-e2e-live', stationId: 'stn-e2e-live', ocppIdentity: 'AX-E2E0LIVE', isSimulated: false, connected: true, commissioned: true, ocppVersion: '1.6' }],
  connectors: [{ ...testStation.connectors[0], id: 'con-e2e-live-1', chargerId: 'chg-e2e-live', label: 'AX-E2E0LIVE-1', tariffId: 'trf-live' }],
  tariffs: [{ id: 'trf-live', pricePerKwh: 26 }],
};
const ownerStations = () => [liveStation, ...(draft ? [draft] : [])];
const card = (identity: string, password?: string) => ({ identity, url: `wss://cf.test/ocpp/${identity}`, password, supportedVersions: ['OCPP 1.6J'], security: 'Security Profile 1: HTTP Basic auth over TLS (username = charge point identity).' });

const ownerAvl: any[] = [];
let ownerAvlPolls = 0;
function ownerRoute(p: string, method: string, url: URL, body: any, send: (s: number, d: unknown) => Promise<void>) {
  if (p === '/api/stations/stn-e2e-live' && method === 'PATCH') {
    Object.assign(liveStation, { is24h: body.is24h, openingHours: body.is24h ? 'Open 24 hours' : body.openingHours });
    return send(200, liveStation);
  }
  if (p === '/api/stations/stn-e2e-live/chargers/chg-e2e-live/availability' && method === 'POST') {
    ownerAvl.push(body);
    return send(200, { id: 'oc-1', command: 'availability', status: 'pending', params: { connectorId: 0, type: body.type } });
  }
  if (p === '/api/owner/commands/oc-1') {
    ownerAvlPolls++;
    return send(200, ownerAvlPolls < 2 ? { id: 'oc-1', status: 'pending' } : { id: 'oc-1', status: 'Accepted', detail: { charger: 'Scheduled' } });
  }
  if (p === '/api/stations' && method === 'GET' && url.searchParams.get('scope') === 'mine') return send(200, ownerStations());
  if (p === '/api/owner/earnings') return send(200, earnings);
  if (p === '/api/network/sessions') return send(200, [{ id: 'ns-1', stationId: 'stn-e2e-live', connectorId: 'c1', chargerIdentity: '=CMD()', state: 'completed', limitPhp: 100, pricePerKwh: 20,
    energyWh: 2500, powerW: 0, costPhp: 50, createdAt: '2026-12-18T16:30:00Z', startedAt: '2026-12-18T16:30:00Z', stoppedAt: '2026-12-18T17:00:00Z', isSimulated: true }]);
  if (p === '/api/stations' && method === 'POST') {
    draft = {
      ...testStation, id: 'stn-e2e-draft', name: body.name, address: body.address, city: body.city, listingStatus: 'draft', isDemo: false, testOnly: undefined, ownerId: OWNER,
      chargers: [{ id: 'chg-e2e-1', stationId: 'stn-e2e-draft', ocppIdentity: 'AX-E2E00001', isSimulated: false, connected: false, commissioned: false }],
      connectors: [{ ...testStation.connectors[0], id: 'con-e2e-1', chargerId: 'chg-e2e-1', label: 'AX-E2E00001-1', status: 'Unknown', tariffId: 'trf-e2e' }],
      tariffs: [{ id: 'trf-e2e', pricePerKwh: body.chargers?.[0]?.connectors?.[0]?.pricePerKwh ?? 28 }],
    };
    return send(200, { station: draft, credentials: [{ chargerId: 'chg-e2e-1', ...card('AX-E2E00001', 'E2eOnceOnlyPassw0rd_') }], replayed: false });
  }
  if (p === '/api/stations/stn-e2e-draft/status' && method === 'POST') {
    draft.listingStatus = body.to;
    return send(200, draft);
  }
  const conn = p.match(/^\/api\/stations\/[^/]+\/chargers\/([^/]+)\/connection$/);
  if (conn) {
    const ch = ownerStations().flatMap((s: any) => s.chargers).find((c: any) => c.id === conn[1]);
    return send(200, { ...card(ch.ocppIdentity), hasPassword: true, commissioned: ch.commissioned, live: { connected: ch.connected, bootedThisConnection: ch.connected, connectors: {} } });
  }
  if (/^\/api\/stations\/[^/]+\/chargers\/[^/]+\/rotate-password$/.test(p) && method === 'POST') return send(200, { chargerId: 'chg-e2e-live', ...card('AX-E2E0LIVE', 'E2eRotatedPassw0rd_x'), disconnected: 1 });
  if (p === '/api/stations/stn-e2e-live/qr' && method === 'GET') return send(200, qrLabels.map(({ token: _t, ...l }) => l));
  if (p === '/api/stations/stn-e2e-live/qr' && method === 'POST') {
    const active = qrLabels.find((l) => l.connectorId === body.connectorId && !l.revokedAt);
    if (active && !body.forceNew) return send(200, { ...active, token: undefined, reused: true });
    if (active) active.revokedAt = now;
    const token = qrCreates++ === 0 ? QR_TOKEN : QR_TOKEN_2;
    const label = { id: `0f0e0d0c-0b0a-4908-8706-05040302010${qrCreates}`, hint: token.slice(0, 4), stationId: 'stn-e2e-live', connectorId: body.connectorId ?? null, createdAt: now, state: 'active', token };
    qrLabels.push(label);
    return send(200, { ...label, reused: false });
  }
  const rev = p.match(/^\/api\/qr\/([^/]+)\/revoke$/);
  if (rev && method === 'POST') {
    const l = qrLabels.find((x) => x.id === decodeURIComponent(rev[1]));
    if (!l) return send(404, { error: 'QR label not found.', code: 'not_found' });
    l.revokedAt = now;
    l.state = 'revoked';
    const { token: _t, ...out } = l;
    return send(200, out);
  }
  return send(404, { error: 'Not found.', code: 'not_found' });
}

// --- fake Worker: operator console (Control) routes ---
const CTL_ID = 'AX-E2ECTL01';
let ctlCommand: any = null;
let ctlPolls = 0;
let ctlDiag: any;
let alertLevel = 'critical';
const ctlCommands: any[] = [];
const roleBodies: any[] = [];
const people: any[] = [
  { id: ADMIN, email: 'root@example.test', name: 'Root', role: 'super_admin', you: true, confirmed: true },
  { id: '77777777-0000-4000-8000-000000000001', email: 'operator@example.test', name: null, role: 'operator', you: false, confirmed: true },
  { id: '77777777-0000-4000-8000-000000000002', email: 'new.colleague.with.a.long.address@example.test', name: 'New Colleague', role: 'driver', you: false, confirmed: true },
];
const ctlCharger = { id: 'chg-ctl', stationId: 'stn-e2e-live', ocppIdentity: CTL_ID, vendor: 'E2E', model: 'Scripted-1', ocppVersion: '1.6', isSimulated: false, connected: true, commissioned: true };
function controlRoute(p: string, method: string, url: URL, body: any, send: (s: number, d: unknown) => Promise<void>, file: () => Promise<void>) {
  if (p === '/api/control/directory' && method === 'GET') return send(200, { sources: dirSources, counts: { total: 2, published: 2, withCoordinates: 2, verified: 1, duplicates: 1, pendingReports: 1 }, flags: { missing_operator: 1, missing_address: 1, missing_connectors: 1 }, reports: dirReports,
    logs: [{ id: 'l1', at: '2026-12-20T00:00:00Z', source: 'osm', origin: 'osm.csv', ...dirImport, errors: dirImport.errors }] });
  if (p === '/api/control/directory/stations' && method === 'GET') {
    const rows = [dirAdmin, dirCopy].filter((x) => (!url.searchParams.get('q') || x.name.toLowerCase().includes(url.searchParams.get('q')!.toLowerCase())) && (url.searchParams.get('flag') !== 'duplicate' || x.duplicateState === 'suspected'));
    return send(200, { total: rows.length, rows });
  }
  if (p.startsWith('/api/control/directory/')) {
    dirCalls.push({ path: p, body });
    if (p.endsWith('/import')) return send(200, { ...dirImport, dryRun: body.dryRun });
    if (p.includes('/reports/')) dirReports[0].status = body.approve ? 'approved' : 'rejected';
    return send(200, { id: DIR_ID });
  }
  if (p === '/api/control/account-deletions') return send(200, deletionRequests);
  if (p === '/api/control/notifications') return send(200, { counts: { sent: 4, failed: 1 }, oldestQueuedAt: null, recentFailures: [{ id: 'f1', event: 'welcome', attempts: 6, error: 'resend HTTP 422', emailDomain: 'example.ph', createdAt: now }] });
  const dm = p.match(/^\/api\/control\/account-deletions\/([^/]+)\/complete$/);
  if (dm && method === 'POST') {
    deletionCompletes.push(dm[1]);
    deletionRequests.length = 0;
    return send(200, { id: dm[1], status: 'completed' });
  }
  if (p === '/api/control/vouchers') return send(200, []);
  if (p === '/api/control/overview') return send(200, { stations: { total: 1, approved: 1, pending: 0 }, chargers: { total: 1, online: 1, simulated: 0 }, connectors: { available: 1, charging: 0, faulted: 0, offline: 0 }, sessions: { active: 0, completed: 0, energyKwh: 0 }, alerts: 0, unregistered: [{ identity: 'CP-TYPO-1', firstSeen: new Date(Date.now() - 7200_000).toISOString(), lastSeen: new Date(Date.now() - 60_000).toISOString(), connected: false }] });
  if (p === '/api/control/alerts' || p === '/api/control/sessions') return send(200, []);
  if (p === '/api/control/settlements') return send(200, settlements);
  if (p.startsWith('/api/control/owners/') || p.startsWith('/api/control/payouts')) {
    settlementCalls.push({ path: p, body });
    if (p.startsWith('/api/control/payouts/')) settlements.payouts[0].state = body.action === 'approve' ? 'approved' : 'paid';
    return send(200, { ok: true });
  }
  if (p === '/api/control/payments' && method === 'GET') return send(200, [ctlPayment]);
  if (p === '/api/control/reconciliation') {
    return send(200, [
      { kind: 'settlement_retrying', paymentId: 'pay-retry-0001', gateway: 'sandbox', settlePhp: 30, attempts: 2, error: 'gateway timeout', isDemo: true, at: now },
      { kind: 'paid_after_failure', paymentId: 'pay-late-0002', gateway: 'sandbox', note: 'paid after the session failed; return in full', isDemo: true, at: now },
      { kind: 'refunds_exceed_capture', paymentId: 'pay-over-0003', gateway: 'sandbox', capturedPhp: 150, amountPhp: 160, isDemo: true, at: now },
      { kind: 'demo_on_live_charger', sessionId: 'ses-demo-0004', paymentId: 'pay-demo-0004', chargerIdentity: 'CP-LIVE-DEMO', costPhp: 50, isDemo: true, at: now },
    ]);
  }
  if (p === '/api/control/refunds/rf-failed-1/retry' && method === 'POST') {
    retryBodies.push(body);
    ctlPayment.refunds.find((x: any) => x.id === 'rf-failed-1').state = 'processing';
    return send(200, { state: 'requested' });
  }
  if (p === `/api/control/payments/${ctlPayment.id}/refund` && method === 'POST') {
    const b = body ?? {};
    ctlRefundBodies.push(b);
    ctlPayment.refundable = Math.round((ctlPayment.refundable - b.amount) * 100) / 100;
    ctlPayment.refunds = [...ctlPayment.refunds, { id: 'rf-admin-1', kind: 'refund', amount: b.amount, state: 'requested', reason: b.reason, createdAt: now }];
    return send(200, { created: true, refundId: 'rf-admin-1', state: 'requested', amount: b.amount, paymentState: 'captured' });
  }
  if (p === '/api/control/chargers') return send(200, [{ ...ctlCharger, live: { connected: true, version: '1.6' }, station: { id: 'stn-e2e-live', name: 'Owner live station', city: 'Davao City', listingStatus: 'approved' }, connectors: [] }]);
  if (p === `/api/control/chargers/${CTL_ID}` && method === 'GET') {
    return send(200, {
      charger: ctlCharger,
      live: { connected: true, version: '1.6', since: now, bootedThisConnection: true },
      station: { id: 'stn-e2e-live', name: 'Owner live station', city: 'Davao City', listingStatus: 'approved' },
      connectors: [{ id: 'con-ctl-1', chargerId: 'chg-ctl', ocppConnectorId: 1, type: 'Type2', current: 'AC', powerKw: 22, status: 'Available', statusUpdatedAt: now }],
      sessions: [{ id: 'aaaaaaaa-0000-4000-8000-000000000034', userId: USER, stationId: 'stn-e2e-live', connectorId: 'con-ctl-1', chargerIdentity: CTL_ID, state: 'starting', startMode: 'card', limitPhp: 300, pricePerKwh: 20, energyWh: 0, powerW: 0, costPhp: 0, isSimulated: false, createdAt: now }],
      diagnostics: ctlDiag,
      commands: ctlCommand ? [ctlCommand] : [],
      log: [
        { id: 'l1', at: now, chargerIdentity: CTL_ID, direction: 'in', frame: '[2,"b1","BootNotification",{"chargePointVendor":"V","chargePointModel":"M"}]' },
        { id: 'l2', at: now, chargerIdentity: CTL_ID, direction: 'out', frame: '[3,"b1",{"status":"Accepted"}]' },
      ],
    });
  }
  if (p === `/api/control/chargers/${CTL_ID}/diagnostics`) return file();
  if (p === '/api/control/alert-email') {
    if (method === 'POST') alertLevel = body.level;
    return send(200, { level: alertLevel, emailOff: false, sending: false });
  }
  if (p === '/api/control/users') {
    const q = url.searchParams.get('q') ?? '';
    return send(200, people.filter((x) => (q ? x.email.includes(q) : x.role !== 'driver')));
  }
  if (/^\/api\/control\/users\/[^/]+\/role$/.test(p)) {
    roleBodies.push(body);
    const who = people.find((x) => p.includes(x.id))!;
    who.role = body.role;
    return send(200, { id: who.id, role: who.role });
  }
  if (p === `/api/control/chargers/${CTL_ID}/commands` && method === 'POST') {
    ctlCommands.push(body);
    if (body.command === 'diagnostics') ctlDiag = { state: 'received', requestedAt: now, receivedAt: now, fileName: 'charger-log-with-a-rather-long-name-2026-12-25.tar.gz', size: 250_000 };
    ctlPolls = 0;
    ctlCommand = { id: `0c0c0c0c-0000-4000-8000-00000000000${ctlCommands.length}`, chargerIdentity: CTL_ID, command: body.command, status: 'pending', issuedAt: new Date().toISOString() };
    return send(200, ctlCommand);
  }
  if (p === `/api/control/commands/${ctlCommand?.id}` && method === 'GET') {
    // The charger "answers" on the third poll; until then the server says pending.
    if (++ctlPolls >= 3) Object.assign(ctlCommand, { status: 'Accepted', completedAt: new Date().toISOString() });
    return send(200, ctlCommand);
  }
  return send(404, { error: 'Not found.', code: 'not_found' });
}

// --- scripted Supabase Realtime socket (phoenix vsn 2.0.0 JSON arrays), per page ---
type Rt = { joined: boolean; tables: string[]; token?: string; push: (table: string, record: Record<string, unknown>) => void };
const realtime = new Map<Page, Rt>();
async function scriptRealtime(page: Page) {
  const rt: Rt = { joined: false, tables: [], push: () => undefined };
  realtime.set(page, rt);
  await page.routeWebSocket(/\/realtime\/v1\/websocket/, (ws) => {
    let topic = '';
    let ids: number[] = [];
    ws.onMessage((raw) => {
      const [joinRef, ref, t, event, payload] = JSON.parse(String(raw));
      if (event === 'heartbeat') return ws.send(JSON.stringify([null, ref, 'phoenix', 'phx_reply', { status: 'ok', response: {} }]));
      if (event === 'phx_join') {
        topic = t;
        const filters = (payload.config?.postgres_changes ?? []) as { table: string }[];
        ids = filters.map((_, i) => 100 + i);
        rt.tables = filters.map((f) => f.table);
        rt.token = payload.access_token;
        rt.joined = true;
        ws.send(JSON.stringify([joinRef, ref, t, 'phx_reply', { status: 'ok', response: { postgres_changes: filters.map((f, i) => ({ ...f, id: ids[i] })) } }]));
      }
    });
    rt.push = (table, record) => {
      const id = ids[rt.tables.indexOf(table)];
      const columns = Object.keys(record).map((name) => ({ name, type: 'text' }));
      ws.send(JSON.stringify([null, null, topic, 'postgres_changes', { ids: [id], data: { schema: 'public', table, commit_timestamp: new Date().toISOString(), type: 'UPDATE', columns, record, old_record: {}, errors: null } }]));
    };
  });
}

async function setup(page: Page, as: 'driver' | 'owner' | 'admin' | 'super_admin' = 'driver') {
  await scriptRealtime(page);
  await page.route(`${CF}/**`, cfRoute);
  await page.route(`${NODE}/**`, (r) => {
    nodeHits.push(new URL(r.request().url()).pathname);
    return r.abort('connectionrefused');
  });
  await page.route(`${SB}/**`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await page.addInitScript(([jwt, user, role]) => {
    localStorage.setItem('ax.onboarded', '1');
    localStorage.setItem('sb-abcdefghijklmnopqrst-auth-token', JSON.stringify({
      access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r',
      user: { id: user, aud: 'authenticated', role: 'authenticated', email: `${role}@example.test`, app_metadata: { role }, user_metadata: { full_name: `Test ${role}` } },
    }));
  }, as === 'owner' ? [OWNER_JWT, OWNER, 'owner'] : as === 'admin' || as === 'super_admin' ? [ADMIN_JWT, ADMIN, as] : [JWT, USER, 'driver']);
}

/** Sign-up for a known address, an unconfirmed sign-in, a reset link and a password change, against a fake Supabase Auth. */
async function authPhase(ctx: Awaited<ReturnType<Awaited<ReturnType<typeof chromium.launch>>['newContext']>>) {
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const user = { id: USER, aud: 'authenticated', role: 'authenticated', email: 'driver@example.test', app_metadata: { role: 'driver' }, user_metadata: { full_name: 'Test driver' } };
  let password = 'old-password-1';
  let confirmed = false;
  const calls: { method: string; path: string; body: any }[] = [];
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  await scriptRealtime(page);
  await page.route(`${CF}/**`, cfRoute);
  await page.route(`${NODE}/**`, (r) => r.abort('connectionrefused'));
  await page.route(`${SB}/**`, (r) => {
    const req = r.request();
    const url = new URL(req.url());
    const send = (status: number, body: unknown) => r.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const body = req.postData() ? JSON.parse(req.postData()!) : undefined;
    calls.push({ method: req.method(), path: url.pathname + url.search, body });
    if (url.pathname.endsWith('/token')) {
      if (body.password !== password) return send(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      if (!confirmed) return send(400, { code: 400, error_code: 'email_not_confirmed', msg: 'Email not confirmed' });
      return send(200, { access_token: JWT, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'r', user });
    }
    if (url.pathname.endsWith('/user') && req.method() === 'PUT') password = body.password;
    if (url.pathname.endsWith('/user')) return send(200, user);
    if (url.pathname.endsWith('/signup')) return send(200, { ...user, identities: [] }); // what Supabase answers for a known address
    return send(200, {});
  });
  const called = (path: string) => calls.filter((c) => c.path.startsWith(`/auth/v1/${path}`));

  await page.goto(`${APP}/signup`);
  await page.getByLabel('Full name').fill('Test driver');
  await page.getByLabel('Email').fill('driver@example.test');
  await page.getByLabel('Password').fill('some-password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByText(/If this address already has an account/).waitFor({ timeout: 10000 });
  check(await page.getByRole('link', { name: 'Reset password' }).isVisible(), 'sign-up says why no email may come and offers a password reset');
  await page.getByRole('button', { name: 'Send the email again' }).click();
  await page.getByRole('button', { name: /Requested/ }).waitFor({ timeout: 5000 });
  check(called('resend')[0]?.body.type === 'signup' && called('resend')[0].body.email === 'driver@example.test', 'the confirmation email can be requested again');
  await shot(page, 'signup-sent-390', true);

  await page.goto(`${APP}/signin`);
  await page.getByLabel('Email').fill('driver@example.test');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByText(/Confirm your email first/).waitFor({ timeout: 5000 });
  check(await page.getByRole('button', { name: 'Send the email again' }).isVisible(), 'an unconfirmed account is told to confirm, and can ask for the email');
  confirmed = true;

  await page.goto(`${APP}/new-password`);
  await page.getByText("This link doesn't work").waitFor({ timeout: 10000 });
  check((await page.getByLabel('New password', { exact: true }).count()) === 0, 'no password form without a session');
  await page.getByRole('link', { name: 'Send a new link' }).click();
  await page.getByLabel('Email').fill('driver@example.test');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await page.getByText('Link sent').waitFor({ timeout: 5000 });
  check(called('recover')[0]?.path.includes(encodeURIComponent(`${APP}/new-password`)), 'the reset link opens the new-password page');

  // Supabase opens its Site URL when the address is not on its list: the root page must lead to the form as well.
  await page.goto(`${APP}/#access_token=${JWT}&expires_in=3600&refresh_token=r&token_type=bearer&type=recovery`);
  await page.waitForURL(/\/new-password$/, { timeout: 10000 });
  check((await page.getByLabel('Current password').count()) === 0, 'a reset link leads to the form and does not ask for the old password');
  await page.getByLabel('New password', { exact: true }).fill('new-password-2');
  await page.getByLabel('New password again').fill('different');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await page.getByText('The two new passwords are not the same.').waitFor({ timeout: 5000 });
  check(password === 'old-password-1', 'two different passwords are not sent');
  await shot(page, 'new-password-390', true);
  await page.getByLabel('New password again').fill('new-password-2');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await page.getByText('Password changed').waitFor({ timeout: 5000 });
  check(password === 'new-password-2' && called('logout').some((c) => c.path.includes('scope=others')), 'the new password is saved and other devices are signed out');

  await page.getByRole('link', { name: 'Go to your account' }).click();
  await page.getByRole('link', { name: 'Change password' }).click();
  await page.getByLabel('Current password').fill('wrong');
  await page.getByLabel('New password', { exact: true }).fill('new-password-3');
  await page.getByLabel('New password again').fill('new-password-3');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await page.getByText('Your current password is not correct.').waitFor({ timeout: 5000 });
  check(password === 'new-password-2', 'from Account, a wrong current password changes nothing');
  await page.getByLabel('Current password').fill('new-password-2');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await page.getByText('Password changed').waitFor({ timeout: 5000 });
  check(password === 'new-password-3', 'from Account, the password changes with the right current password');
  check(errors.length === 0, `no page errors in the sign-in phase ${errors.join(' | ')}`);
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await setup(page);

  await page.goto(`${APP}/station/st-cf-test-001?connector=co-cf-test-001-1`);
  await page.getByText('CF test station').first().waitFor({ timeout: 15000 });
  check(true, 'test station rendered from the Worker list');
  check(cfCalls.some((c) => c.path === '/api/stations' && c.auth === `Bearer ${JWT}`), 'station list requested from the Worker with the customer token');
  check(await page.getByText(/DEMO/i).first().isVisible(), 'DEMO label visible on the test station');

  // start
  await page.getByRole('button', { name: /Charge on/ }).click();
  await page.waitForURL(/\/charge\//, { timeout: 10000 });
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: /start|pay|authorize|hold/i }).last().click();
  await page.waitForURL(/\/session\/sess-1/, { timeout: 10000 });
  const post = cfCalls.find((c) => c.method === 'POST' && c.path === '/api/sessions');
  check(!!post && post.auth === `Bearer ${JWT}`, 'POST /api/sessions went to the Worker with the Bearer token');
  check(!!post && post.body.provider === 'demo' && typeof post.body.idempotencyKey === 'string' && !('pricePerKwh' in post.body) && !('costPhp' in post.body), 'start body: connector, limit, provider, idempotency key only (no price/total)');

  await page.getByText('CONNECTING TO CHARGER').waitFor({ timeout: 10000 });
  check(true, 'live page shows CONNECTING while starting');
  await page.getByText('CHARGING IN PROGRESS').waitFor({ timeout: 15000 });
  check(true, 'live page switched to CHARGING after the server reported StartTransaction');

  // Realtime (migration 0010): a change to this session reloads it at once; others do not.
  const rt = realtime.get(page)!;
  for (let i = 0; i < 50 && !rt.joined; i++) await page.waitForTimeout(100);
  check(rt.joined && rt.token === JWT, 'Realtime channel joined with the driver token (no Node event stream)');
  check(['stations', 'chargers', 'connectors', 'charging_sessions', 'payment_transactions', 'alerts'].every((t) => rt.tables.includes(t)), `subscribed to the published tables (${rt.tables.join(', ')})`);
  const sessionGets = () => cfCalls.filter((c) => c.method === 'GET' && c.path === '/api/sessions/sess-1');
  const afterPoll = async () => {
    const n = sessionGets().length;
    for (let i = 0; i < 80 && sessionGets().length === n; i++) await page.waitForTimeout(100);
    await page.waitForTimeout(200); // the next 5 s fallback poll is now ~4.8 s away
  };
  await afterPoll();
  let pushedAt = Date.now();
  rt.push('charging_sessions', { id: 'sess-other', user_id: USER, station_id: 'st-other' });
  await page.waitForTimeout(1200);
  check(!sessionGets().some((c) => c.at >= pushedAt), 'a change to another session does not reload this one');
  await afterPoll();
  Object.assign(session, { energyWh: 2500, powerW: 7200, costPhp: 50 });
  pushedAt = Date.now();
  rt.push('charging_sessions', { id: 'sess-1', user_id: USER, station_id: testStation.id });
  await page.getByText('2.50', { exact: false }).first().waitFor({ timeout: 1500 });
  const reloadAt = sessionGets().find((c) => c.at >= pushedAt)?.at;
  check(!!reloadAt && reloadAt - pushedAt < 1000, `the session change reloaded the live page from the Worker within ${reloadAt ? reloadAt - pushedAt : '?'} ms (meter value shown: 2.50 kWh)`);
  Object.assign(session, { energyWh: 1500, powerW: 7000, costPhp: 30 });
  await shot(page, `live-390`, true);

  // stop
  await page.getByRole('button', { name: 'Stop charging' }).first().click();
  await page.getByRole('button', { name: 'Stop charging' }).last().click();
  check(cfCalls.some((c) => c.method === 'POST' && c.path === '/api/sessions/sess-1/stop' && c.auth === `Bearer ${JWT}`), 'stop sent to the Worker with the Bearer token');
  await page.getByText('Charging complete').waitFor({ timeout: 20000 });
  check(await page.getByText('DEMO RECEIPT · NO REAL PAYMENT WAS MADE').isVisible(), 'receipt is labelled DEMO, no real payment');
  const receiptText = await page.textContent('body');
  check(/1\.5/.test(receiptText ?? '') && /30\.00/.test(receiptText ?? ''), 'receipt shows 1.5 kWh and ₱30.00 from the server');
  const claim = page.getByRole('link', { name: 'Claim refund' });
  await claim.first().waitFor({ timeout: 5000 });
  check((await claim.count()) === 1 && (await claim.getAttribute('href')) === 'https://pay.test/claim/1' && /noopener/.test((await claim.getAttribute('rel')) ?? ''), 'the receipt offers only its own refund claim, opened safely');
  await shot(page, `receipt-390`, true);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download' }).click()]);
  const dlText = await new Promise<string>((res, rej) => {
    dl.createReadStream().then((st) => {
      const parts: Buffer[] = [];
      st.on('data', (c: Buffer) => parts.push(c));
      st.on('end', () => res(Buffer.concat(parts).toString('utf8')));
      st.on('error', rej);
    }, rej);
  });
  check(/^achargex-receipt-\d{4}-\d{2}-\d{2}-sess-1-DEMO\.txt$/.test(dl.suggestedFilename()), `receipt downloads as a DEMO-marked file (${dl.suggestedFilename()})`);
  check(dlText.startsWith('DEMO RECEIPT · NO REAL PAYMENT WAS MADE') && /Total charged\s+₱30\.00/.test(dlText) && /Energy\s+1\.50 kWh/.test(dlText), 'downloaded receipt has the DEMO line and the server totals');

  await page.goto(`${APP}/sessions`);
  await page.getByText(/30\.00/).first().waitFor({ timeout: 10000 });
  check(true, 'session history lists the completed session');
  check(await page.getByText('DEMO').first().isVisible(), 'history marks the DEMO-paid session');
  await page.goto(`${APP}/wallet`);
  await page.getByText('Transactions').waitFor({ timeout: 10000 });
  await page.waitForTimeout(1500);
  await page.getByRole('link', { name: 'Claim refund' }).first().waitFor({ timeout: 5000 });
  check((await page.getByRole('link', { name: 'Claim refund' }).count()) === 2, 'the wallet lists every refund to claim');
  await shot(page, `wallet-390`, true);
  const wallet = (await page.textContent('main')) ?? '';
  check(/30\.00/.test(wallet) && !/Hold active/.test(wallet), 'wallet shows the captured ₱30.00, no active hold');

  // garage on the Worker (migration 0011)
  await page.goto(`${APP}/garage`);
  await page.getByRole('button', { name: 'Add your first vehicle' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add vehicle' }).click();
  await page.getByRole('button', { name: /^Select / }).first().waitFor({ timeout: 10000 }).catch(() => undefined);
  await page.getByText('All vehicles').waitFor({ timeout: 10000 });
  const add = cfCalls.find((c) => c.method === 'POST' && c.path === '/api/vehicles');
  check(!!add && add.auth === `Bearer ${JWT}` && !('userId' in add.body) && Array.isArray(add.body.connectors), 'add vehicle sent to the Worker with the driver token and no user id');
  check(cfCalls.filter((c) => c.method === 'GET' && c.path === '/api/vehicles').length >= 2, 'garage reloaded from the Worker after adding');
  await page.getByRole('button', { name: /^Edit / }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Make', { exact: true }).selectOption('Nissan');
  await sheet.getByLabel('Plate number').fill('nab 1234');
  await sheet.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('NAB 1234').first().waitFor({ timeout: 10000 });
  const changed = cfCalls.find((c) => c.method === 'PATCH' && c.path === '/api/vehicles/veh-1')?.body;
  check(changed?.make === 'Nissan' && changed.model === 'Leaf' && changed.plate === 'NAB 1234' && changed.batteryKwh === 40 && changed.connectors.includes('CHAdeMO'), 'changing the car sends its make, model, battery, connectors and plate number');
  await shot(page, 'garage-390', true);
  await page.goto(`${APP}/account`);
  await page.getByText('Nissan Leaf').waitFor({ timeout: 10000 });
  check(await page.getByText('NAB 1234').isVisible(), 'account shows the car and its plate number');
  await page.getByRole('button', { name: 'Change car or plate' }).click();
  await sheet.getByLabel('Make', { exact: true }).selectOption('Other car');
  await sheet.getByRole('button', { name: 'Save changes' }).click();
  check(await sheet.getByText('Enter the make and model of your car.').isVisible(), 'a car that is not in the list needs a make and model');
  await sheet.getByLabel('Car make').fill('BYD');
  await sheet.getByLabel('Car model').fill('Sealion 7');
  await sheet.getByLabel('Body type').selectOption('suv');
  await shot(page, 'account-car-390');
  await sheet.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('BYD Sealion 7').waitFor({ timeout: 10000 });
  check(vehicles[0].batteryKwh === null && vehicles[0].bodyType === 'suv', 'a car that is not in the list is saved, without the old battery size');
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(200);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `account has no sideways scroll at ${width}`);
    await shot(page, `account-${width}`, true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${APP}/garage`);
  await page.getByRole('button', { name: /^Remove / }).first().click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByText('No vehicles yet').waitFor({ timeout: 10000 });
  check(cfCalls.some((c) => c.method === 'DELETE' && c.path === '/api/vehicles/veh-1' && c.auth === `Bearer ${JWT}`), 'remove vehicle sent to the Worker');

  // notification inbox (migration 0017)
  await page.goto(`${APP}/account`);
  await page.getByText('Charging complete at CF test station · ₱30.00').waitFor({ timeout: 10000 });
  check(await page.getByText('2 new').isVisible(), 'inbox shows the unread count from the Worker');
  check(await page.getByText(/Emailed · DEMO/).isVisible() && await page.getByText(/Email pending/).isVisible(), 'delivery shown honestly: Emailed only when sent, DEMO marked');
  await page.getByRole('button', { name: 'Mark "Welcome to AChargeX" as read' }).click();
  await page.getByText('1 new').waitFor({ timeout: 5000 });
  check(JSON.stringify(inboxBodies.at(-1)) === JSON.stringify({ ids: ['n-1'] }), 'mark one read sends only that id');
  await page.getByRole('checkbox', { name: /Email me about charging/ }).uncheck();
  await page.waitForTimeout(500);
  check(inboxBodies.at(-1)?.email === false && !(await page.getByRole('checkbox', { name: /Email me about charging/ }).isChecked()), 'email preference sent to the Worker and shown off after reload');
  check(cfCalls.filter((c) => c.path.startsWith('/api/notifications')).every((c) => c.auth === `Bearer ${JWT}`), 'every inbox call carries the user token');
  check(!nodeHits.some((p) => p.startsWith('/api/notifications')), 'inbox never called the Node service');

  // profile (migration 0020)
  await page.getByRole('button', { name: 'Edit profile' }).click();
  await page.getByLabel('Mobile number').fill('12345');
  await page.getByRole('button', { name: 'Save' }).click();
  check(profileBodies.length === 0 && await page.getByText(/Enter a Philippine mobile number/).isVisible(), 'invalid mobile refused in the browser, nothing sent');
  await page.getByLabel('Mobile number').fill('0917 123 4567');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('+63 917 123 4567').waitFor({ timeout: 5000 });
  check(profileBodies.length === 1 && profileBodies[0].mobile === '0917 123 4567' && !('role' in profileBodies[0]), 'profile saved through the Worker (no role field), shown in +63 format');

  // account deletion request (migration 0018)
  await page.getByRole('button', { name: 'Request account deletion' }).click();
  await page.getByRole('button', { name: 'Request deletion' }).click();
  await page.getByText('Deletion requested').waitFor({ timeout: 5000 });
  check(await page.getByText(/finish your active charging session/).isVisible(), 'deletion request shows what still blocks it');
  check(cfCalls.some((c) => c.method === 'POST' && c.path === '/api/account/deletion' && c.body.action === 'request' && c.auth === `Bearer ${JWT}`), 'deletion request sent to the Worker with the user token');

  // draft legal pages (direct load = SPA refresh) and the sign-up link
  await page.goto(`${APP}/privacy`);
  await page.getByRole('heading', { name: 'Privacy notice' }).waitFor({ timeout: 10000 });
  check(await page.getByText('Draft — pending legal review').isVisible(), 'privacy notice loads directly and shows the not-in-force banner');
  await page.getByRole('link', { name: 'terms of use' }).click();
  await page.getByRole('heading', { name: 'Terms of use' }).waitFor({ timeout: 10000 });
  check(await page.getByText('Draft — pending legal review').isVisible(), 'terms page reachable from the privacy notice, banner shown');

  // stations from open data on the same map and list, never startable
  for (const [path, width] of [['/find?q=vinfast', 320], ['/find', 390], ['/find?view=list', 390], ['/find', 768], ['/find', 1440]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${APP}${path}`);
    const list = path.includes('list') || width >= 768;
    // The built-in stations show at once; ours follow when the Worker answers.
    if (list) await page.getByText(/ stations, 2 on AChargeX/).waitFor({ timeout: 10000 });
    else await page.locator('.ax-pin').first().waitFor({ timeout: 10000 });
    if (list) check(await page.getByText(/ stations, 2 on AChargeX/).isVisible() && (await page.locator('article a[href*="/station/"]').count()) === 0, `one list with both kinds, and no way to start at an outside station (${path} ${width})`);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll at ${path} ${width}`);
    if (width === 390 && !list) {
      await page.goto(`${APP}/find?q=mg+electric`);
      await page.getByAltText(/not on AChargeX/).or(page.getByTitle(/not on AChargeX/)).first().click();
      await page.getByRole('article').waitFor({ timeout: 5000 });
      check(await page.getByRole('link', { name: 'Directions' }).isVisible() && (await page.getByRole('link', { name: /OpenStreetMap, updated 2026/ }).count()) === 1, 'tapping an outside pin shows its source and directions');
    }
    await page.waitForTimeout(500);
    await shot(page, `ext-${path.includes('list') ? 'list' : 'map'}-${width}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // open data: hundreds of stations, 40 at a time in the list
  await page.goto(`${APP}/find?view=list`);
  await page.getByRole('link', { name: 'Open Charge Map contributors (CC BY 4.0)' }).waitFor({ timeout: 10000 });
  const before = await page.getByRole('article').count();
  await page.getByRole('button', { name: 'Show more stations' }).click();
  check(before > 0 && before <= 40 && (await page.getByRole('article').count()) > before, `the list opens in parts (${before} first)`);
  await page.goto(`${APP}/find?view=list&q=sm+lanang`);
  const lanang = page.getByRole('article').filter({ hasText: 'SM Lanang e-Vehicle Charging Station' });
  await lanang.waitFor({ timeout: 10000 });
  check(/Open Charge Map, updated 20/.test(await lanang.innerText()) && !/₱|PHP|free/i.test(await lanang.innerText()), 'an open-data station names its source and shows no price');
  await shot(page, 'open-data-390');

  // the directory: a station its operator confirmed, reporting, suggesting, and the new filters
  await page.goto(`${APP}/find?view=list&q=volt+test`);
  const hub = page.getByRole('article').filter({ hasText: 'Test Confirmed Hub' });
  await hub.waitFor({ timeout: 10000 });
  check(await hub.getByText('Details confirmed by the operator').isVisible() && await hub.getByText('2× CCS2 120 kW / Type 2 22 kW').isVisible() && await hub.getByText(/PHP 25 per kWh/).isVisible() && await hub.getByText('Not on AChargeX').isVisible(), 'found by operator name; shows plugs, power, confirmed price, and that it is not on AChargeX');
  check(!/available|start charging/i.test(await hub.innerText()), 'no live status or start is offered there');
  await shot(page, 'directory-card-390');
  await hub.getByRole('button', { name: 'Report wrong information' }).click();
  await page.getByRole('button', { name: 'Wrong place' }).click();
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByRole('alert').waitFor({ timeout: 5000 });
  check(dirCalls.length === 0, 'a wrong place without coordinates is not sent');
  await page.getByLabel('Coordinates').fill('7.0801, 125.6200');
  await page.waitForTimeout(400);
  await shot(page, 'directory-report-390');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText('We check it before anything changes on the map.').waitFor({ timeout: 5000 });
  check(JSON.stringify(dirCalls[0]?.body) === JSON.stringify({ kind: 'correction', stationId: DIR_ID, fields: { lat: 7.0801, lng: 125.62 } }), 'the correction goes to the Worker with only what changed');
  await page.getByRole('button', { name: 'Close' }).last().click();
  await page.getByRole('button', { name: 'Suggest a station' }).click();
  await page.getByLabel('Station name').fill('Test New Place');
  await page.getByLabel('Coordinates').fill('8.48, 124.65');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByText('We check it before anything changes on the map.').waitFor({ timeout: 5000 });
  check(dirCalls[1]?.body.kind === 'suggestion' && dirCalls[1].body.fields.name === 'Test New Place' && dirCalls[1].body.fields.lat === 8.48, 'a suggested station is sent for review');
  await page.getByRole('button', { name: 'Close' }).last().click();
  await page.goto(`${APP}/find?view=list`);
  await page.getByRole('article').first().waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByRole('button', { name: /Confirmed by the operator/ }).click();
  await page.waitForTimeout(400);
  await shot(page, 'directory-filters-390');
  await page.getByRole('button', { name: 'Show 1 station', exact: true }).click();
  check((await page.getByRole('article').count()) === 1 && await page.getByText('Test Confirmed Hub').isVisible(), 'the station type filter leaves only the confirmed station');
  await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByRole('button', { name: /All stations/ }).click();
  await page.getByLabel('Operator (stations not on AChargeX)').selectOption('Tesla (Tesla-only charging)');
  await page.getByRole('button', { name: /^Show \d+ stations$/ }).click();
  check((await page.getByRole('article').allInnerTexts()).every((t) => t.includes('Tesla')), 'the operator filter works on the open data too');
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${APP}/find?view=list&q=volt+test`);
    await hub.waitFor({ timeout: 10000 });
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll with a full directory card at ${width}`);
    if (width !== 390) await shot(page, `directory-card-${width}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // saved stations, on this device only (AX-GO-008)
  await page.goto(`${APP}/find?view=list&q=volt+test`);
  await page.getByRole('button', { name: 'Save Test Confirmed Hub' }).click();
  await page.goto(`${APP}/find?view=list`);
  await page.getByText(/ stations, 2 on AChargeX/).waitFor({ timeout: 10000 });
  await page.getByRole('button', { name: 'Saved', exact: true }).click();
  check((await page.getByRole('article').count()) === 1 && await page.getByText('Test Confirmed Hub').isVisible(), 'a saved station is still there after a reload, and Saved shows only it');

  // charging cost log
  await page.goto(`${APP}/costs`);
  await page.getByRole('button', { name: 'Add a past charge' }).click();
  await page.getByLabel('Place').fill('Test home');
  await page.getByLabel('Energy (kWh)').fill('20');
  await page.getByLabel('Price per kWh').fill('12.5');
  check((await page.getByLabel('Total paid').inputValue()) === '250', 'the total follows energy and price');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Test home').waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Time a charge' }).click();
  await page.getByLabel('Power (kW)').fill('60');
  await page.getByLabel('Price per kWh').fill('30');
  await page.getByRole('button', { name: 'Start timer' }).click();
  await page.getByText('This timer does not start or stop a charger.').waitFor({ timeout: 5000 });
  await page.reload();
  await page.getByRole('button', { name: 'Finish' }).click();
  await page.getByLabel('Energy (kWh)').fill('10');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.waitForTimeout(400);
  check(/2 charges|CHARGES\s*2/i.test(await page.innerText('main')) && /30\.0/.test(await page.innerText('main')), 'a timed charge survives a reload and its real amount is counted');
  check((await page.getByRole('img', { name: /^Spending in/ }).count()) === 1, 'spending has a chart with its figures in words');
  await page.getByRole('radio', { name: 'Year' }).click();
  const [costCsv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download all' }).click()]);
  check(/^charging-costs-.*\.csv$/.test(costCsv.suggestedFilename()), 'the log can be downloaded');
  await shot(page, 'costs-390');

  // trip planner with a made-up straight road north, and the driving view
  const routeCalls: string[] = [];
  await ctx.route('https://nominatim.openstreetmap.org/**', (r) => r.fulfill({ json: [{ lat: '8.6', lon: '125.6131', display_name: 'Test Town North, Test Province' }], headers: { 'access-control-allow-origin': '*' } }));
  await ctx.route('https://routing.openstreetmap.de/**', (r) => {
    routeCalls.push(r.request().url());
    const pts = new URL(r.request().url()).pathname.split('/').pop()!.split(';').map((x) => x.split(',').map(Number));
    const legs = pts.slice(1).map((b, i) => {
      const distance = Math.hypot(b[1] - pts[i][1], b[0] - pts[i][0]) * 111_195;
      const step = (type: string, d: number, modifier?: string) => ({ distance: d, duration: d / 15, name: 'Test Highway', mode: 'driving', maneuver: { type, modifier } });
      return { distance, duration: distance / 15, steps: [step('depart', distance / 2), step('turn', distance / 2, 'left'), step('arrive', 0)] };
    });
    const line = pts.slice(1).flatMap((b, i) => Array.from({ length: 200 }, (_, k) => [pts[i][0] + ((b[0] - pts[i][0]) * k) / 200, pts[i][1] + ((b[1] - pts[i][1]) * k) / 200]));
    const distance = legs.reduce((a, l) => a + l.distance, 0);
    return r.fulfill({ json: { code: 'Ok', routes: [{ distance, duration: distance / 15, legs, geometry: { coordinates: [...line, pts[pts.length - 1]] } }] }, headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.grantPermissions(['geolocation']);
  await ctx.setGeolocation({ latitude: 6.5, longitude: 125.6131 });
  await page.goto(`${APP}/trip`);
  await page.getByLabel('Car', { exact: true }).selectOption('BYD Atto 3');
  await page.getByRole('button', { name: 'Plan trip' }).click();
  await page.getByText('Choose where you start.').waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Use my location' }).click();
  await page.getByLabel('To', { exact: true }).fill('Test Town');
  await page.getByRole('button', { name: 'Search destination' }).click();
  await page.getByRole('button', { name: /Test Town North/ }).click();
  await page.getByLabel('Battery now (%)').fill('75');
  check(routeCalls.length === 0, 'no place is sent before Plan trip');
  await page.getByRole('button', { name: 'Plan trip' }).click();
  await page.getByText('Battery at end').waitFor({ timeout: 10000 });
  const stop = page.getByRole('article').first();
  check(/Charge from \d+% to \d+%/.test(await stop.innerText()) && !/CF test station|Real station/.test(await stop.innerText()), 'a trip beyond the battery gets a charging stop at a real station');
  const firstStop = await stop.getByRole('heading').innerText();
  check(((await page.getByRole('link', { name: /Open this route in Google Maps/ }).getAttribute('href')) ?? '').includes('waypoints='), 'the map app link has the stop');
  await shot(page, 'trip-390');
  await page.getByRole('button', { name: 'Use another station' }).first().click();
  await page.waitForTimeout(2500);
  check((await page.getByRole('heading', { name: firstStop }).count()) === 0, 'another station can be asked for');
  await page.getByRole('button', { name: 'Start driving' }).click();
  const drive = page.getByRole('dialog', { name: /Driving to Test Town North/ });
  // 0.05 degrees (5.6 km, about 2% of the battery) along the made-up line to the first point.
  const [a, b] = new URL(routeCalls[routeCalls.length - 1]).pathname.split('/').pop()!.split(';').map((x) => x.split(',').map(Number));
  const part = 0.05 / Math.hypot(b[0] - a[0], b[1] - a[1]);
  await ctx.setGeolocation({ latitude: a[1] + (b[1] - a[1]) * part, longitude: a[0] + (b[0] - a[0]) * part });
  await drive.getByText(/About 73% now/).waitFor({ timeout: 10000 });
  check(/Turn left onto Test Highway/.test(await drive.innerText()), 'driving shows the next turn and the battery estimate');
  await page.waitForTimeout(400);
  await shot(page, 'drive-390');
  const asked = routeCalls.length;
  for (const lng of [125.5, 125.501, 125.502, 125.503]) {
    await ctx.setGeolocation({ latitude: 6.56, longitude: lng });
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(1500);
  check(routeCalls.length === asked + 1, `leaving the route asks for one new route (${routeCalls.length - asked})`);
  await drive.getByRole('button', { name: 'End' }).click();
  await ctx.unroute('https://routing.openstreetmap.de/**');
  await ctx.route('https://routing.openstreetmap.de/**', (r) => r.fulfill({ status: 503, body: 'busy' }));
  await page.getByRole('button', { name: 'Plan trip' }).click();
  await page.getByText('Road routes are not available right now.').waitFor({ timeout: 10000 });
  check((await page.getByText('Battery at end').count()) === 0, 'no old plan stays when the route service fails');
  await ctx.clearPermissions();

  // directions in the driver's own map app
  await page.goto(`${APP}/account`);
  await page.getByLabel('Open directions in').selectOption('waze');
  await page.goto(`${APP}/find?view=list&q=volt+test`);
  await hub.waitFor({ timeout: 10000 });
  check(((await hub.getByRole('link', { name: 'Directions' }).getAttribute('href')) ?? '').startsWith('https://waze.com/ul?ll=7.0735'), 'directions open in the chosen app');

  // honest offline status for a real station
  await page.goto(`${APP}/station/st-real-1?connector=co-r1`);
  await page.getByText('Real station (charger offline)').first().waitFor({ timeout: 10000 });
  const body = (await page.textContent('body')) ?? '';
  check(/offline/i.test(body), 'offline real charger shown as offline');
  check(await page.getByRole('button', { name: /Charge on/ }).isDisabled(), 'start disabled for the offline charger');

  check(!nodeHits.some((p) => p.startsWith('/api/vehicles')), `garage never called the Node service (node hits: ${[...new Set(nodeHits)].join(', ') || 'none'})`);
  const customerOnNode = nodeHits.filter((p) => /^\/api\/(sessions|payments|stations$|config)/.test(p));
  check(customerOnNode.length === 0, `no customer charging call went to Node (node hits: ${[...new Set(nodeHits)].join(', ') || 'none'})`);
  check(errors.length === 0, `no page errors ${errors.join(' | ')}`);

  // responsive screenshots
  for (const w of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width: w, height: w < 768 ? 800 : 900 });
    for (const [name, path] of [['home', '/'], ['station', '/station/st-cf-test-001'], ['setup', '/charge/co-cf-test-001-1'], ['find', '/find'], ['sessions', '/sessions'], ['receipt', '/session/sess-1'], ['wallet', '/wallet'], ['garage', '/garage'], ['account', '/account'], ['trip', '/trip'], ['costs', '/costs']] as const) {
      await page.goto(`${APP}${path}`);
      await page.waitForTimeout(800);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 1, `${name} @${w}px: no horizontal overflow (${overflow}px)`);
      await shot(page, `${name}-${w}`, name === 'account');
    }
  }

  // ---------------- owner (Network) on the Worker ----------------
  const octx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const op = await octx.newPage();
  op.on('pageerror', (e) => errors.push(e.message));
  await setup(op, 'owner');
  const ownerCalls = () => cfCalls.filter((c) => c.auth === `Bearer ${OWNER_JWT}`);

  await op.goto(`${APP}/network`);
  await op.getByText('Owner live station').first().waitFor({ timeout: 15000 });
  check(ownerCalls().some((c) => c.path === '/api/stations?scope=mine'), 'owner dashboard: station list from the Worker with the owner token');
  check(ownerCalls().some((c) => c.path === '/api/network/sessions'), 'owner dashboard: sessions from the Worker');

  await op.goto(`${APP}/network/stations/new`);
  await op.getByLabel('Station name').fill('E2E Owner Hub');
  await op.getByLabel('Street address').fill('Km 9 Lanang');
  for (let i = 0; i < 3; i++) await op.getByRole('button', { name: /Continue/ }).click();
  await op.getByRole('button', { name: 'Save draft station' }).click();
  await op.getByText('Connect your chargers').waitFor({ timeout: 10000 });
  const create = ownerCalls().find((c) => c.method === 'POST' && c.path === '/api/stations');
  check(!!create && /^ik_[0-9a-f]{24}$/.test(create.body.idempotencyKey), 'onboarding POST went to the Worker with an idempotency key');
  check(!!create && !/password|verifier|hash|owner_?id|listing_?status/i.test(JSON.stringify(create.body)), 'onboarding body carries no password, verifier, owner or listing state');
  check(((await op.textContent('main')) ?? '').includes('AX-E2E00001'), 'server-generated identity shown on the connection card');
  for (const width of [320, 390, 768, 1440]) {
    await op.setViewportSize({ width, height: 900 });
    if (width === 320) {
      await op.getByText('Gold Cable charger: what goes where').focus();
      await op.keyboard.press('Enter');
    }
    check(await op.getByText('The whole Central System URL. It must start with wss://.').isVisible() && await op.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Gold Cable field guide opens from the keyboard and fits at ${width}`);
    await shot(op, `owner-credentials-${width}`, true);
  }
  await op.getByRole('button', { name: 'Continue to station' }).click();
  await op.getByRole('button', { name: 'Submit for review' }).click();
  await op.getByText('Pending review').first().waitFor({ timeout: 10000 });
  check(ownerCalls().some((c) => c.method === 'POST' && c.path === '/api/stations/stn-e2e-draft/status' && c.body.to === 'pending'), 'submit for review sent to the Worker');

  await op.goto(`${APP}/network/stations/stn-e2e-live`);
  await op.getByRole('button', { name: 'Change hours' }).click();
  await op.getByRole('radio', { name: 'Weekends differ' }).click();
  await op.getByLabel('Monday to Friday: opens').fill('07:30');
  await op.getByRole('group', { name: 'Saturday and Sunday' }).getByLabel('Closed').check();
  await op.waitForTimeout(400); // sheet animation
  await op.setViewportSize({ width: 320, height: 800 });
  check(await op.getByRole('dialog').evaluate((d) => [d, ...d.querySelectorAll('*')].every((e) => e.getBoundingClientRect().right <= 320.5)), 'hours editor fits a 320 px phone');
  await shot(op, 'owner-hours-320');
  await op.setViewportSize({ width: 1440, height: 900 });
  await op.getByRole('button', { name: 'Save hours' }).click();
  await op.getByText('Mon–Fri 7:30 AM – 9:00 PM; Sat–Sun closed').waitFor({ timeout: 5000 });
  check(ownerCalls().some((c) => c.method === 'PATCH' && c.path === '/api/stations/stn-e2e-live' && c.body.is24h === false && c.body.openingHours === 'Mon–Fri 7:30 AM – 9:00 PM; Sat–Sun closed'), 'owner changes hours: standard text sent to the Worker, page shows the saved answer');
  // out of service: pending until the (mocked) charger answers, then its word is shown
  await op.getByRole('button', { name: 'Take out of service' }).first().click();
  await op.getByRole('dialog').getByRole('button', { name: 'Take out of service' }).click();
  await op.getByText('Out of service: waiting for the charger to answer…').waitFor({ timeout: 5000 });
  check(ownerAvl.length === 1 && ownerAvl[0].type === 'Inoperative', 'owner out-of-service sent once to the Worker');
  await op.getByText('Out of service: the charger will apply it after the current session.').waitFor({ timeout: 8000 });
  check(true, 'owner sees pending, then the charger\'s Scheduled answer (no premature success)');
  await op.getByRole('button', { name: 'Generate QR' }).click();
  await op.getByText('the code is shown only once').waitFor({ timeout: 10000 });
  check(ownerCalls().some((c) => c.method === 'POST' && c.path === '/api/stations/stn-e2e-live/qr' && c.body.connectorId === 'con-e2e-live-1' && c.body.forceNew === false), 'QR create sent to the Worker for the connector');
  check(await op.getByRole('button', { name: 'PNG' }).isVisible(), 'new QR label downloadable right after creation');
  await shot(op, `owner-qr-new-1440`, true);
  await op.reload();
  await op.getByText(/code QrTo/).waitFor({ timeout: 10000 });
  check(!((await op.textContent('main')) ?? '').includes(QR_TOKEN), 'after reload only the 4-character hint is shown, never the token');
  await op.getByRole('button', { name: 'Reprint' }).click();
  await op.getByText('the code is shown only once').waitFor({ timeout: 10000 });
  check(ownerCalls().some((c) => c.method === 'POST' && c.path === '/api/stations/stn-e2e-live/qr' && c.body.forceNew === true), 'reprint asks the Worker for a new code (forceNew)');
  await op.getByRole('button', { name: 'Revoke' }).first().click();
  await op.getByRole('button', { name: 'Revoke' }).last().click();
  await op.getByRole('button', { name: 'Generate QR' }).waitFor({ timeout: 10000 });
  check(ownerCalls().some((c) => c.method === 'POST' && /^\/api\/qr\/0f0e0d0c-[0-9a-f-]+\/revoke$/.test(c.path)), 'revoke sent to the Worker by label id');

  await op.getByRole('button', { name: /Reset password/ }).click();
  await op.getByText('New charger password').waitFor({ timeout: 10000 });
  check(ownerCalls().some((c) => c.method === 'POST' && c.path === '/api/stations/stn-e2e-live/chargers/chg-e2e-live/rotate-password'), 'password rotation sent to the Worker');
  check(await op.getByText('shown only once').first().isVisible(), 'rotated password marked as shown once');

  for (const w of [390, 1440]) {
    await op.setViewportSize({ width: w, height: w < 768 ? 844 : 900 });
    await op.goto(`${APP}/network/stations/stn-e2e-live`);
    await op.getByText('Owner live station').first().waitFor({ timeout: 10000 });
    const overflow = await op.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(overflow <= 1, `owner station @${w}px: no horizontal overflow (${overflow}px)`);
    await shot(op, `owner-station-${w}`, true);
  }
  const ownerOnNode = nodeHits.filter((p) => /^\/api\/(stations|network|qr|owner)/.test(p));
  check(ownerOnNode.length === 0, `no owner call went to Node (node hits: ${[...new Set(nodeHits)].join(', ') || 'none'})`);
  // downloadable session report (CSV, Manila time, formula-safe)
  await op.goto(`${APP}/network/sessions`);
  const [csvDl] = await Promise.all([op.waitForEvent('download'), op.getByRole('button', { name: 'Download CSV' }).click()]);
  const csv = await (await import('node:fs/promises')).readFile((await csvDl.path())!, 'utf8');
  check(/^\uFEFF"Started \(Asia\/Manila\)"/.test(csv) && csv.includes('"2026-12-19 00:30"') && csv.includes('"2.500","50.00","DEMO"'), 'owner CSV: Manila time, kWh, PHP, DEMO marked');
  check(csv.includes(`"'=CMD()"`), 'owner CSV neutralises a formula-like value');
  for (const w of [320, 390, 768, 1440]) {
    await op.setViewportSize({ width: w, height: 900 });
    await op.goto(`${APP}/network/earnings`);
    await op.getByText('Ready for payout').waitFor({ timeout: 10000 });
    const over = await op.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(over <= 1, `owner earnings @${w}px: no horizontal overflow (${over}px)`);
    await shot(op, `owner-earnings-${w}`);
  }
  check(await op.getByText('₱1,250.50').isVisible() && await op.getByText('−₱5.00').isVisible() && await op.getByText('No real money. Never paid out.').isVisible() && await op.getByText(/ref REF-0001/).isVisible(),
    'owner earnings: balance, commission, DEMO kept apart, payout reference');
  check(errors.length === 0, `no page errors in the owner phase ${errors.join(' | ')}`);

  // ---------------- operator console (Control) on the Worker ----------------
  const cctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const cp = await cctx.newPage();
  cp.on('pageerror', (e) => errors.push(e.message));
  await setup(cp, 'admin');
  const adminCalls = () => cfCalls.filter((c) => c.auth === `Bearer ${ADMIN_JWT}`);
  await cp.goto(`${APP}/control`);
  await cp.getByText('Network overview').first().waitFor({ timeout: 15000 });
  await cp.waitForTimeout(500);
  check(adminCalls().some((c) => c.path === '/api/control/overview'), 'control overview read from the Worker with the admin token');
  check(await cp.getByText('CP-TYPO-1').isVisible() && await cp.getByText(/refused · last tried/).isVisible(), 'overview lists an unregistered identity as refused');
  await cp.goto(`${APP}/control/chargers/${CTL_ID}`);
  await cp.getByRole('heading', { name: CTL_ID }).waitFor({ timeout: 10000 });
  check(await cp.getByText('"BootNotification"').first().isVisible() && await cp.getByText(/The last 100 messages/).isVisible() && !(await cp.getByText(/log · live/).count()), 'charger detail shows the last messages, not labelled live');
  await cp.getByRole('button', { name: 'Soft reset' }).click();
  await cp.getByRole('button', { name: 'Send to charger' }).click();
  await cp.getByText('awaiting charger CALLRESULT').waitFor({ timeout: 5000 });
  check(adminCalls().some((c) => c.method === 'POST' && c.path === `/api/control/chargers/${CTL_ID}/commands` && c.body.command === 'reset'), 'reset sent to the Worker');
  check(!(await cp.locator('li', { hasText: 'reset' }).getByText('Accepted').isVisible()), 'reset shown as pending, not Accepted, before the server has the charger answer');
  await shot(cp, `control-reset-pending-1440`);
  await cp.locator('li', { hasText: 'reset' }).getByText('Accepted').waitFor({ timeout: 15000 });
  check(ctlPolls >= 3, `Accepted shown only after polling the command (${ctlPolls} polls)`);
  await shot(cp, `control-reset-accepted-1440`);
  check(realtime.get(cp)?.token === ADMIN_JWT, 'console Realtime channel joined with the admin token');

  // Start from Control, diagnostic file, alert emails (migration 0034)
  await cp.getByRole('button', { name: 'Start', exact: true }).click();
  check(await cp.getByText(/They pay for the energy used, up to ₱300\.00/).isVisible() && ctlCommands.length === 1, 'starting a driver\'s charge explains who pays, and sends nothing yet');
  await cp.waitForTimeout(400);
  await shot(cp, 'control-start-1440');
  await cp.getByRole('button', { name: 'Send to charger' }).click();
  await cp.getByText('waiting for the charger to start charging').waitFor({ timeout: 5000 });
  check(ctlCommands[1]?.command === 'startSession' && ctlCommands[1].params.sessionId === 'aaaaaaaa-0000-4000-8000-000000000034', 'the waiting charge is started by its id');
  await cp.getByRole('button', { name: 'Test charge' }).click();
  await cp.getByLabel('Stop at (PHP, 1 to 200)').fill('201');
  check(await cp.getByRole('button', { name: 'Start test charge' }).isDisabled(), 'a test charge above the limit cannot be sent');
  await cp.getByLabel('Stop at (PHP, 1 to 200)').fill('20');
  await cp.waitForTimeout(400);
  await shot(cp, 'control-test-charge-1440');
  await cp.getByRole('button', { name: 'Start test charge' }).click();
  await cp.waitForTimeout(500);
  check(ctlCommands[2]?.command === 'testCharge' && JSON.stringify(ctlCommands[2].params) === JSON.stringify({ connectorId: 1, limitPhp: 20 }), 'the test charge is sent with its connector and limit');
  await cp.getByLabel('Period').selectOption('3');
  await cp.getByRole('button', { name: 'Ask for the file' }).click();
  await cp.getByText(/244 KB · arrived/).waitFor({ timeout: 5000 });
  check(ctlCommands[3]?.command === 'diagnostics' && ctlCommands[3].params.days === 3, 'the diagnostic file is asked for the chosen period');
  const [diagFile] = await Promise.all([cp.waitForEvent('download'), cp.getByRole('button', { name: 'Download', exact: true }).click()]);
  check(/^charger-log-with.*\.tar\.gz$/.test(diagFile.suggestedFilename()), 'and downloaded under its own name');
  for (const width of [320, 390, 768, 1440]) {
    await cp.setViewportSize({ width, height: 900 });
    check(await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll on a charger at ${width}`);
    await shot(cp, `control-charger-${width}`, true);
  }
  await cp.goto(`${APP}/control/alerts`);
  await cp.getByRole('radio', { name: 'Critical' }).waitFor({ timeout: 10000 });
  check(await cp.getByText('This server does not send email yet. Your choice is saved for when it does.').isVisible(), 'the alert setting says when no email is sent');
  await cp.getByRole('radiogroup', { name: 'Email me' }).getByRole('radio', { name: 'All' }).click();
  await cp.waitForTimeout(300);
  check(alertLevel === 'all', 'the choice is saved');
  await shot(cp, 'control-alerts-1440');

  // Payments & reconciliation (migration 0012): new kinds, refunds column, two-step admin refund.
  await cp.goto(`${APP}/control/access`);
  await cp.getByText('leaving@example.test · Leaving Driver').waitFor({ timeout: 10000 });
  check(await cp.getByText(/Sent 4 · queued 0 · failed 1/).isVisible() && await cp.getByText(/resend HTTP 422/).isVisible(), 'Control shows notification delivery counts and the failure reason');
  await cp.getByRole('button', { name: 'Delete account' }).first().click();
  check(deletionCompletes.length === 0, 'nothing deleted before the admin confirms');
  await cp.waitForTimeout(400);
  await cp.getByRole('dialog').getByRole('button', { name: 'Delete account' }).click();
  await cp.getByText(/Account leaving@example.test deleted/).waitFor({ timeout: 5000 });
  check(deletionCompletes.length === 1 && deletionCompletes[0] === '99999999-aaaa-4bbb-8ccc-dddddddddddd', 'admin completes the deletion once, after confirming');
  await cp.goto(`${APP}/control/payments`);
  await cp.getByText('Settlement retrying').waitFor({ timeout: 10000 });
  check(await cp.getByText('Paid after failure').isVisible(), 'reconciliation shows the new kinds (settlement retrying, paid after failure)');
  check(await cp.getByText('Refunds exceed capture').isVisible() && await cp.getByText(/captured ₱150\.00 · refunded ₱160\.00/).isVisible(), 'reconciliation (0025): refunds above the capture, with both amounts');
  check(await cp.getByText('DEMO payment on a real charger (nothing collected)').isVisible() && await cp.getByText(/CP-LIVE-DEMO/).isVisible(), 'reconciliation (0025): DEMO payment on a real charger, with the charger');
  check(await cp.getByText('unused prepayment · succeeded').isVisible(), 'payments table lists the unused prepayment refund');
  check(await cp.getByText(/processing · customer must claim by/).isVisible(), 'Control shows a refund waiting for the customer');
  await cp.getByRole('button', { name: 'Send again' }).click();
  await cp.getByLabel('Reason (shown in the audit log)').fill('Checked with provider');
  await cp.waitForTimeout(400); // dialog fade-in
  await shot(cp, `control-refund-retry-1440`);
  await cp.getByRole('dialog').getByRole('button', { name: 'Send again' }).click();
  await cp.waitForTimeout(300);
  check(retryBodies.length === 0, 'a refund that may have been paid is not sent again without the check');
  await cp.getByRole('dialog').getByRole('checkbox').check();
  await cp.getByRole('dialog').getByRole('button', { name: 'Send again' }).click();
  await cp.getByText('Refund of ₱7.00 queued again.').waitFor({ timeout: 5000 });
  check(retryBodies.length === 1 && retryBodies[0].checked === true && retryBodies[0].reason === 'Checked with provider', 'after the check it is sent once, with the reason');
  await cp.getByRole('button', { name: 'Refund', exact: true }).click();
  const amountBox = cp.getByLabel('Amount (PHP)');
  await amountBox.fill('48.01');
  check(await cp.getByText('Enter an amount between ₱0.01 and ₱48.00.').isVisible(), 'refund above the refundable amount is refused in the dialog');
  await cp.getByRole('button', { name: 'Review refund' }).click();
  check(ctlRefundBodies.length === 0 && !(await cp.getByText('Refunds cannot be undone.').isVisible()), 'an invalid refund cannot reach the confirmation step');
  await amountBox.fill('5');
  await cp.getByLabel('Reason (shown in the audit log)').fill('E2E goodwill');
  await cp.getByRole('button', { name: 'Review refund' }).click();
  await cp.getByText('Refunds cannot be undone.').waitFor({ timeout: 5000 });
  check(ctlRefundBodies.length === 0, 'nothing is sent before the admin confirms');
  await cp.waitForTimeout(400); // dialog fade-in
  await shot(cp, `control-refund-confirm-1440`);
  await cp.getByRole('button', { name: 'Refund ₱5.00' }).click();
  await cp.getByText('Refund of ₱5.00 queued with the payment provider.').waitFor({ timeout: 5000 });
  const rb = ctlRefundBodies[0];
  check(ctlRefundBodies.length === 1 && rb.amount === 5 && rb.reason === 'E2E goodwill' && typeof rb.idempotencyKey === 'string' && rb.idempotencyKey.length >= 8,
    'confirmed refund sent once with amount, reason and an idempotency key');
  check(adminCalls().some((c) => c.method === 'POST' && c.path === `/api/control/payments/${ctlPayment.id}/refund`), 'refund sent to the Worker with the admin token');
  await cp.getByText('refund · requested').waitFor({ timeout: 5000 });
  check(true, 'the queued refund appears in the table after reload');
  await shot(cp, `control-payments-1440`, true);
  await cp.goto(`${APP}/control/settlements`);
  await cp.getByText('no terms · 3 sales waiting').waitFor({ timeout: 10000 });
  check((await cp.getByRole('button', { name: 'Approve', exact: true }).count()) === 1 && await cp.getByText(/another administrator must approve/).isVisible(), 'an admin cannot approve their own payout draft');
  await shot(cp, `control-settlements-1440`, true);
  await cp.getByRole('button', { name: 'Terms for New Owner Co' }).click();
  check((await cp.getByLabel('Commission (%)').inputValue()) === '', 'no commission is suggested for a new owner');
  await cp.getByRole('button', { name: 'Save terms' }).click();
  await cp.getByRole('alert').waitFor({ timeout: 5000 });
  check(settlementCalls.length === 0, 'empty terms are not sent');
  await cp.getByLabel('Commission (%)').fill('12.5');
  await cp.waitForTimeout(400); // dialog fade-in
  await shot(cp, `control-terms-1440`);
  await cp.getByRole('button', { name: 'Save terms' }).click();
  await cp.getByText('Terms saved for New Owner Co. They apply to new sales only.').waitFor({ timeout: 5000 });
  check(settlementCalls[0]?.path === `/api/control/owners/${ADMIN}/terms` && settlementCalls[0].body.commissionPercent === 12.5 && settlementCalls[0].body.feeBearer === 'owner', 'terms are sent as numbers');
  await cp.getByRole('button', { name: 'Approve', exact: true }).click();
  await cp.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await cp.getByRole('button', { name: 'Record as paid' }).click();
  await cp.getByLabel('Bank reference').fill('REF-0002');
  await cp.getByRole('dialog').getByRole('button', { name: 'Record as paid' }).click();
  await cp.getByRole('button', { name: 'Returned by bank' }).waitFor({ timeout: 5000 });
  check(settlementCalls.length === 3 && settlementCalls[2].body.action === 'paid' && settlementCalls[2].body.text === 'REF-0002', 'approve, then record the bank reference');
  for (const width of [390, 768]) {
    await cp.setViewportSize({ width, height: 900 });
    check(await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no horizontal overflow on Settlements at ${width}`);
    await shot(cp, `control-settlements-${width}`);
  }
  // Station directory
  await cp.setViewportSize({ width: 1440, height: 900 });
  dirCalls.length = 0;
  await cp.goto(`${APP}/control/directory`);
  await cp.getByText('Looks like Test Confirmed Hub').waitFor({ timeout: 10000 });
  await shot(cp, 'control-directory-1440', true);
  await cp.getByRole('button', { name: /^Same station:/ }).click();
  await cp.getByRole('dialog').getByRole('button', { name: 'Same station' }).click();
  await cp.getByText('(copy with a long name to wrap) updated.').waitFor({ timeout: 5000 });
  check(dirCalls[0]?.body.action === 'duplicate', 'a possible copy is decided by a person');
  await cp.getByRole('button', { name: 'Edit: Test Confirmed Hub', exact: true }).click();
  await cp.getByLabel('City').fill('Tagum City');
  await cp.getByLabel('Where do you know this from?').fill('Seen on site');
  await cp.getByRole('button', { name: 'Save', exact: true }).click();
  await cp.getByText('Test Confirmed Hub updated.').waitFor({ timeout: 5000 });
  check(JSON.stringify(dirCalls[1]?.body) === JSON.stringify({ action: 'edit', fields: { city: 'Tagum City' }, note: 'Seen on site' }), 'an edit sends only what changed, with its source');
  const [file] = await Promise.all([cp.waitForEvent('download'), cp.getByRole('button', { name: 'Export csv' }).click()]);
  check(file.suggestedFilename() === 'evcs-directory.csv', 'the list is exported as CSV');
  await cp.getByRole('radio', { name: /Reports/ }).click();
  await cp.getByRole('button', { name: 'Approve' }).click();
  await cp.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await cp.getByText('Report approved. The map is updated.').waitFor({ timeout: 5000 });
  await cp.getByRole('radio', { name: 'Sources' }).click();
  check(await cp.getByText('Nothing can be imported or shown until its permission is recorded.').isVisible(), 'the DOE source says that its permission is missing');
  await shot(cp, 'control-directory-sources-1440', true);
  await cp.getByRole('radio', { name: 'Imports' }).click();
  check((await cp.getByLabel(/^Source/).locator('option').allInnerTexts()).join() === 'Choose a source,OpenStreetMap', 'only a source with permission can be imported');
  await cp.getByLabel(/^Source/).selectOption('osm');
  await cp.getByLabel(/^File/).setInputFiles({ name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.from('id,name\n1,Test\n') });
  await cp.getByRole('button', { name: 'Check file' }).click();
  await cp.getByText('Checked, nothing saved yet').waitFor({ timeout: 5000 });
  check(dirCalls.at(-1)?.body.dryRun === true, 'the file is checked first');
  await shot(cp, 'control-directory-import-1440', true);
  await cp.getByRole('button', { name: 'Import 2 stations' }).click();
  await cp.getByText('Imported: 1 new, 1 changed, 1 refused.').waitFor({ timeout: 5000 });
  check(dirCalls.at(-1)?.body.dryRun === false && dirCalls.at(-1)?.body.source === 'osm', 'then imported');
  for (const tab of [/Imports/, /Sources/, /Reports/, /Stations/]) {
    await cp.getByRole('radio', { name: tab }).click();
    for (const width of [320, 390, 768, 1024]) {
      await cp.setViewportSize({ width, height: 900 });
      check(await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll in the directory (${tab.source}) at ${width}`);
      if (width === 390) await shot(cp, `control-directory-${tab.source.toLowerCase()}-390`);
    }
  }
  // Roles: a super administrator only
  await cp.setViewportSize({ width: 1440, height: 900 });
  await cp.goto(`${APP}/control/access`);
  await cp.getByRole('heading', { name: 'Charging cards' }).waitFor({ timeout: 10000 });
  check((await cp.getByText('People and roles').count()) === 1, 'an administrator sees no role editor, only the note about it');
  const sctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const sp = await sctx.newPage();
  sp.on('pageerror', (e) => errors.push(e.message));
  await setup(sp, 'super_admin');
  await sp.goto(`${APP}/control/access`);
  await sp.getByText('operator@example.test').waitFor({ timeout: 15000 });
  check((await sp.getByRole('button', { name: /^Change role/ }).count()) === 1 && await sp.getByText('You', { exact: true }).isVisible(), 'staff are listed, and nobody can change their own role');
  await sp.getByLabel(/^Name or email/).fill('new.colleague');
  await sp.getByRole('button', { name: 'Find' }).click();
  await sp.getByRole('button', { name: /^Change role: new\.colleague/ }).click();
  await sp.getByRole('radio', { name: /^Station operator/ }).check();
  check(await sp.getByRole('button', { name: 'Make Station operator' }).isDisabled(), 'a role is not changed without a reason');
  await sp.getByLabel('Reason (audit log)').last().fill('Joined support');
  await sp.waitForTimeout(400);
  await shot(sp, 'control-role-1440');
  await sp.getByRole('button', { name: 'Make Station operator' }).click();
  await sp.getByText(/is now Station operator\. They must sign out/).waitFor({ timeout: 5000 });
  check(JSON.stringify(roleBodies) === JSON.stringify([{ role: 'operator', reason: 'Joined support' }]), 'the role is sent once, with its reason');
  for (const width of [320, 390, 768, 1440]) {
    await sp.setViewportSize({ width, height: 900 });
    check(await sp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `no sideways scroll on Access at ${width}`);
    await shot(sp, `control-people-${width}`);
  }
  await sctx.close();
  const controlOnNode = nodeHits.filter((p) => /^\/api\/(control|stations)/.test(p));
  check(controlOnNode.length === 0, `no Control call went to Node (node hits: ${[...new Set(nodeHits)].join(', ') || 'none'})`);
  check(errors.length === 0, `no page errors in the control phase ${errors.join(' | ')}`);

  await authPhase(await browser.newContext({ viewport: { width: 390, height: 844 } }));

  await browser.close();
  console.log(results.map((r) => `PASS ${r}`).join('\n'));
  console.log(fail.map((r) => `FAIL ${r}`).join('\n'));
  console.log(`\n${results.length} passed, ${fail.length} failed`);
  process.exit(fail.length ? 1 : 0);
})().catch((e) => {
  console.error('E2E error:', e.message);
  console.log(results.map((r) => `PASS ${r}`).join('\n'));
  console.log(fail.map((r) => `FAIL ${r}`).join('\n'));
  process.exit(1);
});
