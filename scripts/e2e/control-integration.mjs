// Driver for scripts/e2e/control-integration.sh (run that, not this file directly).
// Every status checked here is what the Worker read back from Postgres or the charger's Durable Object.
import { createHmac, randomUUID } from 'node:crypto';

const W = process.env.WORKER;
const SECRET = process.env.JWT_SECRET;
if (!W || !SECRET) throw new Error('run via scripts/e2e/control-integration.sh');

const ids = {
  owner: '0e2e0000-0000-4000-8000-00000000000a',
  admin: '0e2e0000-0000-4000-8000-00000000000b',
  operator: '0e2e0000-0000-4000-8000-00000000000c',
  driver: '0e2e0000-0000-4000-8000-00000000000d',
  root: '0e2e0000-0000-4000-8000-00000000000e',
  colleague: '0e2e0000-0000-4000-8000-00000000000f',
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (sub) => {
  const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${head}.${createHmac('sha256', SECRET).update(head).digest('base64url')}`;
};
const tokens = Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, jwt(v)]));

const passed = [];
const failed = [];
const check = (ok, what) => {
  (ok ? passed : failed).push(what);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(who, method, path, body) {
  const res = await fetch(W + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, data };
}

/** A scripted OCPP 1.6J charger. It answers server CALLs only when told to. */
function charger(identity) {
  const ws = new WebSocket(`${W.replace(/^http/, 'ws')}/ocpp/${encodeURIComponent(identity)}`, ['ocpp1.6']);
  const inbox = [];
  const waiting = new Map();
  ws.onmessage = (m) => {
    const f = JSON.parse(String(m.data));
    if (f[0] === 3 || f[0] === 4) waiting.get(f[1])?.(f);
    else if (f[0] === 2) inbox.push(f);
  };
  const open = new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('charger socket failed'));
  });
  let n = 0;
  return {
    open,
    protocol: () => ws.protocol,
    send(action, payload) {
      const id = `c${++n}`;
      return new Promise((res) => {
        waiting.set(id, res);
        ws.send(JSON.stringify([2, id, action, payload]));
      });
    },
    async nextCall(action, ms = 10_000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const i = inbox.findIndex((f) => f[2] === action);
        if (i >= 0) return inbox.splice(i, 1)[0];
        await sleep(100);
      }
      return null;
    },
    reply: (f, payload) => ws.send(JSON.stringify([3, f[1], payload])),
    close: () => ws.close(1000),
  };
}

async function waitCommand(who, id, ms = 10_000) {
  const end = Date.now() + ms;
  let r;
  while (Date.now() < end) {
    r = await call(who, 'GET', `/api/control/commands/${id}`);
    if (r.status === 200 && r.data.status !== 'pending') return r.data;
    await sleep(300);
  }
  return r?.data;
}

const STATION = {
  name: 'E2E Control Hub',
  address: 'Km 7 McArthur Hwy',
  city: 'Davao City',
  lat: 7.07,
  lng: 125.6,
  is24h: true,
  chargers: [{ vendor: 'E2E', model: 'Scripted-1', connectors: [{ type: 'Type2', current: 'AC', powerKw: 22, pricePerKwh: 24 }] }],
  idempotencyKey: 'e2e-control-0001',
};

// 1. Owner onboarding and approval.
let r = await call('owner', 'POST', '/api/owner/apply', { businessName: 'E2E Charging Co', contactEmail: 'owner@e2e.test' });
check(r.status === 200 && r.data.application?.status === 'pending', `owner applies → pending (${r.status})`);
r = await call('owner', 'POST', '/api/stations', STATION);
check(r.status === 403, `pending owner cannot create a station (${r.status})`);
r = await call('operator', 'POST', `/api/admin/owner-applications/${ids.owner}`, { approve: true });
check(r.status === 403, `operator cannot approve an owner (${r.status})`);
r = await call('admin', 'GET', '/api/admin/owner-applications');
check(r.status === 200 && JSON.stringify(r.data).includes(ids.owner), 'admin sees the pending application');
r = await call('admin', 'POST', `/api/admin/owner-applications/${ids.owner}`, { approve: true });
check(r.status === 200 && r.data.status === 'approved', `admin approves the owner (${r.status})`);

// 1b. Directory of stations not on AChargeX (0032): real Worker, PostgREST and SQL together. The station is made up.
{
  const dir = '/api/control/directory';
  const file = { source: 'osm', format: 'csv', filename: 'test.csv', text: 'id,name,operator,latitude,longitude,connector_type,power_kw\nt1,Test Directory Hub,Volt Test,7.08,125.62,CCS2,60\nt2,,,,,,\n' };
  r = await call('operator', 'POST', `${dir}/import`, file);
  check(r.status === 403, `operator cannot import a list (${r.status})`);
  r = await call('admin', 'POST', `${dir}/import`, { ...file, source: 'doe-evindustry' });
  check(r.status === 409 && /permission/.test(r.data.error), `the DOE source is refused without permission (${r.status})`);
  r = await call('admin', 'POST', `${dir}/import`, file);
  check(r.status === 200 && r.data.dryRun === true && r.data.created === 1 && r.data.rejected === 1, `an import is only a check by default (${r.status})`);
  r = await call('driver', 'GET', '/api/directory');
  check(r.status === 200 && r.data.stations.length === 0 && r.data.sources.some((x) => x.id === 'osm' && x.imported === false), 'the check saved nothing');
  r = await call('admin', 'POST', `${dir}/import`, { ...file, dryRun: false });
  check(r.status === 200 && r.data.created === 1, `admin imports the list (${r.status})`);
  r = await call('driver', 'GET', '/api/directory');
  const hub = r.data.stations?.[0];
  check(hub?.name === 'Test Directory Hub' && hub.connectors[0].powerKw === 60 && hub.verification === 'source_listed', 'a driver sees the listed station');
  r = await call('driver', 'GET', '/api/stations');
  check(r.status === 200 && !JSON.stringify(r.data).includes('Test Directory Hub'), 'it is not among the AChargeX stations');
  r = await call('driver', 'POST', '/api/directory/reports', { kind: 'correction', stationId: hub.id, fields: { city: 'Davao City' }, message: 'City was missing' });
  check(r.status === 200 && r.data.status === 'pending', `driver sends a correction (${r.status})`);
  r = await call('operator', 'GET', dir);
  const rep = r.data.reports?.[0];
  check(r.status === 200 && rep?.fields.city === 'Davao City' && r.data.logs.length === 1, 'operator sees the report and the import log');
  r = await call('admin', 'POST', `${dir}/reports/${rep.id}`, { approve: true });
  check(r.status === 200, `admin approves it (${r.status})`);
  r = await call('operator', 'GET', `${dir}/stations?q=davao&source=osm&offset=0&limit=50`);
  check(r.status === 200 && r.data.total === 1 && r.data.rows[0].city === 'Davao City', 'the correction is applied and found by search');
  r = await call('admin', 'POST', `${dir}/stations/${hub.id}`, { action: 'verify', note: 'Operator confirmed by letter in a test' });
  check(r.status === 200 && r.data.verification === 'operator_verified', `admin marks it as confirmed (${r.status})`);
  r = await call('admin', 'POST', `${dir}/sync`, { source: 'osm' });
  check(r.status === 409, `a source without a feed cannot be synced (${r.status})`);
  r = await call('admin', 'POST', `${dir}/sources`, { id: 'osm', name: 'OpenStreetMap', licenseStatus: 'denied' });
  check(r.status === 200, `admin takes back a permission (${r.status})`);
  r = await call('driver', 'GET', '/api/directory');
  check(r.status === 200 && r.data.stations.length === 0, 'and its stations leave the map');
}

// 2. Station onboarding: server-generated identity and one-time password.
r = await call('owner', 'POST', '/api/stations', STATION);
check(r.status === 200 || r.status === 201, `approved owner creates the station (${r.status})`);
const station = r.data.station;
const cred = r.data.credentials?.[0];
check(!!station?.id && station.listingStatus === 'draft', 'station starts as a draft');
check(!!cred?.identity && /^AX-/.test(cred.identity) && typeof cred.password === 'string' && cred.password.length >= 20, 'charger identity and password generated by the server, shown once');
const identity = cred.identity;
const chargerId = station.chargers[0].id;
r = await call('owner', 'POST', '/api/stations', STATION);
check((r.status === 200 || r.status === 201) && r.data.station.id === station.id && !r.data.credentials?.some((c) => c.password), 'same idempotency key replays the station without a password');

const inFind = async () => {
  const l = await call('driver', 'GET', '/api/stations');
  return l.data?.find?.((s) => s.id === station.id);
};
check(!(await inFind()), 'draft station is not in Find');

// 3. Review and approval.
r = await call('owner', 'POST', `/api/stations/${station.id}/status`, { to: 'approved' });
check(r.status === 403 || r.status === 409, `owner cannot approve their own station (${r.status})`);
r = await call('owner', 'POST', `/api/stations/${station.id}/status`, { to: 'pending' });
check(r.status === 200, `owner submits for review (${r.status})`);
r = await call('operator', 'POST', `/api/stations/${station.id}/status`, { to: 'approved' });
check(r.status === 403 || r.status === 404, `operator cannot approve a station (${r.status})`);
r = await call('admin', 'POST', `/api/stations/${station.id}/status`, { to: 'approved' });
check(r.status === 200, `admin approves the station (${r.status})`);
let found = await inFind();
check(!!found && found.listingStatus === 'approved', 'approved station is visible in Find');
check(!!found && found.chargers.every((c) => !c.commissioned), 'Find shows the charger as not yet commissioned');

// 4. The charger connects; commissioning needs a boot on this connection.
r = await call('admin', 'POST', `/api/stations/${station.id}/chargers/${chargerId}/commission`);
check(r.status === 409, `commissioning refused before the charger has connected (${r.status})`);
const cp = charger(identity);
await cp.open;
check(cp.protocol() === 'ocpp1.6', 'charger connected with subprotocol ocpp1.6');
const boot = await cp.send('BootNotification', { chargePointVendor: 'E2E', chargePointModel: 'Scripted-1', firmwareVersion: '1.0.0' });
check(boot[0] === 3 && boot[2].status === 'Accepted', 'BootNotification accepted');
const st = await cp.send('StatusNotification', { connectorId: 1, errorCode: 'NoError', status: 'Available', timestamp: new Date().toISOString() });
check(st[0] === 3, 'StatusNotification answered');
await sleep(500);
r = await call('owner', 'GET', `/api/stations/${station.id}/chargers/${chargerId}/connection`);
check(r.status === 200 && r.data.live?.connected === true && r.data.live?.bootedThisConnection === true && !('password' in r.data), 'owner sees the charger connected and booted, with no password in the card');
r = await call('admin', 'POST', `/api/stations/${station.id}/chargers/${chargerId}/commission`);
check(r.status === 200, `admin commissions the booted charger (${r.status})`);
found = await inFind();
check(!!found && found.chargers.some((c) => c.ocppIdentity === identity && c.commissioned && c.connected), 'Find shows the station with a commissioned, connected charger');
check(!!found && found.connectors?.some?.((k) => k.status === 'Available'), 'Find shows the connector Available from StatusNotification');

// 5. Remote commands: pending until the charger answers.
r = await call('operator', 'POST', `/api/control/chargers/${identity}/commands`, { command: 'reset', params: { kind: 'soft' } });
check(r.status === 403, `operator cannot reset (admin only) (${r.status})`);
const resetId = randomUUID();
r = await call('admin', 'POST', `/api/control/chargers/${identity}/commands`, { id: resetId, command: 'reset', params: { kind: 'soft' } });
check(r.status === 200 && r.data.status === 'pending', `reset is pending after dispatch, before the charger answers (${r.data?.status})`);
const resetCall = await cp.nextCall('Reset');
check(!!resetCall && resetCall[1] === resetId && resetCall[3].type === 'Soft', 'charger received Reset {type: Soft} with the command id');
r = await call('admin', 'GET', `/api/control/commands/${resetId}`);
check(r.data?.status === 'pending', 'still pending while the charger has not replied');
cp.reply(resetCall, { status: 'Accepted' });
let cmd = await waitCommand('admin', resetId);
check(cmd?.status === 'Accepted' && !!cmd.completedAt, `reset Accepted from the charger's CALLRESULT (${cmd?.status})`);
r = await call('admin', 'POST', `/api/control/chargers/${identity}/commands`, { id: resetId, command: 'reset', params: { kind: 'soft' } });
check(r.status === 200 && r.data.status === 'Accepted' && !(await cp.nextCall('Reset', 800)), 'retrying the same command id sends nothing again');

// ChangeAvailability (0021): operators may take a charger out of service; "Scheduled" is kept.
const avlId = randomUUID();
r = await call('operator', 'POST', `/api/control/chargers/${identity}/commands`, { id: avlId, command: 'availability', params: { connectorId: 0, type: 'Inoperative' } });
check(r.status === 200 && r.data.status === 'pending', `operator availability command pending (${r.status} ${r.data?.status})`);
const avlCall = await cp.nextCall('ChangeAvailability');
check(!!avlCall && avlCall[3].connectorId === 0 && avlCall[3].type === 'Inoperative', 'charger received ChangeAvailability {0, Inoperative}');
cp.reply(avlCall, { status: 'Scheduled' });
cmd = await waitCommand('operator', avlId);
check(cmd?.status === 'Accepted' && cmd.detail?.charger === 'Scheduled', `Scheduled recorded as accepted with the charger's word (${cmd?.status} ${JSON.stringify(cmd?.detail)})`);

// Owner takes their own charger back into service (0022); a driver cannot.
r = await call('driver', 'POST', `/api/stations/${station.id}/chargers/${chargerId}/availability`, { type: 'Operative' });
check(r.status === 404, `driver cannot change availability (${r.status})`);
const ownAvl = randomUUID();
r = await call('owner', 'POST', `/api/stations/${station.id}/chargers/${chargerId}/availability`, { id: ownAvl, type: 'Operative' });
check(r.status === 200 && r.data.status === 'pending', `owner availability pending until the charger answers (${r.status} ${r.data?.status})`);
const ownCall = await cp.nextCall('ChangeAvailability');
check(!!ownCall && ownCall[3].type === 'Operative' && ownCall[3].connectorId === 0, 'charger received the owner\'s ChangeAvailability {0, Operative}');
cp.reply(ownCall, { status: 'Rejected' });
let ownCmd;
for (let i = 0; i < 20; i++) {
  ownCmd = (await call('owner', 'GET', `/api/owner/commands/${ownAvl}`)).data;
  if (ownCmd?.status && ownCmd.status !== 'pending') break;
  await new Promise((res) => setTimeout(res, 250));
}
check(ownCmd?.status === 'Rejected', `a Rejected answer is shown as Rejected, never success (${ownCmd?.status})`);

const cfgId = randomUUID();
r = await call('admin', 'POST', `/api/control/chargers/${identity}/commands`, { id: cfgId, command: 'setConfig', params: { key: 'HeartbeatInterval', value: '120' } });
const cfgCall = await cp.nextCall('ChangeConfiguration');
check(!!cfgCall && cfgCall[3].key === 'HeartbeatInterval' && cfgCall[3].value === '120', 'charger received ChangeConfiguration');
cp.reply(cfgCall, { status: 'Rejected' });
cmd = await waitCommand('admin', cfgId);
check(cmd?.status === 'Rejected', `charger's Rejected is reported as Rejected (${cmd?.status})`);

const getId = randomUUID();
r = await call('operator', 'POST', `/api/control/chargers/${identity}/commands`, { id: getId, command: 'getConfig' });
check(r.status === 200 && r.data.status === 'pending', 'operator may read configuration');
const getCall = await cp.nextCall('GetConfiguration');
cp.reply(getCall, { configurationKey: [{ key: 'HeartbeatInterval', readonly: false, value: '30' }], unknownKey: [] });
cmd = await waitCommand('operator', getId);
check(cmd?.status === 'Accepted' && JSON.stringify(cmd.detail).includes('HeartbeatInterval'), 'GetConfiguration result stored from the charger reply');

r = await call('admin', 'GET', `/api/control/chargers/${identity}`);
check(r.status === 200 && r.data.live.connected === true && r.data.commands.some((c) => c.id === resetId && c.status === 'Accepted'), 'charger detail lists the confirmed reset');
{
  const text = JSON.stringify(r.data.log ?? []);
  check(text.includes('BootNotification') && text.includes('GetConfiguration') && !text.includes('Heartbeat\\",{}'), 'charger detail shows the last messages, without heartbeats');
}
// This Worker runs in dev mode, which skips the registry lookup, so the report is sent directly (auth.test.ts covers the Worker's side).
await fetch(`${process.env.REST}/rpc/ocpp_worker_unregistered`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: process.env.WORKER_TOKEN, p_identity: 'CP-NOT-REGISTERED' }) });
r = await call('operator', 'GET', '/api/control/overview');
check(r.data.unregistered?.some((u) => u.identity === 'CP-NOT-REGISTERED'), 'an unregistered charger is listed for operators');

