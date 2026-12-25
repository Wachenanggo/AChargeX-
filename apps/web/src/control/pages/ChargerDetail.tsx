import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, RotateCcw, Unlock, Settings2, Square, Download, Play, FileText, ArrowDownLeft, ArrowUpRight, Loader2 } from 'lucide-react';
import { can, CONNECTOR_LABEL, type Charger, type Connector, type ChargingSession, type OcppLogEntry, type CommandResult } from '@achargex/shared';
import { useApi } from '../../lib/hooks';
import { useLive, useRefreshOn } from '../../lib/live';
import { api, apiFile } from '../../lib/api';
import { CONTROL_API_ON_WORKER } from '../../lib/config';
import { useAuth } from '../../auth/AuthProvider';
import { ConfirmDialog, Notice, Sheet, Input, TableScroll } from '../../ui';
import { Panel, PageHead, CtlBadge, CtlButton, Dot, th, td } from '../ui';
import { formatPhp, kwh, kw, timeAgo, dateTime, cx } from '../../lib/format';

interface Detail {
  charger: Charger;
  live: { connected: boolean; version?: string; since?: string; isSimulated?: boolean };
  station: { id: string; name: string; city: string; listingStatus: string };
  connectors: Connector[];
  sessions: ChargingSession[];
  /** Absent when the charger's connection object could not be reached. On the Worker: the last messages, read with the page. */
  log?: OcppLogEntry[];
  commands: CommandResult[];
  /** The last diagnostic file asked for (migration 0034, Worker only). */
  diagnostics?: { state: 'asked' | 'uploading' | 'uploaded' | 'failed' | 'received'; requestedAt: string; fileName?: string; size?: number; receivedAt?: string };
}

const DIAG_TEXT = {
  asked: 'Asked. Waiting for the charger to send the file.',
  uploading: 'The charger is sending the file.',
  uploaded: 'The charger says it sent the file, but nothing arrived here.',
  failed: 'The charger could not send a file. Some chargers can only use FTP, which is not supported.',
} as const;

type Pending = { command: string; params?: Record<string, unknown>; title: string; body: string; danger?: boolean } | null;

