/**
 * Browser charger simulator page (/sim). The script is a small OCPP 1.6J
 * charge-point firmware: boot, heartbeat, connector status, plug/unplug,
 * Authorize + StartTransaction, periodic MeterValues, StopTransaction, and
 * replies to CSMS commands (RemoteStart/Stop, Reset, Unlock, configuration,
 * TriggerMessage, ChangeAvailability). It connects through /sim/ws, which logs
 * in exactly like a physical charger (see sim-bridge.ts).
 *
 * Everything here is SIMULATED: no hardware, no real energy, no payment.
 * The inline script avoids template literals so this file can embed it.
 */
const SCRIPT = String.raw`
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var ws = null, connected = false, booted = false, seq = 0, pending = {};
  var hbTimer = null, meterTimer = null, reconnectTimer = null;
  var hbInterval = 60, meterIntervalS = 10;
  var status = 'Unavailable', tx = null, available = true, faulted = false;
  var identity = '', registerWh = 0, soc = 40, testPending = false;

  function log(dir, text) {
    var row = document.createElement('div');
    row.className = 'f ' + (dir === '→' ? 'out' : dir === '←' ? 'in' : 'note');
    row.textContent = new Date().toLocaleTimeString() + ' ' + dir + ' ' + text;
    var box = $('log');
    box.insertBefore(row, box.firstChild);
    while (box.childNodes.length > 200) box.removeChild(box.lastChild);
  }
  function note(t) { log('•', t); }
  function nowIso() { return new Date().toISOString(); }
  function whKey() { return 'axsim:' + identity + ':wh'; }
  function saveWh() { try { localStorage.setItem(whKey(), String(Math.round(registerWh))); } catch (e) {} }
  function loadWh() {
    var v = null;
    try { v = Number(localStorage.getItem(whKey())); } catch (e) {}
    registerWh = v && isFinite(v) && v > 0 ? v : 1000000 + Math.floor(Math.random() * 500000);
  }

  function render() {
    $('conn').textContent = connected ? (booted ? 'Connected · booted' : 'Connected · booting…') : 'Disconnected';
    $('conn').className = 'pill ' + (connected && booted ? 'on' : 'off');
    $('status').textContent = status;
    $('tx').textContent = tx ? ('#' + tx.id + ' · idTag ' + tx.idTag) : '—';
    var kwh = tx ? (registerWh - tx.meterStart) / 1000 : 0;
    $('energy').textContent = kwh.toFixed(3) + ' kWh';
    $('register').textContent = Math.round(registerWh) + ' Wh';
    $('soc').textContent = tx ? Math.round(soc) + ' %' : '—';
    $('connect').disabled = connected;
    $('disconnect').disabled = !connected;
    var ready = connected && booted;
    $('plug').disabled = !ready || status !== 'Available';
    $('unplug').disabled = !ready || ['Preparing', 'Charging', 'Finishing', 'SuspendedEV'].indexOf(status) < 0;
    $('start').disabled = !ready || !!tx || status !== 'Preparing';
    $('stop').disabled = !ready || !tx;
    $('demo').disabled = !ready || !!tx || testPending || faulted || (status !== 'Available' && status !== 'Preparing');
    $('fault').textContent = faulted ? 'Clear fault' : 'Report fault';
    $('fault').disabled = !ready;
  }

  function send(frame) {
    if (!ws || ws.readyState !== 1) return false;
    var t = JSON.stringify(frame);
    ws.send(t);
    log('→', t);
    return true;
  }

  // CALL to the CSMS; resolves {ok, payload} or {ok:false, code, description}.
  function call(action, payload) {
    return new Promise(function (resolve) {
      var id = 'sim-' + (++seq);
      var t = setTimeout(function () { delete pending[id]; resolve({ ok: false, code: 'Timeout', description: 'No reply in 30 s' }); }, 30000);
      pending[id] = function (r) { clearTimeout(t); resolve(r); };
      if (!send([2, id, action, payload])) { clearTimeout(t); delete pending[id]; resolve({ ok: false, code: 'Offline', description: 'Not connected' }); }
    });
  }

  function setStatus(s, errorCode) {
    status = s;
    render();
    return call('StatusNotification', { connectorId: 1, status: s, errorCode: errorCode || 'NoError', timestamp: nowIso() });
  }

  function startHeartbeat() {
    clearInterval(hbTimer);
    hbTimer = setInterval(function () { call('Heartbeat', {}); }, hbInterval * 1000);
  }

  function boot() {
    call('BootNotification', {
      chargePointVendor: 'AChargeX-Sim', chargePointModel: 'Browser-Sim',
      firmwareVersion: 'sim-1.0', chargePointSerialNumber: 'SIM-BROWSER-1'
    }).then(function (r) {
      if (!r.ok) { note('Boot failed: ' + r.code + ' ' + (r.description || '')); return; }
      if (r.payload.status !== 'Accepted') {
        note('Boot ' + r.payload.status + '; retrying in ' + (r.payload.interval || 30) + ' s');
        setTimeout(boot, (r.payload.interval || 30) * 1000);
        return;
      }
      booted = true;
      hbInterval = Math.max(10, Number(r.payload.interval) || 60);
      startHeartbeat();
      call('StatusNotification', { connectorId: 0, status: available ? 'Available' : 'Unavailable', errorCode: 'NoError' });
      setStatus(faulted ? 'Faulted' : available ? (tx ? 'Charging' : 'Available') : 'Unavailable', faulted ? 'GroundFailure' : 'NoError');
    });
  }

  function speed() { return Number($('speed').value) || 1; }

  function meterTick() {
    if (!tx) return;
    var kw = Number($('kw').value) || 7.4;
    var wh = kw * 1000 * meterIntervalS / 3600 * speed();
    registerWh += wh;
    soc = Math.min(100, soc + wh / 1000 / 60 * 100); // pretend 60 kWh battery
    saveWh();
    render();
    call('MeterValues', {
      connectorId: 1, transactionId: tx.id,
      meterValue: [{ timestamp: nowIso(), sampledValue: [
        { value: String(Math.round(registerWh)), measurand: 'Energy.Active.Import.Register', unit: 'Wh', context: 'Sample.Periodic' },
        { value: String(Math.round(kw * 1000)), measurand: 'Power.Active.Import', unit: 'W', context: 'Sample.Periodic' },
        { value: String(Math.round(soc)), measurand: 'SoC', unit: 'Percent', context: 'Sample.Periodic' }
      ] }]
    });
  }

  function startTx(idTag) {
    var meterStart = Math.round(registerWh);
    return call('StartTransaction', { connectorId: 1, idTag: idTag, meterStart: meterStart, timestamp: nowIso() }).then(function (r) {
      if (!r.ok) { note('StartTransaction failed: ' + r.code + ' ' + (r.description || '')); return; }
      var st = r.payload.idTagInfo && r.payload.idTagInfo.status;
      if (st === 'Accepted') {
        tx = { id: r.payload.transactionId, idTag: idTag, meterStart: meterStart };
        soc = 40;
        setStatus('Charging');
        clearInterval(meterTimer);
        meterTimer = setInterval(meterTick, meterIntervalS * 1000);
        note('Charging started (transaction ' + tx.id + ')');
      } else {
        // OCPP 1.6: a transaction the CSMS did not accept is ended immediately.
        note('CSMS refused the transaction (' + st + '). No session exists for this idTag.');
        call('StopTransaction', { transactionId: r.payload.transactionId, meterStop: meterStart, timestamp: nowIso(), reason: 'DeAuthorized' });
        render();
      }
    });
  }

  function stopTx(reason) {
    if (!tx) return Promise.resolve();
    var t = tx;
    tx = null;
    clearInterval(meterTimer);
    return call('StopTransaction', { transactionId: t.id, idTag: t.idTag, meterStop: Math.round(registerWh), timestamp: nowIso(), reason: reason }).then(function (r) {
      note(r.ok ? 'Charging stopped (' + reason + ')' : 'StopTransaction failed: ' + r.code);
      return setStatus(faulted ? 'Faulted' : 'Finishing', faulted ? 'GroundFailure' : 'NoError');
    });
  }

  function reply(id, payload) { send([3, id, payload]); }
  function replyError(id, code, desc) { send([4, id, code, desc, {}]); }

  // Commands from the CSMS.
  function onCsmsCall(id, action, p) {
    switch (action) {
      case 'RemoteStartTransaction':
        if (tx || faulted || !available || (status !== 'Available' && status !== 'Preparing') || (p.connectorId && p.connectorId !== 1) || !p.idTag) {
          return reply(id, { status: 'Rejected' });
        }
        reply(id, { status: 'Accepted' });
        // AuthorizeRemoteTxRequests=false: start directly with the CSMS idTag (cable assumed plugged).
        (status === 'Available' ? setStatus('Preparing') : Promise.resolve()).then(function () { startTx(p.idTag); });
        return;
      case 'RemoteStopTransaction':
        if (!tx || tx.id !== p.transactionId) return reply(id, { status: 'Rejected' });
        reply(id, { status: 'Accepted' });
        stopTx('Remote');
        return;
      case 'Reset':
        reply(id, { status: 'Accepted' });
        stopTx(p.type === 'Hard' ? 'HardReset' : 'SoftReset').then(function () {
          note('Rebooting…');
          if (ws) ws.close(1000, 'Reset');
          reconnectTimer = setTimeout(connect, 2000);
        });
        return;
      case 'UnlockConnector':
        reply(id, { status: 'Unlocked' });
        if (tx) stopTx('UnlockCommand');
        return;
      case 'GetConfiguration': {
        var all = {
          HeartbeatInterval: String(hbInterval), MeterValueSampleInterval: String(meterIntervalS),
          AuthorizeRemoteTxRequests: 'false', NumberOfConnectors: '1'
        };
        var keys = Array.isArray(p.key) && p.key.length ? p.key : Object.keys(all);
        var known = [], unknown = [];
        keys.forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(all, k)) known.push({ key: k, value: all[k], readonly: k === 'NumberOfConnectors' || k === 'AuthorizeRemoteTxRequests' });
          else unknown.push(k);
        });
        return reply(id, unknown.length ? { configurationKey: known, unknownKey: unknown } : { configurationKey: known });
      }
      case 'ChangeConfiguration': {
        var n = Number(p.value);
        if (p.key === 'HeartbeatInterval' && n >= 10) { hbInterval = n; startHeartbeat(); return reply(id, { status: 'Accepted' }); }
        if (p.key === 'MeterValueSampleInterval' && n >= 2) {
          meterIntervalS = n;
          if (tx) { clearInterval(meterTimer); meterTimer = setInterval(meterTick, meterIntervalS * 1000); }
          return reply(id, { status: 'Accepted' });
        }
        return reply(id, { status: 'NotSupported' });
      }
      case 'TriggerMessage': {
        var m = p.requestedMessage;
        if (['BootNotification', 'Heartbeat', 'StatusNotification', 'MeterValues'].indexOf(m) < 0) return reply(id, { status: 'NotImplemented' });
        reply(id, { status: 'Accepted' });
        if (m === 'BootNotification') boot();
        else if (m === 'Heartbeat') call('Heartbeat', {});
        else if (m === 'StatusNotification') setStatus(status);
        else meterTick();
        return;
      }
      case 'ChangeAvailability':
        if (tx) return reply(id, { status: 'Scheduled' });
        reply(id, { status: 'Accepted' });
        available = p.type !== 'Inoperative';
        setStatus(available ? 'Available' : 'Unavailable');
        return;
      case 'GetDiagnostics': {
        var file = 'simulator-' + Date.now() + '.log';
        reply(id, { fileName: file });
        call('DiagnosticsStatusNotification', { status: 'Uploading' });
        fetch(String(p.location) + file, { method: 'PUT', body: 'AChargeX test charger, no hardware\nidentity ' + identity + '\nmade ' + nowIso() + '\n' })
          .then(function (r) { return r.ok; }, function () { return false; })
          .then(function (ok) { note(ok ? 'Diagnostic file sent' : 'Diagnostic file refused'); call('DiagnosticsStatusNotification', { status: ok ? 'Uploaded' : 'UploadFailed' }); });
        return;
      }
      case 'ClearCache':
        return reply(id, { status: 'Accepted' });
      default:
        return replyError(id, 'NotImplemented', 'The simulator does not implement ' + action);
    }
  }

  function onMessage(e) {
    var msg;
    try { msg = JSON.parse(e.data); } catch (err) { note('Unreadable frame'); return; }
    if (!Array.isArray(msg)) {
      // Bridge control messages.
      if (msg.type === 'connected') { connected = true; note('Logged in as ' + msg.identity + ' (' + msg.protocol + ')'); render(); boot(); }
      else if (msg.type === 'error') { note('Login refused: ' + (msg.status ? 'HTTP ' + msg.status + ' ' : '') + (msg.detail || '')); }
      else if (msg.type === 'test_session') {
        testPending = false; render();
        if (msg.ok) note('DEMO session created (limit PHP ' + msg.limitPhp + ' at PHP ' + msg.pricePerKwh + '/kWh, idTag ' + msg.idTag + '). The server is sending RemoteStartTransaction…');
        else note('DEMO test charge not started: ' + msg.detail);
      }
      return;
    }
    log('←', e.data);
    if (msg[0] === 3 || msg[0] === 4) {
      var done = pending[msg[1]];
      if (!done) return;
      delete pending[msg[1]];
      done(msg[0] === 3 ? { ok: true, payload: msg[2] || {} } : { ok: false, code: msg[2], description: msg[3] });
    } else if (msg[0] === 2) {
      onCsmsCall(msg[1], msg[2], msg[3] || {});
    }
  }

  function connect() {
    clearTimeout(reconnectTimer);
    identity = $('id').value.trim();
    var password = $('pw').value;
    if (!identity) return;
    loadWh();
    var scheme = location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(scheme + location.host + '/sim/ws');
    note('Connecting as ' + identity + '…');
    ws.onopen = function () { ws.send(JSON.stringify({ identity: identity, password: password })); };
    ws.onmessage = onMessage;
    ws.onclose = function (e) {
      connected = false; booted = false;
      clearInterval(hbTimer); clearInterval(meterTimer);
      Object.keys(pending).forEach(function (k) { pending[k]({ ok: false, code: 'Closed', description: 'Connection closed' }); delete pending[k]; });
      note('Connection closed (' + e.code + (e.reason ? ' ' + e.reason : '') + ')');
      if (tx) note('Transaction ' + tx.id + ' was open; a real charger would send StopTransaction after reconnecting.');
      render();
    };
    render();
  }

  $('connect').onclick = connect;
  $('disconnect').onclick = function () { clearTimeout(reconnectTimer); if (ws) ws.close(1000, 'User disconnect'); };
  $('plug').onclick = function () { setStatus('Preparing'); note('Cable plugged in'); };
  $('unplug').onclick = function () {
    (tx ? stopTx('EVDisconnected') : Promise.resolve()).then(function () { note('Cable unplugged'); return setStatus(faulted ? 'Faulted' : 'Available', faulted ? 'GroundFailure' : 'NoError'); });
  };
  $('start').onclick = function () {
    var tag = $('tag').value.trim();
    if (!tag) return note('Enter an idTag first');
    call('Authorize', { idTag: tag }).then(function (r) {
      if (!r.ok) return note('Authorize failed: ' + r.code + ' ' + (r.description || ''));
      var st = r.payload.idTagInfo && r.payload.idTagInfo.status;
      if (st !== 'Accepted') return note('Authorize: ' + st + '. The CSMS has no session for this idTag.');
      startTx(tag);
    });
  };
  $('stop').onclick = function () { stopTx('Local'); };
  $('demo').onclick = function () {
    if (!ws || ws.readyState !== 1) return;
    testPending = true; render();
    note('Asking the server for a DEMO test charge…');
    ws.send(JSON.stringify({ type: 'start_test', limitPhp: Number($('limit').value) }));
  };
  $('fault').onclick = function () {
    faulted = !faulted;
    if (faulted && tx) stopTx('Other');
    else setStatus(faulted ? 'Faulted' : 'Available', faulted ? 'GroundFailure' : 'NoError');
  };
  render();
})();
`;

