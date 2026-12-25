import { useEffect, useState, type ReactNode } from 'react';
import { can, type EvcsAdminStation, type EvcsFormat, type EvcsImportResult, type EvcsOverview, type EvcsReport, type EvcsSource, toEvcsFile } from '@achargex/shared';
import { useAuth } from '../../auth/AuthProvider';
import { useApi } from '../../lib/hooks';
import { api } from '../../lib/api';
import { ConfirmDialog, LoadError, Notice, Segmented, TableScroll } from '../../ui';
import { CtlBadge, CtlButton, Kpi, PageHead, Panel, td, th } from '../ui';
import { cx, dateTime } from '../../lib/format';

const FLAG: Record<string, string> = {
  missing_coordinates: 'No coordinates', invalid_coordinates: 'Wrong coordinates', missing_operator: 'No operator', missing_address: 'No address', missing_connectors: 'No connectors',
  missing_power: 'No power', unknown_connector: 'Unknown plug', power_mismatch: 'Power does not fit', derived_id: 'No source ID', unverified_pricing: 'Price not confirmed',
  not_operating: 'Closed or inactive', missing_from_source: 'Gone from source', source_differs: 'Source differs',
};
const LICENSE = { unknown: ['no permission yet', 'amber'], requested: ['permission asked', 'blue'], permitted: ['permitted', 'green'], denied: ['not allowed', 'red'] } as const;
const SYNC = { never: ['never imported', 'muted'], ok: ['ok', 'green'], partial: ['some rows refused', 'amber'], failed: ['failed', 'red'] } as const;
const PAGE = 50;
const input = 'min-h-[40px] w-full rounded-[10px] border border-ctl-line bg-ctl-bg px-3 py-2 text-white';

type StationAction = 'edit' | 'verify' | 'unverify' | 'hide' | 'show' | 'duplicate' | 'not_duplicate';
type Dialog = { kind: 'source'; source?: EvcsSource } | { kind: 'sync'; source: EvcsSource } | { kind: 'station'; station: EvcsAdminStation; action: StationAction } | { kind: 'report'; report: EvcsReport; approve: boolean };
type Tab = 'stations' | 'reports' | 'sources' | 'imports';

const ACTION: Record<StationAction, { button: string; title: string; body: string; note?: string }> = {
  edit: { button: 'Edit', title: 'Correct this station', body: 'Your correction stays when the source is imported again.', note: 'Where do you know this from?' },
  verify: { button: 'Confirm', title: 'Mark as confirmed by the operator', body: 'Only after the operator confirmed the details to you. Later imports will not change them.', note: 'Who confirmed it, and when?' },
  unverify: { button: 'Undo confirmation', title: 'Remove the confirmation?', body: 'The details of the source are used again.' },
  hide: { button: 'Hide', title: 'Hide from drivers?', body: 'The record stays here and can be shown again.' },
  show: { button: 'Show', title: 'Show to drivers?', body: 'It appears on the map if its source is permitted and it has coordinates.' },
  duplicate: { button: 'Same station', title: 'Same station as the other one?', body: 'This record leaves the map. The other one stays.' },
  not_duplicate: { button: 'Different', title: 'Two different stations?', body: 'Both stay on the map, and we do not ask again.' },
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-ctl-sub">{label}</span>
      {children}
    </label>
  );
}

const fieldsText = (f: EvcsReport['fields']) => Object.entries(f).map(([k, v]) => `${k}: ${v}`).join(' · ');