// 6. Offline: nothing is reported as delivered.
cp.close();
await sleep(800);
const offId = randomUUID();
r = await call('admin', 'POST', `/api/control/chargers/${identity}/commands`, { id: offId, command: 'reset', params: { kind: 'soft' } });
check(r.status === 200 && ['offline', 'dispatch_failed'].includes(r.data.status), `reset to a disconnected charger is ${r.data?.status}, never Accepted`);
r = await call('admin', 'GET', `/api/control/chargers/${identity}`);
check(r.data?.live?.connected === false && r.data?.charger?.connected === false, 'charger detail shows offline after the socket closed');

// 7. Audit trail.
r = await call('operator', 'GET', '/api/control/audit');
check(r.status === 403, `operator cannot read the audit log (${r.status})`);
r = await call('admin', 'GET', '/api/control/audit');
const actions = (r.data ?? []).map((a) => a.action);
check(r.status === 200 && ['owner.approve', 'station.approved', 'charger.commission'].every((a) => actions.some((x) => x.includes(a.split('.')[1]))), `audit has owner approval, station approval and commissioning (${[...new Set(actions)].join(', ')})`);
check(actions.filter((a) => /command/.test(a)).length >= 3, 'audit has the remote commands');

// 8. Garage (migration 0011) through PostgREST with real JWTs: RLS is the only access rule.
r = await call('driver', 'POST', '/api/vehicles', { make: 'BYD', model: 'Dolphin', connectors: ['CCS2', 'Type2'], batteryKwh: 44.9, userId: ids.owner });
check(r.status === 200 && r.data.userId === ids.driver && r.data.isSelected === true, `driver adds a vehicle; the owner id in the body is ignored (${r.status})`);
const vehicleId = r.data?.id;
r = await call('driver', 'PATCH', `/api/vehicles/${vehicleId}`, { make: 'Nissan', model: 'Leaf', bodyType: 'hatch', plate: 'NAB 1234', batteryKwh: null });
check(r.status === 200 && r.data.make === 'Nissan' && r.data.model === 'Leaf' && r.data.plate === 'NAB 1234' && r.data.batteryKwh === undefined, `driver changes the car and its plate number (${r.status})`);
r = await call('owner', 'PATCH', `/api/vehicles/${vehicleId}`, { make: 'Hacked' });
check(r.status === 404, `another user cannot change the driver's car (${r.status})`);
r = await call('driver', 'POST', '/api/vehicles', { make: 'Tesla', model: 'Model 3', connectors: ['CCS2'] });
const second = r.data?.id;
r = await call('driver', 'PATCH', `/api/vehicles/${second}`, { isSelected: true });
r = await call('driver', 'GET', '/api/vehicles');
check(r.status === 200 && r.data.length === 2 && r.data.filter((v) => v.isSelected).map((v) => v.id).join() === second, 'exactly one selected vehicle after switching');
r = await call('owner', 'GET', '/api/vehicles');
check(r.status === 200 && r.data.length === 0, 'another user sees none of the driver\'s vehicles');
r = await call('owner', 'DELETE', `/api/vehicles/${vehicleId}`);
check(r.status === 404, `another user cannot delete the driver's vehicle (${r.status})`);
r = await call('driver', 'DELETE', `/api/vehicles/${second}`);
r = await call('driver', 'GET', '/api/vehicles');
check(r.data?.length === 1 && r.data[0].id === vehicleId && r.data[0].isSelected === true, 'deleting the selected vehicle selects the remaining one');

