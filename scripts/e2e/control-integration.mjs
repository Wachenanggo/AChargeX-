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
check(r.status === 200 && !('log' in r.data), 'charger detail claims no frame log on this backend');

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

console.log(`RESULT ${passed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
