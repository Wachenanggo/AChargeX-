import { useEffect, useState } from 'react';
import { Button, Card, ConfirmDialog, Notice, SectionTitle } from '../ui';
import { api } from '../lib/api';

interface DeletionStatus {
  status: 'none' | 'requested' | 'cancelled' | 'completed';
  requestedAt?: string;
  blockers: string[];
}
const BLOCKER: Record<string, string> = {
  active_session: 'finish your active charging session',
  active_reservation: 'cancel your open reservation',
  owner_balance: 'settle your station earnings with AChargeX',
  open_payout: 'wait until your payout is finished',
  owns_stations: 'suspend or hand over your stations in AChargeX Network',
};

/** Request (or cancel) account deletion; AChargeX support completes it (migration 0018). */
export function AccountDeletion() {
  const [st, setSt] = useState<DeletionStatus>();
  const [err, setErr] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<DeletionStatus>('/api/account/deletion').then(setSt).catch((e: Error) => setErr(e.message));
  }, []);
  const send = async (action: 'request' | 'cancel') => {
    setBusy(true);
    setErr(undefined);
    try {
      setSt(await api<DeletionStatus>('/api/account/deletion', { method: 'POST', body: { action } }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };

  return (
    <>
      <SectionTitle className="mt-7">Delete account</SectionTitle>
      <Card className="mt-3 p-4 text-[13px]">
        {st?.status === 'requested' ? (
          <>
            <p className="font-semibold text-ax-navy">Deletion requested</p>
            <p className="mt-1 text-ax-muted">AChargeX support will remove your personal data. Charging receipts and payment records are kept, without your name, because the law requires them.</p>
            {st.blockers.length > 0 && <Notice tone="warn" className="mt-3">Before we can finish: {st.blockers.map((b) => BLOCKER[b] ?? b).join('; ')}.</Notice>}
            <Button className="mt-3" size="sm" variant="secondary" loading={busy} onClick={() => send('cancel')}>Cancel request</Button>
          </>
        ) : (
          <>
            <p className="text-ax-muted">Ask AChargeX to delete your account. Your name, email, vehicles, charging cards and notifications are removed; receipts and payment records are kept without your name.</p>
            <Button className="mt-3" size="sm" variant="secondary" disabled={!st} onClick={() => setConfirm(true)}>Request account deletion</Button>
          </>
        )}
        {err && <Notice tone="error" className="mt-3">{err}</Notice>}
      </Card>
      <ConfirmDialog danger open={confirm} busy={busy} title="Request account deletion?" confirmLabel="Request deletion"
        body="Support will delete your account. This cannot be undone once completed; you can cancel until then." onConfirm={() => send('request')} onCancel={() => setConfirm(false)} />
    </>
  );
}
