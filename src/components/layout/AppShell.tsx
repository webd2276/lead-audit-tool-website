import * as React from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  Building2,
  CalendarClock,
  ChevronDown,
  GaugeCircle,
  LayoutDashboard,
  LogOut,
  Mail,
  Megaphone,
  Menu,
  Plug,
  Radar,
  Search,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/contexts/AuthContext';
import { cn, formatDateTime, initials } from '@/lib/utils';
import { Badge, Button, Kbd } from '@/components/ui/primitives';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/overlays';
import type { FollowupsResult, IntegrationStatus, LeadListResult } from '../../../shared/types';

const NAV_GROUPS: { label: string; items: { to: string; label: string; icon: React.ComponentType<{ className?: string }>; end?: boolean }[] }[] = [
  {
    label: 'Workspace',
    items: [
      { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
      { to: '/find-leads', label: 'Find Leads', icon: Radar },
      { to: '/audits', label: 'Website Audits', icon: GaugeCircle },
      { to: '/leads', label: 'Lead CRM', icon: Building2 },
    ],
  },
  {
    label: 'Outreach',
    items: [
      { to: '/email', label: 'Email Studio', icon: Mail },
      { to: '/campaigns', label: 'Campaigns', icon: Megaphone },
      { to: '/followups', label: 'Follow-ups', icon: CalendarClock },
    ],
  },
  {
    label: 'Configuration',
    items: [
      { to: '/integrations', label: 'Integrations', icon: Plug },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

const PAGE_TITLES: Record<string, string> = {
  '/': 'Overview',
  '/find-leads': 'Find Leads',
  '/audits': 'Website Audits',
  '/leads': 'Lead CRM',
  '/email': 'Email Studio',
  '/campaigns': 'Campaigns',
  '/followups': 'Follow-ups',
  '/integrations': 'Integrations',
  '/settings': 'Settings',
};

function SidebarContent({ onNavigate, followupCount }: { onNavigate?: () => void; followupCount: number }) {
  return (
    <>
      <div className="flex h-16 items-center gap-3 px-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-blue-600 shadow-md shadow-indigo-950/10">
          <Radar className="h-4.5 w-4.5 text-white" />
        </div>
        <div className="min-w-0">
          <div className="truncate text-[14px] font-semibold tracking-tight text-slate-900">DigitalWave</div>
          <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-indigo-600">Prospect AI</div>
        </div>
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 pb-6 pt-3 scrollbar-thin">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <div className="mb-1.5 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">{group.label}</div>
            <div className="space-y-0.5">
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    cn(
                      'group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] font-medium transition-all',
                      isActive
                        ? 'bg-indigo-50 text-indigo-700 shadow-[inset_0_0_0_1px_rgb(224_231_255)]'
                        : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900',
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <item.icon className={cn('h-[18px] w-[18px] transition-colors', isActive ? 'text-indigo-600' : 'text-slate-400 group-hover:text-slate-600')} />
                      <span className="flex-1">{item.label}</span>
                      {item.to === '/followups' && followupCount > 0 ? (
                        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-100 px-1.5 text-[11px] font-semibold text-rose-700">
                          {followupCount > 99 ? '99+' : followupCount}
                        </span>
                      ) : null}
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="m-3 rounded-2xl border border-indigo-100 bg-gradient-to-br from-indigo-50 via-white to-blue-50 p-4">
        <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-900">
          <Sparkles className="h-4 w-4 text-indigo-600" /> Evidence-first outreach
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
          Every score, finding and email claim is grounded in stored observations. Nothing is sent without your explicit confirmation.
        </p>
      </div>
    </>
  );
}

export function AppShell() {
  const { session, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [searchTerm, setSearchTerm] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  const searchInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(searchTerm.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);

  React.useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
      if (event.key === 'Escape') setSearchOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  React.useEffect(() => {
    if (searchOpen) window.setTimeout(() => searchInputRef.current?.focus(), 30);
  }, [searchOpen]);

  const { data: integrations } = useQuery({
    queryKey: ['integrations-status'],
    queryFn: () => apiFetch<IntegrationStatus>('/integrations/status'),
    staleTime: 60_000,
  });

  const { data: followups } = useQuery({
    queryKey: ['followups', 'shell-count'],
    queryFn: () => apiFetch<FollowupsResult>('/followups?view=all'),
    staleTime: 60_000,
  });

  const { data: searchResults, isFetching: searching } = useQuery({
    queryKey: ['global-search', debounced],
    queryFn: () => apiFetch<LeadListResult>(`/leads?pageSize=6&search=${encodeURIComponent(debounced)}`),
    enabled: searchOpen && debounced.length >= 2,
  });

  const overdue = followups?.counts.overdue ?? 0;
  const dueToday = followups?.counts.today ?? 0;
  const notificationCount = overdue + dueToday;
  const aiConfigured = integrations?.ai.configured ?? false;
  const email = session?.user.email ?? '';
  const title = PAGE_TITLES[location.pathname] ?? 'Workspace';

  async function handleLogout() {
    await logout();
    queryClient.clear();
  }

  function openResult(leadId: string) {
    setSearchOpen(false);
    setSearchTerm('');
    navigate(`/leads?lead=${encodeURIComponent(leadId)}`);
  }

  return (
    <div className="min-h-screen">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[268px] flex-col border-r border-slate-200/80 bg-white/90 backdrop-blur-xl lg:flex">
        <SidebarContent followupCount={overdue} />
      </aside>

      {/* Mobile sidebar */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-slate-950/40 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-[280px] max-w-[86vw] flex-col border-r border-slate-200 bg-white shadow-pop animate-in">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-4 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              aria-label="Close navigation"
            >
              <X className="h-4 w-4" />
            </button>
            <SidebarContent followupCount={overdue} onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      ) : null}

      <div className="lg:pl-[268px]">
        {/* Topbar */}
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slate-200/80 bg-white/80 px-4 backdrop-blur-xl sm:px-6 lg:px-8">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold tracking-tight text-slate-900">{title}</div>
            <div className="hidden text-[11px] text-slate-400 sm:block">DigitalWave Prospect AI</div>
          </div>

          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="group hidden h-9 w-full max-w-xs items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/80 px-3 text-left text-[13px] text-slate-400 transition hover:border-slate-300 hover:bg-white md:flex"
          >
            <Search className="h-4 w-4" />
            <span className="flex-1">Search leads, businesses, cities…</span>
            <span className="flex items-center gap-0.5">
              <Kbd>Ctrl</Kbd>
              <Kbd>K</Kbd>
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 md:hidden"
            aria-label="Search"
          >
            <Search className="h-5 w-5" />
          </button>

          {/* AI status */}
          <button
            type="button"
            onClick={() => navigate('/integrations')}
            className={cn(
              'hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition sm:inline-flex',
              aiConfigured
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100',
            )}
            title={integrations?.ai.message || 'AI status'}
          >
            <span className={cn('h-1.5 w-1.5 rounded-full', aiConfigured ? 'bg-emerald-500' : 'bg-slate-400')} />
            <Sparkles className="h-3 w-3" />
            {aiConfigured ? 'AI active' : 'Deterministic mode'}
          </button>

          {/* Notifications */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="relative rounded-lg p-2 text-slate-500 transition hover:bg-slate-100"
                aria-label={`Notifications${notificationCount ? ` (${notificationCount})` : ''}`}
              >
                <Bell className="h-[18px] w-[18px]" />
                {notificationCount > 0 ? (
                  <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[9px] font-bold text-white ring-2 ring-white">
                    {notificationCount > 9 ? '9+' : notificationCount}
                  </span>
                ) : null}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-80">
              <DropdownMenuLabel>Follow-up reminders</DropdownMenuLabel>
              {overdue > 0 ? (
                <DropdownMenuItem onSelect={() => navigate('/followups')} icon={CalendarClock}>
                  <span className="flex-1">
                    <span className="font-medium text-rose-600">{overdue} overdue follow-up{overdue === 1 ? '' : 's'}</span>
                    <span className="block text-xs text-slate-500">Review and reschedule or complete them.</span>
                  </span>
                </DropdownMenuItem>
              ) : null}
              {dueToday > 0 ? (
                <DropdownMenuItem onSelect={() => navigate('/followups')} icon={CalendarClock}>
                  <span className="flex-1">
                    <span className="font-medium text-slate-800">{dueToday} due today</span>
                    <span className="block text-xs text-slate-500">Reach out while it is timely.</span>
                  </span>
                </DropdownMenuItem>
              ) : null}
              {notificationCount === 0 ? (
                <div className="px-2.5 py-4 text-center text-xs text-slate-500">You are all caught up — no follow-ups due.</div>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Profile */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" className="flex items-center gap-2 rounded-xl p-1 pr-1.5 transition hover:bg-slate-100">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-indigo-600 to-blue-600 text-[11px] font-semibold text-white">
                  {initials(email.split('@')[0].replace(/[._-]+/g, ' ') || 'Admin')}
                </span>
                <ChevronDown className="hidden h-3.5 w-3.5 text-slate-400 sm:block" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-64">
              <DropdownMenuLabel>Signed in as</DropdownMenuLabel>
              <div className="px-2.5 pb-2">
                <div className="truncate text-[13px] font-medium text-slate-900">{email}</div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                  <Badge tone="indigo" className="px-1.5 py-0 text-[10px]">Admin</Badge>
                  <span>Session expires {formatDateTime(session?.expires_at)}</span>
                </div>
              </div>
              <DropdownMenuSeparator />
              <DropdownMenuItem icon={Settings} onSelect={() => navigate('/settings')}>
                Workspace settings
              </DropdownMenuItem>
              <DropdownMenuItem icon={Plug} onSelect={() => navigate('/integrations')}>
                Integrations
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger icon={LogOut} onSelect={() => void handleLogout()}>
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <Outlet />
        </main>
      </div>

      {/* Global search command palette */}
      {searchOpen ? (
        <div className="fixed inset-0 z-[80] flex items-start justify-center px-4 pt-[12vh]" role="dialog" aria-modal="true" aria-label="Global search">
          <div className="absolute inset-0 bg-slate-950/40 backdrop-blur-[2px]" onClick={() => setSearchOpen(false)} />
          <div className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-pop animate-in">
            <div className="flex items-center gap-3 border-b border-slate-100 px-4">
              <Search className="h-4.5 w-4.5 shrink-0 text-slate-400" />
              <input
                ref={searchInputRef}
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                placeholder="Search leads by business, contact, city or industry…"
                className="h-14 flex-1 bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400"
              />
              <button type="button" onClick={() => setSearchOpen(false)} className="rounded-md p-1 text-slate-400 hover:bg-slate-100" aria-label="Close search">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[52vh] overflow-y-auto p-2">
              {debounced.length < 2 ? (
                <div className="px-3 py-8 text-center text-sm text-slate-500">
                  Type at least 2 characters to search your CRM leads.
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                    {[
                      { label: 'Find new leads', to: '/find-leads' },
                      { label: 'Run an audit', to: '/audits' },
                      { label: 'Open Email Studio', to: '/email' },
                    ].map((item) => (
                      <Button
                        key={item.to}
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setSearchOpen(false);
                          navigate(item.to);
                        }}
                      >
                        {item.label}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : searching && !searchResults ? (
                <div className="px-3 py-8 text-center text-sm text-slate-500">Searching…</div>
              ) : searchResults && searchResults.items.length > 0 ? (
                <div className="space-y-0.5">
                  {searchResults.items.map((lead) => (
                    <button
                      key={lead.lead_id}
                      type="button"
                      onClick={() => openResult(lead.lead_id)}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-indigo-50/70"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
                        <Building2 className="h-4 w-4" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-900">{lead.business_name}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {[lead.industry, lead.city, lead.country].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <Badge tone="slate">{lead.status}</Badge>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setSearchOpen(false);
                      navigate(`/leads?search=${encodeURIComponent(debounced)}`);
                    }}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl px-3 py-2.5 text-[13px] font-medium text-indigo-600 hover:bg-indigo-50"
                  >
                    <Activity className="h-3.5 w-3.5" /> View all matching leads
                  </button>
                </div>
              ) : (
                <div className="px-3 py-8 text-center text-sm text-slate-500">
                  No leads match “{debounced}”.
                  <div className="mt-3">
                    <Button
                      variant="subtle"
                      size="sm"
                      onClick={() => {
                        setSearchOpen(false);
                        navigate('/find-leads');
                      }}
                    >
                      Discover leads instead
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