// 9. Payments (migration 0012) with the sandbox gateway: checkout → signed webhook → RemoteStart →
//    charge → stop → settlement job → unused prepayment refunded → admin refund queued → refunded.
const RETURN = 'http://localhost:5173/session/{sessionId}';
const runJobs = async () => (await fetch(`${W}/__scheduled?cron=*/5+*+*+*+*`)).status;
const detailOf = async (id) => (await call('driver', 'GET', `/api/sessions/${id}`)).data;
// scheduled() runs the jobs in ctx.waitUntil, so /__scheduled answers before they finish: poll.
const detailWhen = async (id, ok, ms = 8000) => {
  let d;
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { d = await detailOf(id); if (ok(d)) break; }
  return d;
};
const cp2 = charger(identity);
await cp2.open;
await cp2.send('BootNotification', { chargePointVendor: 'E2E', chargePointModel: 'Scripted-1' });
await cp2.send('StatusNotification', { connectorId: 1, errorCode: 'NoError', status: 'Available', timestamp: new Date().toISOString() });
await sleep(300);
const connectorId = (await inFind())?.connectors?.[0]?.id;
r = await call(null, 'GET', '/api/config');
check(r.data?.paymentProviders?.some((p) => p.id === 'gcash' && p.isDemo && p.mode === 'sandbox'), 'config offers GCash as a DEMO sandbox method');
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 100, provider: 'gcash', idempotencyKey: 'e2e-pay-0001', returnUrl: RETURN });
const sess = r.data;
check(r.status === 200 && sess.state === 'authorizing' && /\/pay\/sandbox\/sbx_/.test(sess.checkoutUrl ?? ''), `gateway start: authorizing with a sandbox checkout (${r.status} ${sess?.state})`);
check(!(await cp2.nextCall('RemoteStartTransaction', 800)), 'no RemoteStart before payment');
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 100, provider: 'gcash', idempotencyKey: 'e2e-pay-0001', returnUrl: RETURN });
check(r.data?.id === sess.id && r.data?.checkoutUrl === sess.checkoutUrl, 'replay returns the same session and checkout');
const page = await fetch(sess.checkoutUrl);
const html = await page.text();
check(page.status === 200 && html.includes('DEMO') && html.includes('₱100.00'), 'sandbox checkout page shows DEMO and ₱100.00');
const forged = await fetch(`${W}/api/payments/webhook/sandbox`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AChargeX-Sandbox-Signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}` },
  body: JSON.stringify({ id: 'sbx_ev_forged', type: 'payment.paid', data: { reference: new URL(sess.checkoutUrl).pathname.split('/').pop(), amount: 10000, currency: 'PHP' } }) });
check(forged.status === 401, `forged webhook refused (${forged.status})`);
check((await detailOf(sess.id))?.session?.state === 'authorizing', 'forged webhook changed nothing');
const pay = await fetch(sess.checkoutUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'outcome=paid', redirect: 'manual' });
check(pay.status === 303 && pay.headers.get('location') === `http://localhost:5173/session/${sess.id}`, `Pay → 303 back to the app session (${pay.status})`);
const rs = await cp2.nextCall('RemoteStartTransaction');
check(!!rs && rs[3].connectorId === 1 && typeof rs[3].idTag === 'string', 'paid webhook → charger receives RemoteStartTransaction');
cp2.reply(rs, { status: 'Accepted' });
const again = await fetch(sess.checkoutUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'outcome=paid', redirect: 'manual' });
check(again.status === 303 && !(await cp2.nextCall('RemoteStartTransaction', 800)), 'paying again sends no second RemoteStart');
const stx = await cp2.send('StartTransaction', { connectorId: 1, idTag: rs[3].idTag, meterStart: 1000, timestamp: new Date().toISOString() });
const tx = stx[2]?.transactionId;
check(stx[2]?.idTagInfo?.status === 'Accepted', 'StartTransaction accepted for the paid session');
await cp2.send('MeterValues', { connectorId: 1, transactionId: tx, meterValue: [{ timestamp: new Date().toISOString(), sampledValue: [{ value: '2000', measurand: 'Energy.Active.Import.Register', unit: 'Wh' }] }] });
let d = await detailOf(sess.id);
check(d?.session?.state === 'charging' && d.session.costPhp === 24 && d.payment?.state === 'authorized', `charging at ₱24.00 with the payment authorized (${d?.session?.state}, ${d?.session?.costPhp})`);
await cp2.send('StopTransaction', { transactionId: tx, meterStop: 3000, timestamp: new Date().toISOString(), reason: 'Local' });
d = await detailOf(sess.id);
check(d?.session?.state === 'completed' && d.session.costPhp === 48 && d.payment?.state === 'authorized' && d.payment.settleAmount === 48, `stopped at ₱48.00; settlement of ₱48.00 queued (${d?.payment?.state})`);
r = await call('admin', 'GET', '/api/control/reconciliation');
// demo_on_live_charger (0025) is informational and expected here: this stack runs with allow_demo_on_live on.
check(r.status === 200 && !r.data.some((x) => x.paymentId === d.payment.id && x.kind !== 'demo_on_live_charger'), 'a settlement queued < 1 h is not flagged');
// Owner ledger (0027): terms first, then the same job posts the sale.
const OWNER_ID = '0e2e0000-0000-4000-8000-00000000000a';
r = await call('operator', 'POST', `/api/control/owners/${OWNER_ID}/terms`, { commissionPercent: 10, feeBearer: 'owner', holdDays: 0, minPayout: 20, account: 'BPI 1234' });
check(r.status === 403, `operator cannot set owner terms (${r.status})`);
r = await call('admin', 'POST', `/api/control/owners/${OWNER_ID}/terms`, { commissionPercent: 10, feeBearer: 'owner', holdDays: 0, minPayout: 20, account: 'BPI 1234' });
check(r.status === 200, `admin sets owner terms (${r.status})`);
check((await runJobs()) === 200, 'scheduled payment jobs ran');
// The job queues the refund and then sends it, so wait for its final state; the check below still decides.
d = await detailWhen(sess.id, (x) => x?.payment?.state === 'captured' && x.payment.refunds?.[0]?.state === 'succeeded');
check(d?.payment?.state === 'captured' && d.payment.capturedAmount === 48, `captured ₱48.00 (${d?.payment?.state} ${d?.payment?.capturedAmount})`);
check(d?.payment?.refunds?.length === 1 && d.payment.refunds[0].kind === 'unused_prepayment' && d.payment.refunds[0].amount === 52 && d.payment.refunds[0].state === 'succeeded', 'unused ₱52.00 prepayment refunded by the job');
const earningsWhen = async (ok) => {
  let e;
  for (const end = Date.now() + 8000; Date.now() < end; await sleep(200)) { e = (await call('owner', 'GET', '/api/owner/earnings')).data; if (ok(e)) break; }
  return e;
};
let earn = await earningsWhen((e) => e?.demoBalance === 43.2);
check(earn?.demoBalance === 43.2 && earn.available === 0, `owner ledger: ₱48.00 sale − 10% commission = ₱43.20, DEMO only (${earn?.demoBalance}, real ${earn?.available})`);
r = await call('admin', 'POST', '/api/control/payouts', {});
check(r.status >= 400 && r.status < 500, `payouts are switched off (${r.status} ${r.data?.error})`);
r = await call('operator', 'POST', `/api/control/payments/${d.payment.id}/refund`, { amount: 5, reason: 'E2E goodwill', idempotencyKey: 'e2e-refund-0001' });
check(r.status === 403, `operator cannot refund (${r.status})`);
r = await call('admin', 'POST', `/api/control/payments/${d.payment.id}/refund`, { amount: 48.01, reason: 'E2E goodwill', idempotencyKey: 'e2e-refund-0001' });
check(r.status === 400, `refund above the captured amount refused (${r.status})`);
r = await call('admin', 'POST', `/api/control/payments/${d.payment.id}/refund`, { amount: 5, reason: 'E2E goodwill', idempotencyKey: 'e2e-refund-0002' });
check(r.status === 200 && r.data.state === 'requested', `admin refund ₱5.00 queued for the gateway (${r.data?.state})`);
r = await call('admin', 'POST', `/api/control/payments/${d.payment.id}/refund`, { amount: 5, reason: 'E2E goodwill', idempotencyKey: 'e2e-refund-0002' });
check(r.status === 200 && r.data.created === false, 'the same refund key does not refund twice');
await runJobs();
d = await detailWhen(sess.id, (x) => x?.payment?.state === 'partially_refunded');
check(d?.payment?.state === 'partially_refunded' && d.payment.refunds.some((x) => x.kind === 'refund' && x.amount === 5 && x.state === 'succeeded'), `admin refund processed → partially_refunded (${d?.payment?.state})`);
earn = await earningsWhen((e) => e?.demoBalance === 38.7);
check(earn?.demoBalance === 38.7, `owner ledger: ₱5.00 refund taken back, ₱0.50 commission returned (${earn?.demoBalance})`);
r = await call('admin', 'GET', '/api/control/payments');
const row = r.data?.find?.((p) => p.id === d.payment.id);
check(!!row && row.refundable === 43 && !('provider_ref' in row) && !('checkoutUrl' in row && row.checkoutUrl), 'Control payments: refundable ₱43.00, no provider reference');
r = await call('admin', 'GET', '/api/control/audit');
check(['payment.paid', 'payment.captured', 'refund.succeeded', 'payment.refund'].every((a) => r.data.some((x) => x.action === a)), 'audit has paid, captured, refund queued and refund succeeded');

