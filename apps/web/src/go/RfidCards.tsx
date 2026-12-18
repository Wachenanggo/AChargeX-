import { useEffect, useState, type FormEvent } from 'react';
import { CreditCard, Trash2 } from 'lucide-react';
import type { IdTag } from '@achargex/shared';
import { Button, Card, Input, Notice, SectionTitle } from '../ui';
import { api } from '../lib/api';

/** Last four characters only: the full card number is never shown again after linking. */
export const cardEnding = (t: Pick<IdTag, 'tag'>) => `•••• ${t.tag.slice(-4)}`;

/**
 * RFID cards linked to this account (Cloudflare backend). A card starts a charge only after
 * the driver chooses "Tap my card" for a session in the app, so its hold is already in place.
 */
export function RfidCards() {
  const [cards, setCards] = useState<IdTag[]>();
  const [err, setErr] = useState<string>();
  const [tag, setTag] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState<string>();

  const load = () => api<IdTag[]>('/api/id-tags').then(setCards).catch((e: Error) => setErr(e.message));
  useEffect(() => {
    load();
  }, []);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setErr(undefined);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(undefined);
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await act('add', () => api('/api/id-tags', { method: 'POST', body: { tag, label: label || undefined } }))) {
      setTag('');
      setLabel('');
    }
  };

  return (
    <>
      <SectionTitle className="mt-7">Charging cards</SectionTitle>
      <Card className="mt-3 p-4">
        <p className="text-[13px] text-ax-muted">
          Link an RFID charging card, then choose <span className="font-semibold text-ax-navy">Tap my card</span> when you start a session. A card on its own never starts a
          charge: the session and its payment are set up in the app first.
        </p>
        {cards && cards.length > 0 && (
          <ul className="mt-3 divide-y divide-ax-border">
            {cards.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 py-3">
                <CreditCard className="h-5 w-5 shrink-0 text-ax-navy" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[14px] font-semibold">{c.label ?? 'Charging card'}</p>
                  <p className="num text-[12px] text-ax-muted">
                    {cardEnding(c)} · {c.status === 'active' ? 'Active' : c.status === 'blocked' ? 'Blocked' : 'Expired'}
                    {c.isTest && ' · test card'}
                  </p>
                </div>
                {c.status !== 'expired' && (
                  <Button size="sm" variant="secondary" loading={busy === `s-${c.id}`}
                    onClick={() => act(`s-${c.id}`, () => api(`/api/id-tags/${c.id}`, { method: 'PATCH', body: { status: c.status === 'active' ? 'blocked' : 'active' } }))}>
                    {c.status === 'active' ? 'Block' : 'Unblock'}
                  </Button>
                )}
                <Button size="sm" variant="secondary" aria-label={`Remove ${c.label ?? 'card'} ${cardEnding(c)}`} loading={busy === `d-${c.id}`}
                  icon={<Trash2 className="h-4 w-4" aria-hidden />} onClick={() => act(`d-${c.id}`, () => api(`/api/id-tags/${c.id}`, { method: 'DELETE' }))} />
              </li>
            ))}
          </ul>
        )}
        {cards && cards.length === 0 && <p className="mt-3 text-[13px] text-ax-muted">No cards linked yet.</p>}
        {(cards?.length ?? 0) < 5 && (
          <form onSubmit={add} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Input label="Card number" value={tag} onChange={(e) => setTag(e.target.value)} placeholder="e.g. 04:A2:3B:9C" autoComplete="off" maxLength={40} required />
            <Input label="Name (optional)" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Blue card" maxLength={40} />
            <Button type="submit" loading={busy === 'add'} disabled={tag.trim().length < 4}>
              Link card
            </Button>
          </form>
        )}
        {err && (
          <Notice tone="warn" className="mt-3">
            {err}
          </Notice>
        )}
      </Card>
    </>
  );
}
