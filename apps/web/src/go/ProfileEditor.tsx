import { useEffect, useState, type FormEvent } from 'react';
import { formatPhMobile, normalizePhMobile } from '@achargex/shared';
import { Button, Card, Input, Notice, SectionTitle } from '../ui';
import { api } from '../lib/api';

interface Profile {
  fullName: string | null;
  mobile: string | null;
}

/** Name and Philippine mobile number (Cloudflare backend, migration 0020). */
export function ProfileEditor() {
  const [p, setP] = useState<Profile>();
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState('');
  const [mobile, setMobile] = useState('');
  const [err, setErr] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Profile>('/api/profile').then(setP).catch((e: Error) => setErr(e.message));
  }, []);
  const open = () => {
    setName(p?.fullName ?? '');
    setMobile(p?.mobile ? formatPhMobile(p.mobile) : '');
    setErr(undefined);
    setSaved(false);
    setEdit(true);
  };
  const mobileOk = mobile.trim() === '' || normalizePhMobile(mobile) !== null;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!mobileOk) return setErr('Enter a Philippine mobile number, e.g. 0917 123 4567.');
    setBusy(true);
    setErr(undefined);
    try {
      setP(await api<Profile>('/api/profile', { method: 'PATCH', body: { fullName: name, mobile } }));
      setEdit(false);
      setSaved(true);
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SectionTitle className="mt-7">Profile</SectionTitle>
      <Card className="mt-3 p-4 text-[14px]">
        {!edit ? (
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{p?.fullName ?? (p ? 'No name set' : 'Loading…')}</p>
              <p className="num text-[13px] text-ax-muted">{p?.mobile ? formatPhMobile(p.mobile) : 'No mobile number'}</p>
            </div>
            <Button size="sm" variant="secondary" disabled={!p} onClick={open}>Edit profile</Button>
          </div>
        ) : (
          <form onSubmit={save} className="flex flex-col gap-3" noValidate>
            <Input label="Full name" autoComplete="name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} required />
            <Input label="Mobile number" type="tel" inputMode="tel" autoComplete="tel" value={mobile} maxLength={24} hint="Philippine mobile, e.g. 0917 123 4567 (optional)"
              onChange={(e) => setMobile(e.target.value)} />
            <div className="flex gap-2">
              <Button type="submit" size="sm" loading={busy} disabled={name.trim().length < 2}>Save</Button>
              <Button type="button" size="sm" variant="secondary" onClick={() => setEdit(false)}>Cancel</Button>
            </div>
          </form>
        )}
        {saved && <Notice tone="success" className="mt-3">Profile saved.</Notice>}
        {err && <Notice tone="error" className="mt-3">{err}</Notice>}
      </Card>
    </>
  );
}