// Cancel while waiting for payment, then a late payment is returned in full.
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 60, provider: 'maya', idempotencyKey: 'e2e-pay-0002', returnUrl: RETURN });
const s2 = r.data;
r = await call('driver', 'POST', `/api/sessions/${s2.id}/stop`);
check(r.status === 200 && r.data.state === 'cancelled', `authorizing session cancelled by the driver (${r.data?.state})`);
const late = await fetch(s2.checkoutUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'outcome=paid', redirect: 'manual' });
check(late.status === 303 && !(await cp2.nextCall('RemoteStartTransaction', 800)), 'late payment after cancel starts nothing');
await runJobs();
d = await detailWhen(s2.id, (x) => x?.payment?.state === 'voided' && x.payment.refunds?.[0]?.state === 'succeeded');
check(d?.payment?.state === 'voided' && d.payment.refunds?.[0]?.amount === 60 && d.payment.refunds[0].state === 'succeeded', `late payment returned in full (${d?.payment?.state})`);

// Failed payment cancels the session.
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 30, provider: 'card', idempotencyKey: 'e2e-pay-0003', returnUrl: RETURN });
const s3 = r.data;
await fetch(s3.checkoutUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'outcome=failed', redirect: 'manual' });
d = await detailOf(s3.id);
check(d?.session?.state === 'cancelled' && d.payment?.state === 'failed', `failed payment → session cancelled (${d?.session?.state}/${d?.payment?.state})`);
// The money arrives anyway (0028): all of it goes back without staff, and nothing starts.
await fetch(s3.checkoutUrl, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'outcome=paid', redirect: 'manual' });
check(!(await cp2.nextCall('RemoteStartTransaction', 800)), 'payment after failure starts nothing');
await runJobs();
d = await detailWhen(s3.id, (x) => x?.payment?.state === 'voided' && x.payment.refunds?.[0]?.state === 'succeeded');
check(d?.payment?.state === 'voided' && d.payment.refunds?.length === 1 && d.payment.refunds[0].amount === 30 && d.payment.refunds[0].state === 'succeeded' && /returned in full/.test(d.session.error ?? ''),
  `payment after failure returned in full, and the driver is told (${d?.payment?.state}, ${d?.session?.error})`);
