import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { Button, Card, Notice, SectionTitle } from '../ui';
import { api } from '../lib/api';

export interface InboxItem {
  id: string;
  event: string;
  data: Record<string, unknown>;
  status: 'queued' | 'sending' | 'sent' | 'failed' | 'skipped';
  readAt: string | null;
  createdAt: string;
}
interface Inbox {
  items: InboxItem[];
  unread: number;
  email: boolean;
}

const peso = (v: unknown) => (Number.isFinite(Number(v)) ? `₱${Number(v).toFixed(2)}` : '');

/** One-line title for an inbox item; text built from server data only. */
export function inboxTitle(n: Pick<InboxItem, 'event' | 'data'>): string {
  const station = typeof n.data.station === 'string' ? n.data.station : 'your station';
  switch (n.event) {
    case 'welcome': return 'Welcome to AChargeX';
    case 'charging_started': return `Charging started at ${station}`;
    case 'charging_completed': return `Charging complete at ${station}${n.data.costPhp != null ? ` · ${peso(n.data.costPhp)}` : ''}`;
    case 'charging_failed': return `Charging could not continue at ${station}`;
    case 'station_approved': return `${station} was approved`;
    case 'station_rejected': return `${station} needs changes`;
    case 'refund_completed': return `Refund completed${n.data.amountPhp != null ? ` · ${peso(n.data.amountPhp)}` : ''}`;
    case 'maintenance_alert': return `${n.data.severity === 'critical' ? 'Critical' : 'Warning'} at ${station}`;
    default: return 'Notification';
  }
}

/** Honest delivery label: "Emailed" only when the provider accepted it. */
export function deliveryLabel(s: InboxItem['status']): string {
  return s === 'sent' ? 'Emailed' : s === 'skipped' ? 'Email off' : s === 'failed' ? 'Email not delivered' : 'Email pending';
}

const when = (iso: string) => new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });

/** Notification inbox and email preference (Cloudflare backend, migration 0017). */
export function NotificationsPanel() {
  const [inbox, setInbox] = useState<Inbox>();
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState<string>();

  const load = () => api<Inbox>('/api/notifications').then(setInbox).catch((e: Error) => setErr(e.message));
  useEffect(() => {
    load();
  }, []);

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setErr(undefined);
    try {
      await fn();
      await load();
    } catch (e) {
      setErr((e as Error).message);
      await load();
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <>
      <SectionTitle className="mt-7">
        Notifications{inbox && inbox.unread > 0 && <span className="ml-2 rounded-full bg-ax-navy px-2 py-0.5 text-[11px] text-white">{inbox.unread} new</span>}
      </SectionTitle>
      <Card className="mt-3 p-4">
        {inbox && (
          <label className="flex items-center justify-between gap-3 text-[14px]">
            <span>
              <span className="font-semibold">Email me about charging and my account</span>
              <span className="block text-[12px] text-ax-muted">Sign-in and password emails are always sent.</span>
            </span>
            <input type="checkbox" className="h-5 w-5 accent-ax-navy" checked={inbox.email} disabled={busy === 'pref'}
              onChange={(e) => {
                const email = e.target.checked;
                setInbox({ ...inbox, email }); // shown at once; the reload in act() restores the server value on error
                act('pref', () => api('/api/notifications/preferences', { method: 'POST', body: { email } }));
              }} />
          </label>
        )}
        {!inbox && !err && <p className="text-[13px] text-ax-muted" role="status">Loading notifications…</p>}
        {inbox && inbox.items.length === 0 && <p className="mt-3 text-[13px] text-ax-muted">No notifications yet.</p>}
        {inbox && inbox.items.length > 0 && (
          <>
            <ul className="mt-3 divide-y divide-ax-border">
              {inbox.items.map((n) => (
                <li key={n.id} className="flex items-start gap-3 py-3">
                  <Bell className={`mt-0.5 h-4 w-4 shrink-0 ${n.readAt ? 'text-ax-muted' : 'text-ax-navy'}`} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className={`text-[14px] ${n.readAt ? '' : 'font-semibold'}`}>{inboxTitle(n)}</p>
                    <p className="text-[12px] text-ax-muted">
                      {when(n.createdAt)} · {deliveryLabel(n.status)}
                      {n.data.demo === true && ' · DEMO'}
                    </p>
                  </div>
                  {!n.readAt && (
                    <Button size="sm" variant="secondary" loading={busy === n.id} aria-label={`Mark "${inboxTitle(n)}" as read`}
                      onClick={() => act(n.id, () => api('/api/notifications/read', { method: 'POST', body: { ids: [n.id] } }))}>
                      Read
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {inbox.unread > 0 && (
              <Button className="mt-2" size="sm" variant="secondary" loading={busy === 'all'}
                onClick={() => act('all', () => api('/api/notifications/read', { method: 'POST', body: {} }))}>
                Mark all as read
              </Button>
            )}
          </>
        )}
        {err && <Notice tone="error" className="mt-3">{err}</Notice>}
      </Card>
    </>
  );
}
