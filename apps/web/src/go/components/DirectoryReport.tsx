import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { EvcsReport } from '@achargex/shared';
import { useAuth } from '../../auth/AuthProvider';
import { api } from '../../lib/api';
import { Button, Chip, Input, Notice, Sheet } from '../../ui';
import type { ExternalStation } from './external-stations';

const PROBLEMS = { closed: 'Closed for good', details: 'Wrong details', place: 'Wrong place', other: 'Something else' } as const;
type Problem = keyof typeof PROBLEMS;

/** "14.5512, 121.0244" as copied from a map app. */
export function parsePlace(s: string): { lat: number; lng: number } | undefined {
  const m = s.trim().match(/^(-?\d{1,3}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) return undefined;
  const [lat, lng] = [Number(m[1]), Number(m[2])];
  return lat > 4.4 && lat < 21.3 && lng > 116.7 && lng < 126.8 ? { lat, lng } : undefined;
}

/** Report wrong information about a listed station, or suggest one we do not have (station = null). A person checks it before anything changes. */
export function DirectoryReport({ station, open, onClose }: { station: ExternalStation | null; open: boolean; onClose: () => void }) {
  const { user } = useAuth();
  const [problem, setProblem] = useState<Problem>('closed');
  const [f, setF] = useState({ name: '', operator: '', address: '', city: '', place: '', message: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => {
    setError(undefined);
    setF((x) => ({ ...x, [k]: e.target.value }));
  };

  useEffect(() => {
    if (!open) return;
    setProblem('closed');
    setF({ name: station?.name ?? '', operator: station?.operator ?? '', address: station?.address ?? '', city: station?.city ?? '', place: '', message: '' });
    setError(undefined);
    setSent(false);
  }, [open, station]);

  const here = () => {
    setError(undefined);
    if (!navigator.geolocation) return setError('Location is not available on this device.');
    navigator.geolocation.getCurrentPosition(
      (p) => setF((x) => ({ ...x, place: `${p.coords.latitude.toFixed(6)}, ${p.coords.longitude.toFixed(6)}` })),
      () => setError('Location permission was denied. Enter the coordinates instead.'),
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  };

  const showDetails = !station || problem === 'details';
  const showPlace = !station || problem === 'place';
  const send = async () => {
    setError(undefined);
    const fields: EvcsReport['fields'] = {};
    if (station && problem === 'closed') fields.state = 'closed';
    if (showDetails) {
      for (const k of ['name', 'operator', 'address', 'city'] as const) if (f[k].trim() && f[k].trim() !== (station?.[k] ?? '')) fields[k] = f[k].trim();
    }
    if (showPlace) {
      const at = parsePlace(f.place);
      if (!at) return setError('Enter the place as latitude and longitude, for example 14.5512, 121.0244.');
      Object.assign(fields, at);
    }
    if (!station && !fields.name) return setError('Enter the name of the station.');
    if (station && !Object.keys(fields).length && !f.message.trim()) return setError(problem === 'details' ? 'Change what is wrong, or describe it.' : 'Describe what is wrong.');
    setBusy(true);
    try {
      await api('/api/directory/reports', { method: 'POST', body: { kind: station ? 'correction' : 'suggestion', stationId: station?.id, fields, message: f.message.trim() || undefined } });
      setSent(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={station ? 'Report wrong information' : 'Suggest a station'}
      footer={
        sent || !user ? (
          <Button block variant="secondary" onClick={onClose}>Close</Button>
        ) : (
          <Button block onClick={send} loading={busy}>Send</Button>
        )
      }
    >
      {!user ? (
        <p className="pb-2 text-[14px]">
          <Link to="/signin" className="font-semibold underline">Sign in</Link> to send this, so we can stop spam.
        </p>
      ) : sent ? (
        <Notice tone="success" title="Thank you">We check it before anything changes on the map.</Notice>
      ) : (
        <div className="flex flex-col gap-4 pb-2">
          {station && (
            <div className="flex flex-col gap-3">
              <p className="text-[14px] font-semibold">{station.name}</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="What is wrong">
                {(Object.keys(PROBLEMS) as Problem[]).map((p) => (
                  <Chip key={p} active={problem === p} onClick={() => { setProblem(p); setError(undefined); }}>{PROBLEMS[p]}</Chip>
                ))}
              </div>
            </div>
          )}
          {showDetails && (
            <>
              <Input label="Station name" value={f.name} maxLength={160} onChange={set('name')} />
              <Input label={station ? 'Operator' : 'Operator (if you know it)'} value={f.operator} maxLength={160} onChange={set('operator')} />
              <Input label={station ? 'Address' : 'Address (if you know it)'} value={f.address} maxLength={160} onChange={set('address')} />
              <Input label="City" value={f.city} maxLength={160} onChange={set('city')} />
            </>
          )}
          {showPlace && (
            <div className="flex flex-col gap-2">
              <Input label="Coordinates" placeholder="14.5512, 121.0244" value={f.place} maxLength={60} onChange={set('place')} hint="Copy them from a map app, or use your location while you are there." />
              <Button variant="secondary" onClick={here}>Use my location</Button>
            </div>
          )}
          <Input label={station ? 'What is wrong?' : 'Anything else? (plugs, hours)'} value={f.message} maxLength={500} onChange={set('message')} />
          {error && <p role="alert" className="text-[13px] text-ax-busy">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}