// Reconciliation (0025) after the paid, late-paid-after-cancel and failed paths: none of them is money kept on an
// unfinished session or refunds above a capture. This stack runs with allow_demo_on_live on, so every sandbox
// session on the (non CF-TEST) charger is listed as demo_on_live_charger, including the charged one.
r = await call('admin', 'GET', '/api/control/reconciliation');
const bad0025 = r.status === 200 ? r.data.filter((x) => ['captured_without_completed_session', 'refunds_exceed_capture'].includes(x.kind)) : null;
check(r.status === 200 && bad0025.length === 0, `0025: no money kept on unfinished sessions, no refunds above capture (${r.status}, ${JSON.stringify(bad0025?.map((x) => x.kind))})`);
const demoLive = r.status === 200 ? r.data.filter((x) => x.kind === 'demo_on_live_charger') : [];
check(demoLive.some((x) => x.sessionId === sess.id) && demoLive.every((x) => x.isDemo === true && !/^CF-TEST-/.test(x.chargerIdentity)),
  `0025: sandbox sessions on the real charger are listed as DEMO on a real charger (${demoLive.length})`);
// 10. RFID cards (migration 0013): a card alone never starts; "tap my card" with a DEMO hold does.
r = await call('driver', 'POST', '/api/id-tags', { tag: '04:e2:e2:01', label: 'E2E card' });
const card = r.data;
check(r.status === 200 && card.tag === '04E2E201' && card.created === true, `driver links a card (${r.status})`);
r = await call('owner', 'POST', '/api/id-tags', { tag: '04E2E201' });
check(r.status === 409, `another account cannot link the same card (${r.status})`);
let a = await cp2.send('Authorize', { idTag: '04e2e201' });
check(a[2]?.idTagInfo?.status === 'Invalid', 'the card alone on a live charger → Invalid');
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 100, provider: 'demo', idempotencyKey: 'e2e-card-0001', startMode: 'card', idTagId: card.id });
const cs = r.data;
check(r.status === 200 && cs.state === 'starting' && cs.startMode === 'card' && !!cs.cardTapExpiresAt && !JSON.stringify(cs).includes('04E2E201'),
  `tap my card: session waits for the card, card number not echoed (${r.status} ${cs?.state})`);
