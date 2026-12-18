// Waits for the SAP simulator run to complete at least one transaction per station through
// the Worker, then checks the lifecycle and totals recorded by scripts/sap/registry-stub.mjs.
//
//   node scripts/sap/check-run.mjs <stub-url> <stations> [timeoutSeconds]
const [stub = 'http://127.0.0.1:54321', stations = '1', timeoutS = '240'] = process.argv.slice(2);
const want = Number(stations);
const deadline = Date.now() + Number(timeoutS) * 1000;

const done = (s) => Object.values(s.transactions).filter((t) => t.meterStop !== undefined);
let state;
for (;;) {
  state = await (await fetch(`${stub}/__state`)).json();
  const ids = new Set(done(state).map((t) => t.identity));
  if (ids.size >= want) break;
  if (Date.now() > deadline) {
    console.error(`✗ only ${ids.size}/${want} stations completed a transaction in ${timeoutS}s`);
    console.error(JSON.stringify({ kinds: [...new Set(state.events.map((e) => e.kind))], transactions: state.transactions }, null, 2));
    process.exit(1);
  }
  await new Promise((r) => setTimeout(r, 2000));
}

const failures = [];
const identities = [...new Set(done(state).map((t) => t.identity))];
for (const id of identities) {
  const kinds = new Set(state.events.filter((e) => e.identity === id).map((e) => e.kind));
  for (const k of ['connected', 'boot', 'status', 'authorize', 'start', 'stop']) if (!kinds.has(k)) failures.push(`${id}: no ${k} event`);
  if (!kinds.has('heartbeat')) console.log(`- ${id}: no heartbeat yet (interval may exceed the run); not a failure`);
}
for (const [tx, t] of Object.entries(state.transactions)) {
  if (t.meterStop === undefined) continue;
  const energy = t.meterStop - t.meterStart;
  if (!(energy >= 0)) failures.push(`tx ${tx}: meterStop ${t.meterStop} < meterStart ${t.meterStart}`);
  if (t.meters.length === 0) failures.push(`tx ${tx}: no MeterValues energy reading reached the registry`);
  let prev = t.meterStart;
  for (const m of t.meters) {
    if (m < prev) failures.push(`tx ${tx}: meter went backwards (${m} after ${prev})`);
    // OCPP 1.6 meterStop is an integer (Wh) while sampled values may carry decimals: allow < 1 Wh of rounding.
    if (m >= t.meterStop + 1) failures.push(`tx ${tx}: meter ${m} above meterStop ${t.meterStop}`);
    prev = m;
  }
  console.log(`✓ tx ${tx} ${t.identity}: ${t.meters.length} meter readings, ${energy} Wh (meterStart ${t.meterStart} → meterStop ${t.meterStop}), reason ${t.reason ?? '-'}`);
}
if (failures.length) {
  for (const f of failures) console.error('✗ ' + f);
  process.exit(1);
}
console.log(`✓ ${identities.length} station(s): connect → boot → status → authorize → start → meter → stop, totals consistent`);