export function simPage(requestUrl: URL): Response {
  const wsOrigin = (requestUrl.protocol === 'https:' ? 'wss://' : 'ws://') + requestUrl.host;
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AChargeX charger SIMULATOR</title>
<style>
  :root{--navy:#192338;--green:#2BD67B;--mint:#F4F9F6;--amber:#F5A524}
  body{margin:0;font:16px/1.45 system-ui,-apple-system,sans-serif;background:var(--mint);color:var(--navy)}
  main{max-width:680px;margin:0 auto;padding:16px}
  .banner{background:var(--amber);color:#2b1d00;font-weight:800;border-radius:10px;padding:8px 12px;font-size:.85rem;letter-spacing:.02em}
  h1{font-size:1.25rem;margin:.6em 0 .2em}
  .note{font-size:.88rem;opacity:.8;margin:.2em 0 .8em}
  .card{background:#fff;border-radius:14px;padding:14px;margin-top:12px}
  label{display:block;margin-top:10px;font-weight:600;font-size:.9rem}
  input,select{width:100%;box-sizing:border-box;padding:11px;margin-top:5px;border:1px solid #cbd5d0;border-radius:10px;font:inherit;font-family:ui-monospace,monospace;background:#fff}
  .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}
  .row>*{flex:1 1 140px}
  button{padding:12px;border:0;border-radius:999px;background:var(--navy);color:#fff;font:inherit;font-weight:700}
  button.alt{background:#e7ece9;color:var(--navy)}
  button:disabled{opacity:.4}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;font-size:.92rem}
  .grid b{font-family:ui-monospace,monospace;font-weight:600}
  .pill{display:inline-block;border-radius:999px;padding:2px 10px;font-size:.8rem;font-weight:700}
  .pill.on{background:#d6f7e5;color:#0b6b3a}.pill.off{background:#f3dede;color:#8a1c1c}
  #log{font-family:ui-monospace,monospace;font-size:.72rem;max-height:340px;overflow:auto;margin-top:8px}
  .f{padding:3px 0;border-bottom:1px solid #eef2f0;word-break:break-all}
  .out{color:#1b4d8f}.in{color:#0b6b3a}.note{color:#6b5b00}
</style></head><body><main>
<div class="banner">SIMULATOR — not a real charger. No hardware, no real energy, no payment. Test chargers (CF-TEST-…) only.</div>
<h1>AChargeX OCPP 1.6J charger simulator</h1>
<p class="note">Acts as charger firmware in this browser tab. It logs in through the same path as a physical charger
(password check, charger Durable Object, Supabase). Keep the tab open: closing it disconnects the charger.</p>

<div class="card">
  <label for="id">Charger identity</label>
  <input id="id" value="CF-TEST-001" autocomplete="off" autocapitalize="off" spellcheck="false">
  <label for="pw">Password</label>
  <input id="pw" type="password" autocomplete="off" autocapitalize="off" spellcheck="false">
  <div class="row"><button id="connect">Connect</button><button id="disconnect" class="alt">Disconnect</button></div>
</div>

<div class="card">
  <div class="grid">
    <span>Connection</span><span id="conn" class="pill off">Disconnected</span>
    <span>Connector 1</span><b id="status">Unavailable</b>
    <span>Transaction</span><b id="tx">—</b>
    <span>Energy this session</span><b id="energy">0.000 kWh</b>
    <span>Meter register</span><b id="register">—</b>
    <span>Battery (simulated)</span><b id="soc">—</b>
  </div>
  <div class="row"><button id="plug">Plug in cable</button><button id="unplug" class="alt">Unplug</button></div>
  <label for="tag">idTag (RFID card / app token)</label>
  <input id="tag" placeholder="e.g. the session's AX… tag" autocomplete="off" autocapitalize="characters" spellcheck="false">
  <div class="row"><button id="start">Start charging</button><button id="stop" class="alt">Stop charging</button></div>
  <label for="limit">DEMO test charge (server creates the session, demo payment, no money moves)</label>
  <div class="row">
    <select id="limit"><option value="20">PHP 20 limit</option><option value="50" selected>PHP 50 limit</option><option value="100">PHP 100 limit</option></select>
    <button id="demo">Start DEMO test charge</button>
  </div>
  <div class="row">
    <label>Power <select id="kw"><option>3.7</option><option selected>7.4</option><option>11</option><option>22</option><option>50</option><option>120</option></select></label>
    <label>Time speed <select id="speed"><option value="1" selected>real time</option><option value="10">×10</option><option value="60">×60</option></select></label>
  </div>
  <div class="row"><button id="fault" class="alt">Report fault</button></div>
</div>

<div class="card"><b>OCPP frames</b> <span class="note">(→ sent by the charger, ← from the server, • notes)</span><div id="log"></div></div>
<script>${SCRIPT}<\/script>
</main></body></html>`;
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self' ${wsOrigin}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
      'Referrer-Policy': 'no-referrer',
    },
  });
}