check(!(await cp2.nextCall('RemoteStartTransaction', 800)), 'no RemoteStart for a card start');
a = await cp2.send('Authorize', { idTag: '04e2e201' });
check(a[2]?.idTagInfo?.status === 'Accepted', 'tap → Authorize Accepted');
const cstx = await cp2.send('StartTransaction', { connectorId: 1, idTag: '04E2E201', meterStart: 5000, timestamp: new Date().toISOString() });
check(cstx[2]?.idTagInfo?.status === 'Accepted', 'StartTransaction with the card → Accepted');
d = await detailOf(cs.id);
check(d?.session?.state === 'charging', `the armed session is charging (${d?.session?.state})`);
r = await call('driver', 'DELETE', `/api/id-tags/${card.id}`);
check(r.status === 409, `a card in use cannot be removed (${r.status})`);
await cp2.send('StopTransaction', { transactionId: cstx[2].transactionId, meterStop: 6000, timestamp: new Date().toISOString(), reason: 'Local' });
d = await detailOf(cs.id);
check(d?.session?.state === 'completed' && d.payment?.state === 'captured' && d.payment.capturedAmount === 24, `card session settled from the meter: ₱24.00 captured (${d?.payment?.state} ${d?.payment?.capturedAmount})`);
r = await call('driver', 'PATCH', `/api/id-tags/${card.id}`, { status: 'blocked' });
check(r.status === 200 && r.data.status === 'blocked', 'driver blocks the card');
a = await cp2.send('Authorize', { idTag: '04E2E201' });
check(a[2]?.idTagInfo?.status === 'Blocked', 'blocked card → Authorize Blocked');
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 100, provider: 'demo', idempotencyKey: 'e2e-card-0002', startMode: 'card', idTagId: card.id });
check(r.status === 200 && r.data.state === 'failed' && !(await cp2.nextCall('RemoteStartTransaction', 800)), `blocked card cannot arm a session: failed, hold released, no RemoteStart (${r.data?.state})`);
// Admin hold (0014): support blocks a reported card; the driver cannot lift it.
r = await call('driver', 'PATCH', `/api/id-tags/${card.id}`, { status: 'active' });
check(r.status === 200 && r.data.status === 'active', 'driver turns the card back on');
r = await call('operator', 'POST', '/api/control/id-tags/block', { tag: '04:E2:E2:01', blocked: true, reason: 'E2E reported stolen' });
check(r.status === 403, `operator cannot block a card (admin only) (${r.status})`);
r = await call('admin', 'POST', '/api/control/id-tags/block', { tag: '04:E2:E2:01', blocked: true, reason: 'E2E reported stolen' });
check(r.status === 200 && r.data.adminBlocked === true && r.data.cardEnding === 'E201' && !JSON.stringify(r.data).includes('04E2E201'), `admin blocks the card, number not echoed (${r.status})`);
a = await cp2.send('Authorize', { idTag: '04E2E201' });
check(a[2]?.idTagInfo?.status === 'Blocked', 'admin-blocked card → Authorize Blocked');
r = await call('driver', 'PATCH', `/api/id-tags/${card.id}`, { status: 'active' });
check(r.status === 409 && /blocked by AChargeX support/.test(JSON.stringify(r.data)), `driver cannot turn on an admin-blocked card (${r.status} ${r.data?.error ?? ''})`);
r = await call('admin', 'POST', '/api/control/id-tags/block', { tag: '04E2E201', blocked: false, reason: 'E2E card found' });
check(r.status === 200 && r.data.adminBlocked === false && r.data.status === 'blocked', `admin lifts the hold; the card stays blocked (${r.data?.status})`);
r = await call('admin', 'GET', '/api/control/audit');
check(r.status === 200 && r.data.some((x) => x.action === 'id_tag.admin_block') && !JSON.stringify(r.data).includes('04E2E201'), 'audit has the admin block, never the full card number');
r = await call('driver', 'GET', '/api/id-tags');
check(r.status === 200 && r.data.length === 1, 'driver lists their card');
r = await call('owner', 'GET', '/api/id-tags');
check(r.status === 200 && r.data.length === 0, 'another account sees none');

