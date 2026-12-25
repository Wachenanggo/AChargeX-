import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Search, ScanLine, ChevronRight, Zap, Headset, UserRound, History, MapPin, ArrowUpRight, Route, Receipt } from 'lucide-react';
import { can, CONNECTOR_LABEL, type ChargingSession } from '@achargex/shared';
import { Logo, IconButton, SectionTitle, Card, Notice, ButtonLink, DemoBadge, Skeleton, EmptyState, LoadError } from '../../ui';
import { VehicleArt, EmptyArt } from '../../assets/illustrations';
import { useAuth } from '../../auth/AuthProvider';
import { useGo } from '../data';
import { useApi } from '../../lib/hooks';
import { useLive, useRefreshOn } from '../../lib/live';
import { Page } from '../GoLayout';
import { StationCard } from '../components/StationCard';
import { summarize } from '../components/station-utils';
import { dateTime, formatPhp, kwh } from '../../lib/format';

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

export default function Home() {
  const { user } = useAuth();
  const { stations, loading, offline, location, selectedVehicle } = useGo();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const canSessions = !!user && can(user.role, 'sessions:own') && !offline;
  const sessions = useApi<ChargingSession[]>(canSessions ? '/api/sessions' : null, [user?.id]);

  useRefreshOn(['charging_sessions'], sessions.reload);
  useLive((e) => {
    if (e.type === 'session' && e.session.userId === user?.id) {
      sessions.setData((list) => {
        const l = list ?? [];
        return l.some((s) => s.id === e.session.id) ? l.map((s) => (s.id === e.session.id ? e.session : s)) : [e.session, ...l];
      });
    }
  });

  const active = sessions.data?.find((s) => ['starting', 'charging', 'stopping'].includes(s.state));
  const recent = (sessions.data ?? []).filter((s) => s.state === 'completed').slice(0, 3);
  const nearby = useMemo(
    () =>
      stations
        .map((s) => ({ s, sum: summarize(s, location) }))
        .sort((a, b) => {
          const da = a.sum.distance;
          const db = b.sum.distance;
          if (da == null && db == null) return 0;
          if (da == null) return 1;
          if (db == null) return -1;
          return da - db;
        })
        .slice(0, 3),
    [stations, location],
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    nav(`/find${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`);
  };

  const firstName = user && user.role !== 'guest' ? user.name.split(' ')[0] : 'there';

  return (
    <Page wide>
      <header className="flex h-16 items-center justify-between lg:hidden">
        <Logo />
        <div className="flex gap-2">
          <IconButton label="Support" onClick={() => nav('/account#support')}>
            <Headset className="h-5 w-5" />
          </IconButton>
          <IconButton label="Account" dark onClick={() => nav('/account')}>
            <UserRound className="h-5 w-5" />
          </IconButton>
        </div>
      </header>

      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:gap-8 lg:pt-7">
        <div className="min-w-0">
          <section className="pt-1 lg:pt-0">
            <p className="text-[13px] font-semibold text-ax-green-text">{greeting()}</p>
            <div className="mt-1 flex items-end justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-[28px] font-extrabold leading-tight tracking-[-0.9px] sm:text-[32px]">
                  Ready to charge<span className="text-ax-green-text">?</span>
                </h1>
                <p className="mt-1 text-[14px] text-ax-muted">
                  {user && user.role !== 'guest' ? `Good to see you, ${firstName}.` : 'Find a charger and get moving.'}
                </p>
              </div>
              <Link to="/account" className="mb-1 hidden h-10 w-10 shrink-0 items-center justify-center rounded-full border border-ax-border bg-white text-ax-navy hover:bg-ax-surface lg:flex" aria-label="Account">
                <UserRound className="h-[18px] w-[18px]" />
              </Link>
            </div>
          </section>

          {offline && (
            <Notice tone="warn" title="Preview mode" className="mt-4">
              The AChargeX service is unreachable, so stations below are a static demo preview with no live availability. Charging is disabled.
            </Notice>
          )}

          {active && <ActiveSessionCard s={active} />}

          <section className="mt-5 rounded-[22px] border border-ax-border bg-white p-3.5 shadow-card sm:p-4">
            <form onSubmit={submit} className="flex gap-2" role="search">
              <label className="flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-[14px] border border-ax-border bg-ax-bg px-3.5 field-focus">
                <Search className="h-[18px] w-[18px] shrink-0 text-ax-muted" aria-hidden />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Station, city or destination"
                  aria-label="Search stations"
                  className="h-full w-full min-w-0 bg-transparent text-[14px] outline-none placeholder:text-ax-muted"
                />
              </label>
              <button type="submit" aria-label="Search" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-ax-navy text-white transition-colors hover:bg-[#223050] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ax-green">
                <ArrowUpRight className="h-5 w-5" aria-hidden />
              </button>
            </form>
            <div className="mt-3 flex items-center justify-between gap-3 px-1">
              <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-ax-muted">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-ax-green-text" aria-hidden />
                <span className="truncate">Near {location.label}</span>
              </span>
              <Link to="/find" className="shrink-0 text-[12px] font-semibold text-ax-green-text hover:text-ax-navy">Explore map</Link>
            </div>
          </section>

          <Link to="/scan" className="group mt-3 flex min-h-[88px] items-center gap-3 rounded-[20px] bg-ax-navy p-4 text-white transition-colors hover:bg-[#223050] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ax-green">
            <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] bg-ax-green">
              <ScanLine className="h-6 w-6 text-ax-navy" strokeWidth={2.2} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-bold">Already at a charger?</span>
              <span className="mt-0.5 block text-[12px] leading-snug text-ax-navy-sub">Scan its QR code to open the right connector</span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0 text-ax-navy-sub transition-transform group-hover:translate-x-0.5" aria-hidden />
          </Link>

          <div className="mt-3 grid grid-cols-2 gap-3 lg:hidden">
            {([['/trip', Route, 'Trip planner', 'Battery and stops'], ['/costs', Receipt, 'Charging costs', 'Log and spending']] as const).map(([to, Icon, label, sub]) => (
              <Link key={to} to={to} className="flex min-h-[72px] min-w-0 flex-col justify-center gap-1 rounded-[18px] border border-ax-border bg-white p-3.5 hover:shadow-card">
                <Icon className="h-5 w-5 text-ax-green-text" aria-hidden />
                <span className="text-[14px] font-bold leading-tight">{label}</span>
                <span className="text-[12px] text-ax-muted">{sub}</span>
              </Link>
            ))}
          </div>

          <SectionTitle className="mt-7" action={<Link to="/find" className="text-[13px] font-semibold text-ax-green-text">View all</Link>}>
            Nearby stations
          </SectionTitle>
          <p className="mt-1 text-[12px] text-ax-muted">Closest to {location.label}</p>
          <div className="mt-3 flex flex-col gap-3">
            {loading && [0, 1].map((k) => <Skeleton key={k} className="h-[132px] rounded-[20px]" />)}
            {!loading && nearby.length === 0 && <EmptyState art={<EmptyArt kind="stations" />} title="No stations yet">Try exploring another area on the map.</EmptyState>}
            {nearby.map(({ s, sum }) => (
              <StationCard key={s.id} station={s} sum={sum} offline={offline} to={`/station/${s.id}`} />
            ))}
          </div>
        </div>

        <aside className="min-w-0">
          <SectionTitle className="mt-7 lg:mt-0" action={<Link to="/garage" className="text-[13px] font-semibold text-ax-green-text">Garage</Link>}>
            Your vehicle
          </SectionTitle>
          {selectedVehicle ? (
            <Link to="/garage" className="mt-3 flex items-center gap-3 rounded-[18px] border border-ax-border bg-white p-3.5 transition-shadow hover:shadow-card">
              <span className="flex h-12 w-[72px] items-center justify-center rounded-[12px] bg-ax-surface">
                <VehicleArt body={selectedVehicle.bodyType} width={64} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{selectedVehicle.make} {selectedVehicle.model}</span>
                <span className="block truncate text-[13px] text-ax-muted">
                  {selectedVehicle.connectors.map((c) => CONNECTOR_LABEL[c]).join(' / ')}{selectedVehicle.batteryKwh ? ` · ${selectedVehicle.batteryKwh} kWh` : ''}
                </span>
              </span>
              <ChevronRight className="h-5 w-5 text-ax-muted" aria-hidden />
            </Link>
          ) : (
            <Card className="mt-3 flex items-center gap-3 p-4">
              <VehicleArt body="hatch" width={64} />
              <div className="min-w-0 flex-1 text-[13px] text-ax-muted">
                {user && can(user.role, 'vehicles:own') ? 'Add your EV to filter compatible chargers.' : 'Sign in to save your EV and filter compatible chargers.'}
              </div>
              <ButtonLink to={user && can(user.role, 'vehicles:own') ? '/garage' : '/signin'} variant="secondary" size="sm">
                {user && can(user.role, 'vehicles:own') ? 'Add' : 'Sign in'}
              </ButtonLink>
            </Card>
          )}

          <SectionTitle className="mt-7" action={canSessions && <Link to="/sessions" className="text-[13px] font-semibold text-ax-green-text">All sessions</Link>}>
            Recent charging
          </SectionTitle>
          <Card className="mt-3 divide-y divide-ax-border">
            {!canSessions && <p className="p-4 text-[13px] text-ax-muted">{offline ? 'Unavailable in preview mode.' : 'Sign in to see your charging history.'}</p>}
            <LoadError what="your sessions" of={[sessions]} className="m-3" />
            {canSessions && recent.length === 0 && !sessions.loading && !sessions.error && (
              <div className="flex items-center gap-3 p-4 text-[13px] text-ax-muted">
                <History className="h-5 w-5" aria-hidden /> No completed sessions yet.
              </div>
            )}
            {recent.map((s) => {
              const st = stations.find((x) => x.id === s.stationId);
              return (
                <Link key={s.id} to={`/session/${s.id}`} className="flex items-center gap-3 p-4 hover:bg-ax-bg">
                  <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-ax-mint">
                    <Zap className="h-4 w-4 fill-ax-green-text text-ax-green-text" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold">{st?.name ?? 'Charging session'}</span>
                    <span className="block text-[12px] text-ax-muted">{dateTime(s.stoppedAt ?? s.createdAt)} · {kwh(s.energyWh)} kWh</span>
                  </span>
                  <span className="flex flex-col items-end gap-1">
                    <span className="num text-[14px] font-bold">{formatPhp(s.costPhp)}</span>
                    {s.isSimulated && <DemoBadge />}
                  </span>
                </Link>
              );
            })}
          </Card>
        </aside>
      </div>
    </Page>
  );
}

function ActiveSessionCard({ s }: { s: ChargingSession }) {
  const pct = Math.min(100, Math.round((s.costPhp / s.limitPhp) * 100));
  return (
    <Link to={`/session/${s.id}`} className="mt-4 block rounded-[20px] bg-ax-navy-deep p-4 text-white">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-bold tracking-[1.4px] text-ax-green">{s.state === 'charging' ? 'CHARGING IN PROGRESS' : s.state === 'starting' ? 'STARTING…' : 'STOPPING…'}</p>
          <p className="num mt-1 text-[24px] font-bold">
            {kwh(s.energyWh)} <span className="font-sans text-[13px] font-medium text-ax-navy-sub">kWh</span>
          </p>
        </div>
        {s.isSimulated && <DemoBadge dark />}
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-ax-navy-line">
        <div className="h-full rounded-full bg-ax-green transition-all" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-2 flex justify-between text-[12px] text-ax-navy-sub">
        <span className="num">{formatPhp(s.costPhp)} of {formatPhp(s.limitPhp)}</span>
        <span className="font-semibold text-white">View session →</span>
      </div>
    </Link>
  );
}