export default function ChargerDetail() {
  const { identity = '' } = useParams();
  const { user } = useAuth();
  const q = useApi<Detail>(`/api/control/chargers/${encodeURIComponent(identity)}`);
  const [confirm, setConfirm] = useState<Pending>(null);
  const [cfgOpen, setCfgOpen] = useState(false);
  const [cfgKey, setCfgKey] = useState('HeartbeatInterval');
  const [cfgVal, setCfgVal] = useState('60');
  const [err, setErr] = useState<string>();
  const [test, setTest] = useState<{ connectorId: number; limit: string }>();
  const [days, setDays] = useState('1');
  const [busy, setBusy] = useState(false);

  useRefreshOn(['chargers', 'connectors', 'charging_sessions'], q.reload, (e) => !e.stationId || e.stationId === q.data?.station.id);
  useLive(
    (e) => {
      if (e.type === 'log' && e.entry.chargerIdentity === identity) q.setData((d) => (d?.log ? { ...d, log: [...d.log, e.entry].slice(-200) } : d));
      if (e.type === 'command' && e.command.chargerIdentity === identity)
        q.setData((d) => d && { ...d, commands: d.commands.some((c) => c.id === e.command.id) ? d.commands.map((c) => (c.id === e.command.id ? e.command : c)) : [e.command, ...d.commands] });
      if (e.type === 'connector') q.setData((d) => d && { ...d, connectors: d.connectors.map((c) => (c.id === e.connector.id ? e.connector : c)) });
      if (e.type === 'charger' && e.charger.ocppIdentity === identity) q.setData((d) => d && { ...d, charger: e.charger, live: { ...d.live, connected: e.charger.connected, version: e.charger.ocppVersion } });
      if (e.type === 'session' && e.session.chargerIdentity === identity)
        q.setData((d) => d && { ...d, sessions: d.sessions.some((s) => s.id === e.session.id) ? d.sessions.map((s) => (s.id === e.session.id ? e.session : s)) : [e.session, ...d.sessions] });
    },
    { log: true },
  );

  // The Worker backend has no event stream: poll pending commands every 2 s until the server
  // records the charger's answer (or timeout/offline). The status shown is always the server's.
  const pendingIds = CONTROL_API_ON_WORKER ? (q.data?.commands ?? []).filter((c) => c.status === 'pending').map((c) => c.id).join(',') : '';
  const [pollTick, setPollTick] = useState(0);
  useEffect(() => {
    if (!pendingIds) return;
    const t = setTimeout(async () => {
      let settled = false;
      for (const id of pendingIds.split(',')) {
        try {
          const c = await api<CommandResult>(`/api/control/commands/${encodeURIComponent(id)}`);
          if (c.status === 'pending') continue;
          settled = true;
          q.setData((x) => x && { ...x, commands: x.commands.map((k) => (k.id === c.id ? c : k)) });
        } catch {
          /* still pending as far as we know; the next poll retries */
        }
      }
      if (settled) q.reload(); // sessions and connectors may have changed with the result
      else setPollTick((n) => n + 1);
    }, 2000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingIds, pollTick]);

  // A diagnostic file can take minutes: look again every 10 s, for 15 minutes at most.
  const diag = q.data?.diagnostics;
  const waiting = diag && diag.state !== 'received' && diag.state !== 'failed' && Date.now() - Date.parse(diag.requestedAt) < 15 * 60_000;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(q.reload, 10_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  const d = q.data;
  if (!d) return q.error ? <Notice dark tone="error">{q.error.message}</Notice> : <p className="text-ctl-sub">Loading…</p>;

  const run = async (command: string, params?: Record<string, unknown>) => {
    setErr(undefined);
    setBusy(true);
    try {
      const r = await api<CommandResult>(`/api/control/chargers/${encodeURIComponent(identity)}/commands`, { method: 'POST', body: { command, params } });
      // The SSE result can arrive before this response; never regress a completed status to pending.
      q.setData((x) => {
        if (!x) return x;
        const existing = x.commands.find((c) => c.id === r.id);
        const merged = existing && existing.status !== 'pending' ? existing : r;
        return { ...x, commands: [merged, ...x.commands.filter((c) => c.id !== r.id)] };
      });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  };

  const canCmd = can(user?.role, 'control:remote_commands');
  const canReset = can(user?.role, 'control:reset');
  const canCfg = can(user?.role, 'control:configure');
  const online = d.live.connected;
  const active = d.sessions.filter((s) => ['starting', 'charging', 'stopping'].includes(s.state));
  const lastConfig = d.commands.find((c) => c.command === 'getConfig' && Array.isArray(c.detail));

  return (
    <div className="flex flex-col gap-5">
      <Link to="/control/chargers" className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ctl-sub hover:text-white">
        <ArrowLeft className="h-4 w-4" /> Chargers
      </Link>
      <PageHead
        title={d.charger.ocppIdentity}
        sub={
          <>
            {d.station.name} · {d.station.city} · {[d.charger.vendor, d.charger.model].filter(Boolean).join(' ') || 'unknown model'}
            {d.charger.firmware && ` · fw ${d.charger.firmware}`}
          </>
        }
        action={
          <div className="flex flex-wrap gap-2">
            <CtlBadge tone={online ? 'green' : 'red'}>{online ? `online · OCPP ${d.live.version}` : 'offline'}</CtlBadge>
            {d.charger.isSimulated && <CtlBadge tone="amber">simulator — no hardware</CtlBadge>}
            <CtlBadge tone={d.charger.commissioned ? 'green' : 'muted'}>{d.charger.commissioned ? 'commissioned' : 'not commissioned'}</CtlBadge>
          </div>
        }
      />
      {err && <Notice dark tone="error">{err}</Notice>}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <Panel title="Connectors" pad={false}>
            <ul className="divide-y divide-ctl-line">
              {d.connectors.map((k) => (
                <li key={k.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <Dot status={k.status} online={online} />
                  <span className="num w-8 text-[13px] text-ctl-sub">#{k.ocppConnectorId}</span>
                  <span className="min-w-[180px] flex-1 text-[13px]">
                    <span className="font-semibold text-white">{online ? k.status : 'Offline'}</span>
                    <span className="text-ctl-sub">
                      {' '}
                      · {CONNECTOR_LABEL[k.type]} {k.current} {k.powerKw} kW · {timeAgo(k.statusUpdatedAt)}
                    </span>
                  </span>
                  {CONTROL_API_ON_WORKER && canReset && (
                    <CtlButton disabled={!online || busy || !['Available', 'Preparing'].includes(k.status)} onClick={() => setTest({ connectorId: k.ocppConnectorId, limit: '50' })}>
                      <Play className="h-3.5 w-3.5" /> Test charge
                    </CtlButton>
                  )}
                  {canReset && (
                    <CtlButton disabled={!online} onClick={() => setConfirm({ command: 'unlock', params: { connectorId: k.ocppConnectorId }, title: `Unlock connector #${k.ocppConnectorId}?`, body: 'Releases the cable lock. Use only when a driver cannot unplug and no session is active on this connector.', danger: true })}>
                      <Unlock className="h-3.5 w-3.5" /> Unlock
                    </CtlButton>
                  )}
                </li>
              ))}
            </ul>
          </Panel>

          <Panel title="Remote commands">
            {!online && <p className="mb-3 text-[12px] text-ctl-sub">Charger is offline — commands can't be delivered.</p>}
            <div className="flex flex-wrap gap-2">
              {canReset && (
                <>
                  <CtlButton disabled={!online || busy} onClick={() => setConfirm({ command: 'reset', params: { kind: 'soft' }, title: 'Soft reset charger?', body: 'The charger reboots gracefully and reconnects. Active sessions may be stopped by the charger.' })}>
                    <RotateCcw className="h-3.5 w-3.5" /> Soft reset
                  </CtlButton>
                  <CtlButton tone="danger" disabled={!online || busy} onClick={() => setConfirm({ command: 'reset', params: { kind: 'hard' }, title: 'Hard reset charger?', body: 'Immediate reboot. Any active session will be interrupted. Use only when a soft reset fails.', danger: true })}>
                    <RotateCcw className="h-3.5 w-3.5" /> Hard reset
                  </CtlButton>
                </>
              )}
              {canCmd && (
                <CtlButton disabled={!online || busy} onClick={() => run('getConfig')}>
                  <Download className="h-3.5 w-3.5" /> Get configuration
                </CtlButton>
              )}
              {/* ChangeAvailability exists on the Worker backend only (migration 0021). */}
              {CONTROL_API_ON_WORKER && canCmd && (
                <>
                  <CtlButton disabled={!online || busy} onClick={() => setConfirm({ command: 'availability', params: { connectorId: 0, type: 'Inoperative' }, title: 'Take charger out of service?', body: 'Sends ChangeAvailability (Inoperative). New sessions are refused; a running session finishes first if the charger answers "Scheduled".', danger: true })}>
                    Out of service
                  </CtlButton>
                  <CtlButton disabled={!online || busy} onClick={() => setConfirm({ command: 'availability', params: { connectorId: 0, type: 'Operative' }, title: 'Return charger to service?', body: 'Sends ChangeAvailability (Operative). The charger reports its connectors available again.' })}>
                    Return to service
                  </CtlButton>
                </>
              )}
              {canCfg && (
                <CtlButton disabled={!online || busy} onClick={() => setCfgOpen(true)}>
                  <Settings2 className="h-3.5 w-3.5" /> Change configuration
                </CtlButton>
              )}
            </div>
            {!canReset && <p className="mt-3 text-[12px] text-ctl-sub">Your role can view this charger. Reset, unlock and configuration need an administrator.</p>}

            <h3 className="mt-5 text-[11px] font-semibold uppercase tracking-[1.2px] text-ctl-sub">Command history</h3>
            <ul className="mt-2 flex flex-col gap-1.5">
              {d.commands.slice(0, 8).map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 rounded-[10px] bg-ctl-bg px-3 py-2 text-[12px]">
                  <span className="num font-semibold text-white">{c.command}</span>
                  <CtlBadge tone={c.status === 'Accepted' ? 'green' : c.status === 'pending' ? 'blue' : 'red'}>
                    {c.status === 'pending' && <Loader2 className="h-3 w-3 animate-spin" />} {c.status}
                  </CtlBadge>
                  <span className="text-ctl-sub">{timeAgo(c.issuedAt)}</span>
                  {c.status === 'pending' && <span className="text-ctl-sub">· {c.command === 'stopSession' ? 'awaiting the charger to end the session' : c.command === 'startSession' || c.command === 'testCharge' ? 'waiting for the charger to start charging' : 'awaiting charger CALLRESULT'}</span>}
                  {c.status === 'Accepted' && (c.detail as { charger?: string } | null)?.charger === 'Scheduled' && <span className="text-ctl-sub">· scheduled: applies after the running session</span>}
                  {c.status !== 'pending' && c.status !== 'Accepted' && detailMessage(c.detail) && <span className="text-ctl-sub">· {detailMessage(c.detail)}</span>}
                </li>
              ))}
              {d.commands.length === 0 && <li className="text-[12px] text-ctl-sub">No commands sent yet.</li>}
            </ul>
          </Panel>

          {CONTROL_API_ON_WORKER && canCfg && (
            <Panel title="Diagnostic file">
              <p className="text-[12px] text-ctl-sub">The charger's own log, for the manufacturer or for finding a fault. It is kept for 7 days and replaced by the next one.</p>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-[12px]">
                  <span className="text-ctl-sub">Period</span>
                  <select value={days} onChange={(e) => setDays(e.target.value)} className="min-h-[36px] rounded-[10px] border border-ctl-line bg-ctl-bg px-3 text-white">
                    <option value="1">Last day</option>
                    <option value="3">Last 3 days</option>
                    <option value="7">Last 7 days</option>
                  </select>
                </label>
                <CtlButton disabled={!online || busy} onClick={async () => { await run('diagnostics', { days: Number(days) }); q.reload(); }}>
                  <FileText className="h-3.5 w-3.5" /> Ask for the file
                </CtlButton>
                {diag?.state === 'received' && (
                  <CtlButton tone="primary" disabled={busy} onClick={async () => {
                    setErr(undefined);
                    try {
                      await apiFile(`/api/control/chargers/${encodeURIComponent(identity)}/diagnostics`, diag.fileName ?? 'diagnostics.bin');
                    } catch (e) {
                      setErr((e as Error).message);
                    }
                  }}>
                    <Download className="h-3.5 w-3.5" /> Download
                  </CtlButton>
                )}
              </div>
              {diag && (
                <p role="status" className={cx('mt-3 break-words text-[12px]', diag.state === 'failed' ? 'text-ax-deal' : 'text-ctl-sub')}>
                  {diag.state === 'received'
                    ? <><span className="num text-white">{diag.fileName ?? 'diagnostics.bin'}</span> · {Math.max(1, Math.round((diag.size ?? 0) / 1024)).toLocaleString('en-PH')} KB · arrived {timeAgo(diag.receivedAt)}. It comes from the charger and is not checked for viruses.</>
                    : `${DIAG_TEXT[diag.state]} Asked ${timeAgo(diag.requestedAt)}.`}
                </p>
              )}
            </Panel>
          )}

          {lastConfig && (
            <Panel title="Configuration (from charger)" pad={false}>
              <table className="w-full text-[12px]">
                <tbody className="divide-y divide-ctl-line">
                  {(lastConfig.detail as { key: string; value?: string; readonly: boolean }[]).map((k) => (
                    <tr key={k.key}>
                      <td className={cx(td, 'num text-ctl-sub')}>{k.key}</td>
                      <td className={cx(td, 'num text-white')}>{k.value ?? '—'}</td>
                      <td className={td}>{k.readonly && <CtlBadge>read-only</CtlBadge>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Panel>
          )}

          <Panel title={`Sessions · ${active.length} active`} pad={false}>
            <TableScroll label="Sessions">
              <table className="w-full min-w-[520px] text-[12px]">
                <thead>
                  <tr className="border-b border-ctl-line">
                    <th className={th}>Created</th>
                    <th className={th}>State</th>
                    <th className={cx(th, 'text-right')}>Energy</th>
                    <th className={cx(th, 'text-right')}>Cost</th>
                    <th className={th} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-ctl-line">
                  {d.sessions.map((s) => (
                    <tr key={s.id}>
                      <td className={td}>{dateTime(s.createdAt)}</td>
                      <td className={td}>
                        <CtlBadge tone={s.state === 'charging' ? 'green' : s.state === 'failed' ? 'red' : 'muted'}>{s.state}</CtlBadge>
                      </td>
                      <td className={cx(td, 'num text-right')}>
                        {kwh(s.energyWh)} kWh {s.state === 'charging' && <span className="text-ctl-sub">@ {kw(s.powerW)} kW</span>}
                      </td>
                      <td className={cx(td, 'num text-right')}>{formatPhp(s.costPhp)}</td>
                      <td className={cx(td, 'text-right')}>
                        {CONTROL_API_ON_WORKER && s.state === 'starting' && s.startMode === 'card' && canCmd && (
                          <CtlButton disabled={!online || busy} onClick={() => setConfirm({ command: 'startSession', params: { sessionId: s.id }, title: 'Start this charge for the driver?', body: `The driver has paid the hold and the charger waits for their card. Start it only when the driver asks for it and the cable is plugged in. They pay for the energy used, up to ${formatPhp(s.limitPhp)}. If the charger refuses, the charge ends and nothing is paid.` })}>
                            <Play className="h-3 w-3" /> Start
                          </CtlButton>
                        )}
                        {s.state === 'charging' && canCmd && (
                          <CtlButton tone="danger" onClick={() => setConfirm({ command: 'stopSession', params: { sessionId: s.id }, title: 'Remote stop this session?', body: 'Sends a remote stop to the charger. The driver is billed for energy delivered so far.', danger: true })}>
                            <Square className="h-3 w-3" /> Stop
                          </CtlButton>
                        )}
                      </td>
                    </tr>
                  ))}
                  {d.sessions.length === 0 && (
                    <tr>
                      <td className={cx(td, 'text-ctl-sub')} colSpan={5}>
                        No sessions on this charger yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </TableScroll>
          </Panel>
        </div>

        <Panel title={d.log && !CONTROL_API_ON_WORKER ? 'OCPP message log · live' : 'OCPP message log'} pad={false} className="xl:sticky xl:top-6 xl:self-start">
          {!d.log ? (
            <p className="p-3 text-[12px] text-ctl-sub">The message log could not be read. Reload the page to try again.</p>
          ) : (
            <>
            {CONTROL_API_ON_WORKER && <p className="border-b border-ctl-line px-3 py-2 text-[12px] text-ctl-sub">The last 100 messages, newest first. Heartbeats are left out; card numbers and passwords are masked.</p>}
          <ol tabIndex={0} aria-label="OCPP messages" className="max-h-[70dvh] overflow-y-auto font-mono text-[11px] leading-relaxed" aria-live="off">
            {[...d.log].reverse().map((l) => (
              <li key={l.id} className="flex gap-2 border-b border-ctl-line/60 px-3 py-1.5">
                {l.direction === 'in' ? <ArrowDownLeft className="mt-0.5 h-3 w-3 shrink-0 text-ax-green" aria-label="from charger" /> : <ArrowUpRight className="mt-0.5 h-3 w-3 shrink-0 text-[#8FB3FF]" aria-label="to charger" />}
                <span className="shrink-0 text-ctl-sub">{new Date(l.at).toLocaleTimeString('en-PH', { hour12: false })}</span>
                <span className="min-w-0 break-all text-ctl-text">{l.frame}</span>
              </li>
            ))}
            {d.log.length === 0 && <li className="p-3 text-ctl-sub">No messages yet.</li>}
          </ol>
            </>
          )}
        </Panel>
      </div>

      <ConfirmDialog dark open={!!confirm} title={confirm?.title ?? ''} body={confirm?.body ?? ''} confirmLabel="Send to charger" danger={confirm?.danger} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => confirm && run(confirm.command, confirm.params)} />
      <Sheet dark open={!!test} onClose={() => setTest(undefined)} title={`Test charge on connector #${test?.connectorId ?? ''}`}>
        <div className="flex flex-col gap-3">
          <p className="text-[13px] text-ctl-sub">
            Starts a DEMO charge in your own name to check the charger. <strong className="text-white">Real power flows and nobody pays.</strong> Plug in a car first. It stops at the limit, or when you press Stop under Sessions.
          </p>
          <div className="text-ax-navy">
            <Input label="Stop at (PHP, 1 to 200)" inputMode="decimal" value={test?.limit ?? ''} onChange={(e) => setTest((t) => t && { ...t, limit: e.target.value })} className="[&_label]:text-ctl-text" />
          </div>
          <CtlButton
            tone="primary"
            className="h-11"
            disabled={busy || !(Number(test?.limit) >= 1 && Number(test?.limit) <= 200)}
            onClick={async () => {
              const t = test!;
              setTest(undefined);
              await run('testCharge', { connectorId: t.connectorId, limitPhp: Number(t.limit) });
              q.reload();
            }}
          >
            Start test charge
          </CtlButton>
        </div>
      </Sheet>
      <Sheet dark open={cfgOpen} onClose={() => setCfgOpen(false)} title="Change configuration">
        <div className="flex flex-col gap-3">
          <p className="text-[13px] text-ctl-sub">Sent as ChangeConfiguration (1.6) or SetVariables (2.0.1). The charger decides whether to accept.</p>
          <div className="text-ax-navy">
            <Input label="Key" value={cfgKey} onChange={(e) => setCfgKey(e.target.value)} className="[&_label]:text-ctl-text" />
          </div>
          <div className="text-ax-navy">
            <Input label="Value" value={cfgVal} onChange={(e) => setCfgVal(e.target.value)} className="[&_label]:text-ctl-text" />
          </div>
          <CtlButton
            tone="primary"
            className="h-11"
            disabled={!cfgKey || busy}
            onClick={() => {
              setCfgOpen(false);
              setConfirm({ command: 'setConfig', params: { key: cfgKey, value: cfgVal }, title: `Set ${cfgKey} = ${cfgVal}?`, body: 'Configuration changes affect how the charger behaves. Some keys require a reboot.' });
            }}
          >
            Review change
          </CtlButton>
        </div>
      </Sheet>
    </div>
  );
}

function detailMessage(detail: unknown): string | undefined {
  const m = detail && typeof detail === 'object' && !Array.isArray(detail) ? (detail as { message?: unknown }).message : undefined;
  return typeof m === 'string' ? m.slice(0, 160) : undefined;
}
