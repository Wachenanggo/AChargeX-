import { useState, type FormEvent } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { LogOut, Building2, Gauge, Headset, ChevronRight, History, FlaskConical, Mail, Phone, KeyRound, Lock, FileText, Route, Receipt } from 'lucide-react';
import { can, ROLE_LABEL, type Role } from '@achargex/shared';
import { Button, Card, DemoBadge, Notice, SectionTitle, ButtonLink, Input, Select } from '../../ui';
import { api, getDemoStaffToken, setDemoStaffToken } from '../../lib/api';
import { useAuth } from '../../auth/AuthProvider';
import { useGo } from '../data';
import { Page } from '../GoLayout';
import { cx, MAP_APP_KEY, MAP_APPS, type MapApp } from '../../lib/format';
import { useLocalStorage } from '../../lib/hooks';
import { CHARGING_API_URL } from '../../lib/config';
import { RfidCards } from '../RfidCards';
import { NotificationsPanel } from '../NotificationsPanel';
import { AccountDeletion } from '../AccountDeletion';
import { ProfileEditor } from '../ProfileEditor';
import { YourCar } from '../YourCar';

const DEMO_ROLES: Role[] = ['driver', 'owner', 'operator', 'admin'];
const STAFF: Role[] = ['owner', 'operator', 'admin', 'super_admin'];

