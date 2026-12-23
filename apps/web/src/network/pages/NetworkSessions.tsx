import type { ChargingSession } from '@achargex/shared';
import { Download } from 'lucide-react';
import { Button, Card, EmptyState, Skeleton, DemoBadge, TableScroll, LoadError } from '../../ui';
import { downloadText, manilaStamp, toCsv } from '../../lib/csv';
import { EmptyArt } from '../../assets/illustrations';
import { useApi } from '../../lib/hooks';
import { dateTime, formatPhp, kwh } from '../../lib/format';
import { useMyStations } from './Dashboard';

export default function NetworkSessions() {
  const q = useApi<Omit<ChargingSession, 'userId'>[]>('/api/network/sessions');
  const st = useMyStations();
  const name = (id: string) => st.data?.find((s) => s.id === id)?.name ?? id;
  const exportCsv = () => {
    const rows = (q.data ?? []).map((s) => [
      manilaStamp(s.startedAt ?? s.createdAt), manilaStamp(s.stoppedAt), name(s.stationId), s.chargerIdentity, s.state,
      (s.energyWh / 1000).toFixed(3), s.costPhp.toFixed(2), s.isSimulated ? 'DEMO' : '',
    ]);
    const header = ['Started (Asia/Manila)', 'Stopped (Asia/Manila)', 'Station', 'Charger', 'State', 'Energy (kWh)', 'Amount (PHP)', 'Demo'];
    downloadText(toCsv(header, rows), `achargex-sessions-${manilaStamp(new Date().toISOString()).slice(0, 10)}.csv`);
  };
  return (
    <>
      <h1 className="text-[26px] font-extrabold tracking-[-0.6px]">Session records</h1>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-3">
        <p className="text-[14px] text-ax-muted">Sessions at your stations. Driver identities are not shared with owners.</p>
        {!!q.data?.length && (
          <Button size="sm" variant="secondary" icon={<Download className="h-4 w-4" aria-hidden />} onClick={exportCsv}>Download CSV</Button>
        )}
      </div>
      <LoadError what="your session records" of={[q]} className="mt-4" />
      {q.loading ? (
        <Skeleton className="mt-4 h-40" />
      ) : !q.data?.length ? !q.error && (
        <EmptyState art={<EmptyArt kind="sessions" />} title="No sessions yet" />
      ) : (
        <Card className="mt-4 overflow-hidden">
         <TableScroll label="Charging sessions">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <thead className="bg-ax-surface text-[11px] uppercase tracking-[1.2px] text-ax-muted">
              <tr>
                <th scope="col" className="px-4 py-3">Started</th>
                <th scope="col" className="px-4 py-3">Station</th>
                <th scope="col" className="px-4 py-3">Charger</th>
                <th scope="col" className="px-4 py-3">State</th>
                <th scope="col" className="px-4 py-3 text-right">Energy</th>
                <th scope="col" className="px-4 py-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ax-border">
              {q.data.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-3">{dateTime(s.startedAt ?? s.createdAt)}</td>
                  <td className="px-4 py-3 font-semibold">{name(s.stationId)}</td>
                  <td className="num px-4 py-3">{s.chargerIdentity}</td>
                  <td className="px-4 py-3">
                    {s.state} {s.isSimulated && <DemoBadge className="ml-1" />}
                  </td>
                  <td className="num px-4 py-3 text-right">{kwh(s.energyWh)} kWh</td>
                  <td className="num px-4 py-3 text-right">{formatPhp(s.costPhp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
         </TableScroll>
        </Card>
      )}
    </>
  );
}