export default function Directory() {
  const { user } = useAuth();
  const admin = can(user?.role, 'admin:audit');
  const [tab, setTab] = useState<Tab>('stations');
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [flag, setFlag] = useState('');
  const [offset, setOffset] = useState(0);
  const query = new URLSearchParams({ ...(search && { q: search }), ...(source && { source }), ...(flag && { flag }) }).toString();
  const over = useApi<EvcsOverview>('/api/control/directory');
  const list = useApi<{ total: number; rows: EvcsAdminStation[] }>('/api/control/directory/stations' + `?${query}&offset=${offset}&limit=${PAGE}`);
  const [dlg, setDlg] = useState<Dialog>();
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const [done, setDone] = useState<string>();
  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  useEffect(() => {
    const t = setTimeout(() => { setSearch(q.trim()); setOffset(0); }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const open = (d: Dialog) => {
    setErr(undefined);
    setDone(undefined);
    if (d.kind === 'source') {
      const s = d.source;
      setF({ id: s?.id ?? '', name: s?.name ?? '', url: s?.url ?? '', license: s?.license ?? '', licenseStatus: s?.licenseStatus ?? 'unknown', licenseEvidence: s?.licenseEvidence ?? '', attribution: s?.attribution ?? '', feedUrl: s?.feedUrl ?? '' });
    } else if (d.kind === 'station') {
      const s = d.station;
      setF({ note: '', name: s.name, operator: s.operator ?? '', address: s.address ?? '', city: s.city ?? '', province: s.province ?? '', lat: String(s.lat ?? ''), lng: String(s.lng ?? '') });
    } else setF({ note: '' });
    setDlg(d);
  };
  const reload = () => { over.reload(); list.reload(); };

  const submit = async () => {
    if (!dlg || busy) return;
    setErr(undefined);
    setBusy(true);
    try {
      if (dlg.kind === 'source') {
        await api('/api/control/directory/sources', { method: 'POST', body: f });
        setDone(`${f.name} saved.`);
      } else if (dlg.kind === 'sync') {
        const r = await api<Omit<EvcsImportResult, 'unchanged'> & { unchanged: number | boolean }>('/api/control/directory/sync', { method: 'POST', body: { source: dlg.source.id } });
        setDone(r.unchanged === true ? 'The source has no changes.' : `Sync done: ${r.created} new, ${r.updated} changed, ${r.missing} gone.`);
      } else if (dlg.kind === 'station') {
        const s = dlg.station;
        const fields: EvcsReport['fields'] = {};
        if (dlg.action === 'edit') {
          for (const k of ['name', 'operator', 'address', 'city', 'province'] as const) if (f[k].trim() && f[k].trim() !== (s[k] ?? '')) fields[k] = f[k].trim();
          if (f.lat !== String(s.lat ?? '') || f.lng !== String(s.lng ?? '')) {
            fields.lat = Number(f.lat);
            fields.lng = Number(f.lng);
            if (!f.lat.trim() || !f.lng.trim() || !Number.isFinite(fields.lat) || !Number.isFinite(fields.lng)) throw new Error('Enter latitude and longitude as numbers.');
          }
        }
        await api(`/api/control/directory/stations/${s.id}`, { method: 'POST', body: { action: dlg.action, fields, note: f.note } });
        setDone(`${s.name} updated.`);
      } else {
        await api(`/api/control/directory/reports/${dlg.report.id}`, { method: 'POST', body: { approve: dlg.approve, note: f.note || undefined } });
        setDone(dlg.approve ? 'Report approved. The map is updated.' : 'Report rejected.');
      }
      setDlg(undefined);
      reload();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string>();
  const save = async (format: EvcsFormat) => {
    setExporting(true);
    setDone(undefined);
    try {
      const rows: EvcsAdminStation[] = [];
      let total = 1;
      while (rows.length < total) {
        const p = await api<{ total: number; rows: EvcsAdminStation[] }>('/api/control/directory/stations' + `?${query}&offset=${rows.length}&limit=500`);
        if (!p.rows.length) break;
        rows.push(...p.rows);
        total = p.total;
      }
      const names = new Map(over.data?.sources.map((s) => [s.id, s.attribution ?? s.name]));
      const url = URL.createObjectURL(new Blob([toEvcsFile(rows.map((r) => ({ record: r, source: names.get(r.source) ?? r.source })), format)], { type: format === 'csv' ? 'text/csv' : 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: `evcs-directory.${format}` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setDone(`${rows.length} stations saved. Keep the credit line of each source when you share the file.`);
    } catch (e) {
      setDone(undefined);
      setExportError((e as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const d = over.data;
  const name = (id: string) => d?.sources.find((s) => s.id === id)?.name ?? id;
  const pending = d?.reports.filter((r) => r.status === 'pending').length ?? 0;
  const pick = (value: string) => { setFlag(value); setOffset(0); setTab('stations'); };
  const dialogTitle = !dlg ? '' : dlg.kind === 'source' ? (dlg.source ? dlg.source.name : 'Add a source') : dlg.kind === 'sync' ? `Sync ${dlg.source.name}?` : dlg.kind === 'station' ? ACTION[dlg.action].title : dlg.approve ? 'Approve this report?' : 'Reject this report?';

  return (
    <div className="flex flex-col gap-5">
      <PageHead title="Station directory" sub="Charging stations that are not on AChargeX. They have no live status and cannot be started." />
      <LoadError what="The directory" of={[over, list]} dark />
      {done && <Notice dark tone="success">{done}</Notice>}
      {exportError && <Notice dark tone="warn">Export failed: {exportError}</Notice>}
      {d && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Kpi label="Stations" value={d.counts.total} sub={`${d.counts.withCoordinates} with coordinates`} />
          <Kpi label="On the map" value={d.counts.published} tone="green" />
          <Kpi label="Confirmed" value={d.counts.verified} sub="by the operator" />
          <Kpi label="Possible copies" value={d.counts.duplicates} tone={d.counts.duplicates ? 'amber' : undefined} />
          <Kpi label="Reports" value={d.counts.pendingReports} sub="waiting" tone={d.counts.pendingReports ? 'amber' : undefined} />
        </div>
      )}
      <div className="scroll-x">
        <Segmented<Tab>
          dark
          label="Section"
          value={tab}
          onChange={setTab}
          options={[{ value: 'stations', label: 'Stations' }, { value: 'reports', label: `Reports${pending ? ` (${pending})` : ''}` }, { value: 'sources', label: 'Sources' }, { value: 'imports', label: 'Imports' }]}
        />
      </div>

      {tab === 'stations' && (
        <Panel
          title={list.data ? `${list.data.total} stations` : 'Stations'}
          pad={false}
          action={
            <span className="flex flex-wrap justify-end gap-2">
              {(['csv', 'json', 'geojson'] as const).map((x) => (
                <CtlButton key={x} disabled={exporting || !list.data?.total} aria-label={`Export ${x}`} onClick={() => { setExportError(undefined); void save(x); }}>{x === 'geojson' ? 'GeoJSON' : x.toUpperCase()}</CtlButton>
              ))}
            </span>
          }
        >
          <div className="grid gap-3 border-b border-ctl-line p-4 text-[13px] md:grid-cols-3">
            <Field label="Search"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, operator, city or source ID" className={input} /></Field>
            <Field label="Source">
              <select value={source} onChange={(e) => { setSource(e.target.value); setOffset(0); }} className={input}>
                <option value="">All sources</option>
                {d?.sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </Field>
            <Field label="Show">
              <select value={flag} onChange={(e) => pick(e.target.value)} className={input}>
                <option value="">Everything</option>
                <option value="duplicate">Possible copies</option>
                <option value="verified">Confirmed by the operator</option>
                <option value="hidden">Hidden</option>
                {Object.entries(FLAG).map(([k, label]) => <option key={k} value={k}>{label} ({d?.flags[k] ?? 0})</option>)}
              </select>
            </Field>
          </div>
          <ul className="divide-y divide-ctl-line">
            {list.data?.rows.map((s) => (
              <li key={s.id} className="flex flex-col gap-2 px-4 py-3 text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words text-[14px] font-semibold text-white">{s.name}</span>
                  {s.verification === 'operator_verified' && <CtlBadge tone="green">confirmed</CtlBadge>}
                  {s.hidden && <CtlBadge tone="red">hidden</CtlBadge>}
                  <CtlBadge>{name(s.source)}</CtlBadge>
                  <span className="num text-ctl-sub">confidence {s.confidence}/100</span>
                </div>
                <p className="break-words text-ctl-sub">
                  {[s.operator, s.address, s.city, s.province].filter(Boolean).join(' · ') || 'No operator or address'}
                  {s.lat !== undefined && <span className="num"> · {s.lat}, {s.lng}</span>}
                </p>
                <p className="break-words text-ctl-sub">
                  {s.connectors.length ? s.connectors.map((c) => [c.quantity && `${c.quantity}×`, c.type === 'Other' ? c.raw : c.type, c.powerKw && `${c.powerKw} kW`].filter(Boolean).join(' ')).join(' / ') : 'No connectors listed'}
                  {' · '}
                  {s.sourceUrl ? <a href={s.sourceUrl} target="_blank" rel="noreferrer" className="underline">{s.externalId}</a> : s.externalId}
                  {s.sourceUpdatedAt && ` · source date ${s.sourceUpdatedAt}`}
                </p>
                {s.flags.length > 0 && <div className="flex flex-wrap gap-1.5">{s.flags.map((x) => <CtlBadge key={x} tone="amber">{FLAG[x] ?? x}</CtlBadge>)}</div>}
                {s.duplicateState === 'suspected' && s.duplicateOf && (
                  <p className="text-ax-deal">Looks like {s.duplicateOf.name}{s.duplicateOf.onAchargex ? ', which is on AChargeX' : ''}</p>
                )}
                {admin && (
                  <div className="flex flex-wrap gap-2">
                    {([...(s.duplicateState === 'suspected' ? ['duplicate', 'not_duplicate'] : []), 'edit', s.verification === 'operator_verified' ? 'unverify' : 'verify', s.hidden ? 'show' : 'hide'] as StationAction[]).map((a) => (
                      <CtlButton key={a} aria-label={`${ACTION[a].button}: ${s.name}`} onClick={() => open({ kind: 'station', station: s, action: a })}>{ACTION[a].button}</CtlButton>
                    ))}
                  </div>
                )}
              </li>
            ))}
            {list.data?.rows.length === 0 && <li className="p-4 text-[13px] text-ctl-sub">{d?.counts.total ? 'No station matches.' : 'Nothing imported yet. Open Imports to add a file.'}</li>}
          </ul>
          {list.data && list.data.total > PAGE && (
            <div className="flex items-center justify-between gap-3 border-t border-ctl-line px-4 py-3 text-[13px] text-ctl-sub">
              <CtlButton disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</CtlButton>
              <span className="num">{offset + 1}–{Math.min(offset + PAGE, list.data.total)} of {list.data.total}</span>
              <CtlButton disabled={offset + PAGE >= list.data.total} onClick={() => setOffset(offset + PAGE)}>Next</CtlButton>
            </div>
          )}
        </Panel>
      )}

      {tab === 'reports' && (
        <Panel title="Reports from drivers" pad={false}>
          <ul className="divide-y divide-ctl-line">
            {d?.reports.map((r) => (
              <li key={r.id} className="flex flex-col gap-2 px-4 py-3 text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  <CtlBadge tone={r.status === 'pending' ? 'amber' : r.status === 'approved' ? 'green' : 'muted'}>{r.status}</CtlBadge>
                  <span className="font-semibold text-white">{r.kind === 'suggestion' ? `New: ${r.fields.name}` : (r.stationName ?? 'Station')}</span>
                  <span className="text-ctl-sub">{dateTime(r.at)}</span>
                </div>
                {Object.keys(r.fields).length > 0 && <p className="break-words">{fieldsText(r.fields)}</p>}
                {r.message && <p className="break-words text-ctl-sub">“{r.message}”</p>}
                {r.note && <p className="break-words text-ctl-sub">Note: {r.note}</p>}
                {admin && r.status === 'pending' && (
                  <div className="flex gap-2">
                    {Object.keys(r.fields).length > 0 && <CtlButton tone="primary" onClick={() => open({ kind: 'report', report: r, approve: true })}>Approve</CtlButton>}
                    <CtlButton onClick={() => open({ kind: 'report', report: r, approve: false })}>{Object.keys(r.fields).length > 0 ? 'Reject' : 'Close'}</CtlButton>
                  </div>
                )}
              </li>
            ))}
            {d?.reports.length === 0 && <li className="p-4 text-[13px] text-ctl-sub">No reports yet.</li>}
          </ul>
        </Panel>
      )}

      {tab === 'sources' && (
        <Panel title="Sources and permission" pad={false} action={admin ? <CtlButton onClick={() => open({ kind: 'source' })}>Add a source</CtlButton> : undefined}>
          <ul className="divide-y divide-ctl-line">
            {d?.sources.map((s) => (
              <li key={s.id} className="flex flex-col gap-2 px-4 py-3 text-[13px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-semibold text-white">{s.name}</span>
                  <CtlBadge tone={LICENSE[s.licenseStatus][1]}>{LICENSE[s.licenseStatus][0]}</CtlBadge>
                  <CtlBadge tone={SYNC[s.syncStatus][1]}>{SYNC[s.syncStatus][0]}</CtlBadge>
                </div>
                <p className="break-words text-ctl-sub">
                  {s.stations} stations{s.lastSyncAt && ` · last import ${dateTime(s.lastSyncAt)}`}{s.license && ` · ${s.license}`}{s.attribution && ` · credit: ${s.attribution}`}
                </p>
                {s.licenseEvidence && <p className="break-words text-ctl-sub">Permission: {s.licenseEvidence}</p>}
                {s.licenseStatus !== 'permitted' && <p className="text-ctl-sub">Nothing can be imported or shown until its permission is recorded.</p>}
                {admin && s.id !== 'drivers' && (
                  <div className="flex gap-2">
                    <CtlButton aria-label={`Edit source ${s.name}`} onClick={() => open({ kind: 'source', source: s })}>Edit</CtlButton>
                    {s.feedUrl && s.licenseStatus === 'permitted' && <CtlButton aria-label={`Sync ${s.name}`} onClick={() => open({ kind: 'sync', source: s })}>Sync now</CtlButton>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {tab === 'imports' && (
        <>
          {admin && d && <ImportPanel sources={d.sources} onSaved={(text) => { setDone(text); reload(); }} />}
          <Panel title="Import log" pad={false}>
            <TableScroll label="Import log">
              <table className="w-full min-w-[820px] text-[13px]">
                <thead>
                  <tr className="border-b border-ctl-line">
                    {['When', 'Source', 'File', 'Rows', 'New', 'Changed', 'Same', 'Refused', 'Gone'].map((h, i) => <th key={h} scope="col" className={cx(th, i > 2 && 'text-right')}>{h}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-ctl-line">
                  {d?.logs.map((l) => (
                    <tr key={l.id}>
                      <td className={cx(td, 'whitespace-nowrap')}>{dateTime(l.at)}</td>
                      <td className={td}>{name(l.source)}</td>
                      <td className={cx(td, 'max-w-[280px] break-words')}>
                        {l.origin}
                        {l.errors.length > 0 && <span className="block text-[12px] text-ax-deal">{l.errors[0].reason}{l.errors.length > 1 && ` (+${l.errors.length - 1} more)`}</span>}
                      </td>
                      {[l.processed, l.created, l.updated, l.unchanged, l.rejected, l.missing].map((n, i) => <td key={i} className={cx(td, 'num text-right')}>{n}</td>)}
                    </tr>
                  ))}
                  {d?.logs.length === 0 && <tr><td colSpan={9} className={cx(td, 'text-ctl-sub')}>No imports yet.</td></tr>}
                </tbody>
              </table>
            </TableScroll>
          </Panel>
        </>
      )}

      <ConfirmDialog
        open={!!dlg}
        dark
        busy={busy}
        title={dialogTitle}
        confirmLabel={!dlg ? '' : dlg.kind === 'source' ? 'Save source' : dlg.kind === 'sync' ? 'Sync now' : dlg.kind === 'station' ? (dlg.action === 'edit' ? 'Save' : ACTION[dlg.action].button) : dlg.approve ? 'Approve' : 'Reject'}
        onCancel={() => setDlg(undefined)}
        onConfirm={submit}
        body={
          dlg && (
            <div className="flex flex-col gap-3 text-[13px]">
              {dlg.kind === 'source' && (
                <>
                  {!dlg.source && <Field label="Short ID (small letters, numbers and dashes)"><input value={f.id} maxLength={40} onChange={set('id')} className={input} /></Field>}
                  <Field label="Name"><input value={f.name} maxLength={80} onChange={set('name')} className={input} /></Field>
                  <Field label="Website (https)"><input value={f.url} maxLength={500} onChange={set('url')} className={input} /></Field>
                  <Field label="Permission">
                    <select value={f.licenseStatus} onChange={set('licenseStatus')} className={input}>
                      <option value="unknown">Not asked yet</option>
                      <option value="requested">Asked, no answer yet</option>
                      <option value="permitted">Permitted</option>
                      <option value="denied">Not allowed</option>
                    </select>
                  </Field>
                  <Field label="Proof of permission (letter, date or licence link)"><input value={f.licenseEvidence} maxLength={500} onChange={set('licenseEvidence')} className={input} /></Field>
                  <Field label="Licence"><input value={f.license} maxLength={120} onChange={set('license')} className={input} /></Field>
                  <Field label="Credit line shown to drivers"><input value={f.attribution} maxLength={200} onChange={set('attribution')} className={input} /></Field>
                  <Field label="Feed address, if the source gave one (https)"><input value={f.feedUrl} maxLength={500} onChange={set('feedUrl')} className={input} /></Field>
                  <p className="text-ctl-sub">Do not put a password or key in an address.</p>
                </>
              )}
              {dlg.kind === 'sync' && <p>Reads the feed of this source now. Stations that are no longer in it leave the map, but stay here.</p>}
              {dlg.kind === 'station' && (
                <>
                  <p className="font-semibold text-white">{dlg.station.name}</p>
                  <p className="text-ctl-sub">{ACTION[dlg.action].body}</p>
                  {(dlg.action === 'duplicate' || dlg.action === 'not_duplicate') && <p>Other record: {dlg.station.duplicateOf?.name}</p>}
                  {dlg.action === 'edit' && (['name', 'operator', 'address', 'city', 'province', 'lat', 'lng'] as const).map((k) => (
                    <Field key={k} label={{ name: 'Name', operator: 'Operator', address: 'Address', city: 'City', province: 'Province', lat: 'Latitude', lng: 'Longitude' }[k]}>
                      <input value={f[k]} maxLength={160} onChange={set(k)} className={input} />
                    </Field>
                  ))}
                  {ACTION[dlg.action].note && <Field label={ACTION[dlg.action].note!}><input value={f.note} maxLength={300} onChange={set('note')} className={input} /></Field>}
                </>
              )}
              {dlg.kind === 'report' && (
                <>
                  <p className="font-semibold text-white">{dlg.report.stationName ?? dlg.report.fields.name}</p>
                  <p className="break-words">{fieldsText(dlg.report.fields) || dlg.report.message}</p>
                  {dlg.approve && <p className="text-ctl-sub">Check it first. These details go on the map, and later imports keep them.</p>}
                  <Field label="Note (optional)"><input value={f.note} maxLength={200} onChange={set('note')} className={input} /></Field>
                </>
              )}
              {err && <p role="alert" className="text-ax-deal">{err}</p>}
            </div>
          )
        }
      />
    </div>
  );
}

/** Choose a file, check it, then save it. Nothing is saved before the check was shown. */
function ImportPanel({ sources, onSaved }: { sources: EvcsSource[]; onSaved: (text: string) => void }) {
  const allowed = sources.filter((s) => s.licenseStatus === 'permitted' && s.id !== 'drivers');
  const [source, setSource] = useState('');
  const [file, setFile] = useState<{ name: string; text: string; format: EvcsFormat }>();
  const [full, setFull] = useState(false);
  const [check, setCheck] = useState<EvcsImportResult>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const reset = () => { setCheck(undefined); setErr(undefined); };

  const choose = async (f: File | undefined) => {
    reset();
    setFile(undefined);
    if (!f) return;
    const format = f.name.toLowerCase().match(/\.(csv|json|geojson)$/)?.[1] as EvcsFormat | undefined;
    if (!format) return setErr('Choose a .csv, .json or .geojson file. Save an Excel file as CSV first.');
    if (f.size > 4_000_000) return setErr('The file is larger than 4 MB.');
    setFile({ name: f.name, text: await f.text(), format });
  };
  const run = async (dryRun: boolean) => {
    if (!file || !source) return setErr('Choose a source and a file.');
    setErr(undefined);
    setBusy(true);
    try {
      const r = await api<EvcsImportResult>('/api/control/directory/import', { method: 'POST', body: { source, format: file.format, text: file.text, filename: file.name, full, dryRun } });
      if (dryRun) setCheck(r);
      else {
        reset();
        onSaved(`Imported: ${r.created} new, ${r.updated} changed, ${r.rejected} refused.`);
      }
    } catch (e) {
      setCheck(undefined);
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel title="Import a file">
      <div className="flex flex-col gap-3 text-[13px]">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Source (only those with permission)">
            <select value={source} onChange={(e) => { setSource(e.target.value); reset(); }} className={input}>
              <option value="">Choose a source</option>
              {allowed.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Field>
          <Field label="File (CSV, JSON or GeoJSON)"><input type="file" accept=".csv,.json,.geojson" onChange={(e) => void choose(e.target.files?.[0])} className={input} /></Field>
        </div>
        <label className="flex min-h-[44px] items-center gap-2">
          <input type="checkbox" checked={full} onChange={(e) => { setFull(e.target.checked); reset(); }} className="h-4 w-4" />
          This file is the whole list. Stations that are not in it leave the map.
        </label>
        {check && (
          <Notice dark title="Checked, nothing saved yet">
            {check.processed} rows: {check.created} new, {check.updated} changed, {check.unchanged} the same, {check.rejected} refused{full && `, ${check.missing} gone`}. {check.withCoordinates} have coordinates, {check.suspected} may be copies.
            {check.errors.slice(0, 5).map((e, i) => <span key={i} className="block">{e.row ? `Row ${e.row}: ` : ''}{e.reason}</span>)}
          </Notice>
        )}
        {err && <p role="alert" className="text-ax-deal">{err}</p>}
        <div className="flex gap-2">
          <CtlButton tone={check ? 'default' : 'primary'} disabled={busy} onClick={() => run(true)}>Check file</CtlButton>
          {check && <CtlButton tone="primary" disabled={busy} onClick={() => run(false)}>Import {check.created + check.updated + check.unchanged} stations</CtlButton>}
        </div>
      </div>
    </Panel>
  );
}