export default function Account() {
  const { user, mode, signOut, setDemoRoleFor } = useAuth();
  const { config, offline } = useGo();
  const nav = useNavigate();
  const [mapApp, setMapApp] = useLocalStorage<MapApp>(MAP_APP_KEY, 'google');

  return (
    <Page>
      <h1 className="pt-6 text-[26px] font-extrabold tracking-[-0.6px] lg:pt-8">Account</h1>

      <Card className="mt-5 flex items-center gap-3 p-4">
        <span className="flex h-12 w-12 items-center justify-center rounded-full bg-ax-navy text-[18px] font-bold text-white">{(user?.name ?? 'G').slice(0, 1).toUpperCase()}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[16px] font-bold">{user?.name ?? 'Guest'}</p>
          <p className="flex items-center gap-2 truncate text-[13px] text-ax-muted">
            {user?.email ?? ROLE_LABEL[user?.role ?? 'guest']} {user?.isDemo && <DemoBadge />}
          </p>
        </div>
        {(!user || user.role === 'guest') && <ButtonLink to="/signin" size="sm">Sign in</ButtonLink>}
      </Card>

      {CHARGING_API_URL && user && user.role !== 'guest' && !user.isDemo && !offline && <ProfileEditor />}
      {user && can(user.role, 'vehicles:own') && !offline && <YourCar />}

      <SectionTitle className="mt-7">Your AChargeX</SectionTitle>
      <Card className="mt-3 divide-y divide-ax-border">
        <Row to="/sessions" icon={<History className="h-5 w-5" />} label="Charging sessions" />
        <Row to="/costs" icon={<Receipt className="h-5 w-5" />} label="Charging costs" sub="Your log and spending, on this device" />
        <Row to="/trip" icon={<Route className="h-5 w-5" />} label="Trip planner" sub="Battery on arrival and charging stops" />
        {user && user.role !== 'guest' && !user.isDemo && <Row to="/new-password" icon={<KeyRound className="h-5 w-5" />} label="Change password" />}
        {user && can(user.role, 'network:manage_own_stations') && <Row to="/network" icon={<Building2 className="h-5 w-5" />} label="AChargeX Network" sub="Manage your stations" />}
        {user && can(user.role, 'control:view') && <Row to="/control" icon={<Gauge className="h-5 w-5" />} label="AChargeX Control" sub="Chargers, sessions and operations" />}
        {user && !can(user.role, 'network:manage_own_stations') && user.role !== 'guest' && <Row to="/network" icon={<Building2 className="h-5 w-5" />} label="Own a charger?" sub="List it on AChargeX Network" />}
      </Card>

      <Card className="mt-3 p-4">
        <Select label="Open directions in" value={mapApp in MAP_APPS ? mapApp : 'google'} onChange={(e) => setMapApp(e.target.value as MapApp)} hint="Kept on this device">
          {Object.entries(MAP_APPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
      </Card>

      {/* RFID cards exist on the Cloudflare backend only (migration 0013). */}
      {CHARGING_API_URL && user && user.role !== 'guest' && !offline && <RfidCards />}

      {/* Notification inbox exists on the Cloudflare backend only (migration 0017). */}
      {CHARGING_API_URL && user && user.role !== 'guest' && !offline && <NotificationsPanel />}
      {CHARGING_API_URL && user && user.role !== 'guest' && !user.isDemo && !offline && <AccountDeletion />}

      {mode === 'demo' && (
        <>
          <SectionTitle className="mt-7">Demo mode</SectionTitle>
          <Card className="mt-3 p-4">
            <p className="flex items-center gap-2 text-[14px] font-semibold">
              <FlaskConical className="h-4 w-4 text-ax-green-text" /> Explore as a different role
            </p>
            <p className="mt-1 text-[13px] text-ax-muted">Only available while Supabase Auth isn't configured. Real roles are assigned server-side.</p>
            <DemoRoles locked={!!config?.demoStaffLocked} current={user?.role} onPick={setDemoRoleFor} />
          </Card>
        </>
      )}

      <SectionTitle className="mt-7">
        <span id="support">Support</span>
      </SectionTitle>
      <Card className="mt-3 divide-y divide-ax-border">
        <a href="mailto:support@achargex.ph" className="flex items-center gap-3 p-4 hover:bg-ax-bg">
          <Mail className="h-5 w-5" /> <span className="flex-1 text-[14px] font-semibold">support@achargex.ph</span>
        </a>
        <div className="flex items-center gap-3 p-4 text-[14px] text-ax-muted">
          <Phone className="h-5 w-5" /> On-site emergencies: use the charger's emergency stop and call the number on the station signage.
        </div>
        <div className="flex items-center gap-3 p-4 text-[13px] text-ax-muted">
          <Headset className="h-5 w-5" /> Service: {offline ? 'unreachable (preview mode)' : config?.demoMode ? 'demo mode · simulator' : 'live'}
        </div>
        <Row to="/privacy" icon={<FileText className="h-5 w-5" />} label="Privacy notice" sub="Draft, pending legal review" />
        <Row to="/terms" icon={<FileText className="h-5 w-5" />} label="Terms of use" sub="Draft, pending legal review" />
      </Card>

      {mode === 'demo' && (
        <Notice tone="warn" className="mt-6" title="This build is a demo">
          Stations, chargers and payments are simulated. Configure Supabase and a payment provider for production — see DEPLOY.md.
        </Notice>
      )}

      {user && (
        <Button
          variant="secondary"
          block
          size="lg"
          className="mt-6"
          icon={<LogOut className="h-4 w-4" />}
          onClick={async () => {
            await signOut();
            nav('/signin');
          }}
        >
          Sign out
        </Button>
      )}
    </Page>
  );
}

function Row({ to, icon, label, sub }: { to: string; icon: React.ReactNode; label: string; sub?: string }) {
  return (
    <Link to={to} className="flex items-center gap-3 p-4 hover:bg-ax-bg">
      <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-ax-surface">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-semibold">{label}</span>
        {sub && <span className="block text-[12px] text-ax-muted">{sub}</span>}
      </span>
      <ChevronRight className="h-4 w-4 text-ax-muted" />
    </Link>
  );
}

/** Demo role switcher. When the server locks staff roles, ask for the operator's passcode first. */
function DemoRoles({ locked, current, onPick }: { locked: boolean; current?: Role; onPick: (r: Role) => void }) {
  const [token, setToken] = useState(() => getDemoStaffToken());
  const [pass, setPass] = useState('');
  const [err, setErr] = useState<string>();
  const [busy, setBusy] = useState(false);
  const staffOpen = !locked || !!token;

  const unlock = async (e: FormEvent) => {
    e.preventDefault();
    setErr(undefined);
    setBusy(true);
    try {
      const r = await api<{ token: string }>('/api/demo/unlock', { method: 'POST', body: { passcode: pass } });
      setDemoStaffToken(r.token);
      setToken(r.token);
      setPass('');
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {DEMO_ROLES.map((r) => {
          const disabled = STAFF.includes(r) && !staffOpen;
          return (
            <button
              key={r}
              type="button"
              aria-pressed={current === r}
              disabled={disabled}
              onClick={() => onPick(r)}
              className={cx(
                'inline-flex h-11 items-center justify-center gap-1.5 rounded-[12px] border text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-50',
                current === r ? 'border-ax-navy bg-ax-navy text-white' : 'border-ax-border hover:bg-ax-surface',
              )}
            >
              {disabled && <Lock className="h-3.5 w-3.5" aria-hidden />}
              {ROLE_LABEL[r]}
            </button>
          );
        })}
      </div>
      {locked && !token && (
        <form onSubmit={unlock} className="mt-4 flex flex-col gap-2 border-t border-ax-border pt-4">
          <p className="text-[13px] text-ax-muted">Owner, operator and admin views are locked on this public demo. Enter the staff passcode from the operator to unlock them.</p>
          <Input label="Staff passcode" type="password" autoComplete="off" value={pass} onChange={(e) => setPass(e.target.value)} leading={<KeyRound className="h-4 w-4 text-ax-muted" />} error={err} />
          <Button type="submit" variant="secondary" loading={busy} disabled={!pass}>
            Unlock staff views
          </Button>
        </form>
      )}
      {locked && token && (
        <p className="mt-3 flex items-center justify-between gap-2 text-[12px] text-ax-muted">
          Staff views unlocked on this device.
          <button
            type="button"
            className="font-semibold text-ax-green-text"
            onClick={() => {
              setDemoStaffToken(null);
              setToken(null);
              if (current && STAFF.includes(current)) onPick('driver');
            }}
          >
            Lock again
          </button>
        </p>
      )}
    </>
  );
}