// 11. Reservations (migration 0015): free reservation, ReserveNow, held only after the charger answers.
await cp2.send('StatusNotification', { connectorId: 1, errorCode: 'NoError', status: 'Available', timestamp: new Date().toISOString() });
await sleep(300);
r = await call('driver', 'POST', '/api/reservations', { connectorId, idempotencyKey: 'e2e-resv-0001' });
const rv = r.data;
check(r.status === 200 && rv.state === 'requested' && rv.feePhp === 0 && !/AR[0-9A-F]{12}/.test(JSON.stringify(rv)), `reserve: requested, no idTag leaked (${r.status} ${rv?.state})`);
const rn = await cp2.nextCall('ReserveNow');
check(rn && /^AR[0-9A-F]{12}$/.test(rn[3]?.idTag) && rn[3].connectorId === 1 && rn[3].reservationId >= 1001, 'charger gets ReserveNow with the reservation idTag');
r = await call('driver', 'GET', '/api/reservations');
check(r.data?.[0]?.state === 'requested', 'still requested until the charger answers');
cp2.reply(rn, { status: 'Accepted' });
await sleep(500);
r = await call('driver', 'GET', '/api/reservations');
check(r.data?.[0]?.state === 'active', `charger Accepted → active (${r.data?.[0]?.state})`);
r = await call('owner', 'POST', '/api/reservations', { connectorId, idempotencyKey: 'e2e-resv-0002' });
check(r.status === 409, `another account cannot reserve the held connector (${r.status})`);
r = await call('driver', 'POST', `/api/reservations/${rv.id}/cancel`);
check(r.status === 200 && r.data.state === 'active' && r.data.cancelRequested === true, 'cancel asks the charger; still active');
const cn = await cp2.nextCall('CancelReservation');
check(cn && cn[3].reservationId === rn[3].reservationId, 'charger gets CancelReservation');
cp2.reply(cn, { status: 'Accepted' });
await sleep(500);
r = await call('driver', 'GET', '/api/reservations');
check(r.data?.[0]?.state === 'cancelled', `charger answered → cancelled (${r.data?.[0]?.state})`);
r = await call('admin', 'GET', '/api/control/audit');
check(r.data?.some((x) => x.action === 'reservation.cancelled') && r.data?.some((x) => x.action === 'reservation.active'), 'audit has the reservation events');

// 12. Vouchers (migration 0016): admin creates, driver redeems at start, discount lowers the capture.
r = await call('driver', 'POST', '/api/control/vouchers', { code: 'E2E10OFF', kind: 'fixed', amount: 10, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
check(r.status === 403, `driver cannot create a voucher (${r.status})`);
r = await call('admin', 'POST', '/api/control/vouchers', { code: 'E2E10OFF', kind: 'fixed', amount: 10, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), maxRedemptions: 5 });
check(r.status === 200 && r.data.code === 'E2E10OFF', `admin creates a voucher (${r.status})`);
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 100, provider: 'demo', idempotencyKey: 'e2e-vch-0001', voucher: 'NOPE0000' });
check(r.status === 400 && /voucher/.test(r.data?.error ?? ''), `unknown code refused (${r.status} ${r.data?.error})`);
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 100, provider: 'demo', idempotencyKey: 'e2e-vch-0002', voucher: 'e2e10off' });
const vs = r.data;
check(r.status === 200 && vs.state === 'starting', `start with the voucher (${r.status} ${vs?.state})`);
const vrs = await cp2.nextCall('RemoteStartTransaction');
cp2.reply(vrs, { status: 'Accepted' });
const vtx = await cp2.send('StartTransaction', { connectorId: 1, idTag: vrs[3].idTag, meterStart: 10000, timestamp: new Date().toISOString() });
await cp2.send('StopTransaction', { transactionId: vtx[2].transactionId, meterStop: 12000, timestamp: new Date().toISOString(), reason: 'Local' });
d = await detailOf(vs.id);
check(d?.session?.costPhp === 48 && d.session.discountPhp === 10 && d.payment?.state === 'captured' && d.payment.capturedAmount === 38,
  `2 kWh = ₱48, voucher −₱10, captured ₱38 (${d?.session?.costPhp} ${d?.session?.discountPhp} ${d?.payment?.capturedAmount})`);
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 100, provider: 'demo', idempotencyKey: 'e2e-vch-0003', voucher: 'E2E10OFF' });
check(r.status === 400 && /already used/.test(r.data?.error ?? ''), `one use per driver (${r.status} ${r.data?.error})`);
r = await call('admin', 'GET', '/api/control/reconciliation');
check(r.status === 200 && !r.data.some((x) => x.kind === 'capture_differs_from_cost' && x.sessionId === vs.id), 'reconciliation agrees with cost − discount');
r = await call('admin', 'POST', '/api/control/vouchers/off', { code: 'E2E10OFF' });
check(r.status === 200 && r.data.active === false, 'admin switches it off');

// 13. Control tools (migration 0034): start for a driver, test charge, diagnostic file, alert emails, roles.
const cmdUrl = `/api/control/chargers/${identity}/commands`;
const now = () => new Date().toISOString();
await cp2.send('StatusNotification', { connectorId: 1, errorCode: 'NoError', status: 'Available', timestamp: now() });
r = await call('driver', 'POST', '/api/id-tags', { tag: '04E2E203' }); // 04E2E202 belongs to web-payments-sandbox.mjs, which runs next
const ctlCard = r.data;
r = await call('driver', 'POST', '/api/sessions', { connectorId, limitPhp: 100, provider: 'demo', idempotencyKey: 'e2e-ctl-0001', startMode: 'card', idTagId: ctlCard?.id });
const waits = r.data;
check(waits?.state === 'starting', `a driver's charge waits for the card (${r.status} ${waits?.state})`);
r = await call('driver', 'POST', cmdUrl, { command: 'startSession', params: { sessionId: waits.id } });
check(r.status === 403, `a driver cannot start through Control (${r.status})`);
r = await call('operator', 'POST', cmdUrl, { command: 'startSession', params: { sessionId: waits.id } });
check(r.status === 200 && r.data.status === 'pending' && !('send' in r.data), `operator starts it: pending (${r.status} ${r.data?.status ?? r.data?.error})`);
const opStart = r.data;
const ors = await cp2.nextCall('RemoteStartTransaction');
check(ors?.[3]?.connectorId === 1 && !!ors?.[3]?.idTag, 'the charger gets RemoteStart');
cp2.reply(ors, { status: 'Accepted' });
await sleep(500);
r = await call('operator', 'GET', `/api/control/commands/${opStart.id}`);
check(r.data?.status === 'pending', 'still pending when the charger only accepted the request');
const otx = await cp2.send('StartTransaction', { connectorId: 1, idTag: ors[3].idTag, meterStart: 20000, timestamp: now() });
r = { data: await waitCommand('operator', opStart.id) };
check(r.data?.status === 'Accepted', `Accepted once the charge runs (${r.data?.status})`);
await cp2.send('StopTransaction', { transactionId: otx[2].transactionId, meterStop: 21000, timestamp: now(), reason: 'Local' });
d = await detailOf(waits.id);
check(d?.session?.state === 'completed' && d.payment?.capturedAmount === 24, `the driver pays ₱24 for 1 kWh from the meter (${d?.session?.state} ${d?.payment?.capturedAmount})`);

r = await call('driver', 'DELETE', `/api/id-tags/${ctlCard.id}`);
check(r.status === 200, `the card can be removed after the charge (${r.status})`);
await cp2.send('StatusNotification', { connectorId: 1, errorCode: 'NoError', status: 'Available', timestamp: now() });
r = await call('operator', 'POST', cmdUrl, { command: 'testCharge', params: { connectorId: 1, limitPhp: 20 } });
check(r.status === 403, `an operator cannot start a test charge (${r.status})`);
r = await call('admin', 'POST', cmdUrl, { command: 'testCharge', params: { connectorId: 1, limitPhp: 20 } });
check(r.status === 200 && r.data.status === 'pending', `admin test charge: pending (${r.status} ${r.data?.status ?? r.data?.error})`);
const trs = await cp2.nextCall('RemoteStartTransaction');
cp2.reply(trs, { status: 'Rejected' });
const tdone = await waitCommand('admin', r.data.id);
check(tdone?.status === 'Rejected' && /Rejected/.test(tdone.detail?.message ?? ''), `the charger refused: Rejected with its answer (${tdone?.status} ${tdone?.detail?.message})`);

r = await call('admin', 'POST', cmdUrl, { command: 'diagnostics', params: { days: 1 } });
const gd = await cp2.nextCall('GetDiagnostics');
const loc = gd?.[3]?.location;
check(r.status === 200 && /\/ocpp-files\/[^/]+\/[0-9a-f]{32}\/$/.test(loc ?? ''), 'the charger gets GetDiagnostics with a one-time address');
cp2.reply(gd, { fileName: 'diag.log' });
await cp2.send('DiagnosticsStatusNotification', { status: 'Uploading' });
let up = await fetch(`${loc}diag.log`, { method: 'PUT', body: 'hello from the charger' });
check(up.status === 201, `the file is stored (${up.status})`);
up = await fetch(`${loc}diag.log`, { method: 'PUT', body: 'x' });
check(up.status === 404, `the address works once (${up.status})`);
await cp2.send('DiagnosticsStatusNotification', { status: 'Uploaded' });
check((await waitCommand('admin', r.data.id))?.status === 'Accepted', 'the request is Accepted from the charger answer');
r = await call('admin', 'GET', `/api/control/chargers/${identity}`);
check(r.data?.diagnostics?.state === 'received' && r.data.diagnostics.fileName === 'diag.log', 'Control shows that the file arrived');
check(!JSON.stringify(r.data).includes(loc.split('/')[5]), 'the upload address is masked in the message log');
const dl = (who) => fetch(`${W}/api/control/chargers/${identity}/diagnostics`, { headers: { Authorization: `Bearer ${tokens[who]}` } });
check((await dl('operator')).status === 403, 'an operator cannot download it');
check((await (await dl('admin')).text()) === 'hello from the charger', 'an administrator downloads the same bytes');

r = await call('operator', 'POST', '/api/control/alert-email', { level: 'all' });
check(r.status === 200 && r.data.level === 'all' && r.data.sending === false, 'alert emails: own choice saved, and no claim that email is sent');
r = await call('admin', 'POST', `/api/control/users/${ids.colleague}/role`, { role: 'operator', reason: 'e2e' });
check(r.status === 403, `an administrator cannot change roles (${r.status})`);
r = await call('colleague', 'GET', '/api/control/overview');
check(r.status === 403, 'before: no Control for the colleague');
r = await call('root', 'GET', '/api/control/users?q=colleague');
check(r.data?.length === 1 && r.data[0].role === 'driver', 'a super administrator finds the colleague');
r = await call('root', 'POST', `/api/control/users/${ids.colleague}/role`, { role: 'operator', reason: 'joined support' });
check(r.status === 200, `and makes them operator (${r.status} ${r.data?.error ?? ''})`);
r = await call('colleague', 'GET', '/api/control/overview');
check(r.status === 200, 'after: Control opens for them');
r = await call('root', 'POST', `/api/control/users/${ids.root}/role`, { role: 'driver', reason: 'myself' });
check(r.status >= 400, `nobody changes their own role (${r.status})`);
r = await call('admin', 'GET', '/api/control/audit');
check(r.data?.some((x) => JSON.stringify(x).includes('joined support')), 'the reason is in the audit log');

cp2.close();
if (process.env.E2E_STATE) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(process.env.E2E_STATE, JSON.stringify({ identity, stationId: station.id, connectorId, driverJwt: tokens.driver, driverId: ids.driver }));
}

console.log(`RESULT ${passed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
