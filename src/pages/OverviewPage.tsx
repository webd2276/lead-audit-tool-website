import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowRight,
  ArrowUpRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  GaugeCircle,
  Globe2,
  Mail,
  Plus,
  Radar,
  Reply,
  Search,
  Send,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import type { DashboardStats } from '../../shared/types';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, ErrorState, PageHeader, Skeleton } from '@/components/ui/primitives';
import { formatDateTime, formatRelative } from '@/lib/utils';
import { LEAD_STATUS_TONES } from '@/lib/domain';

const CHART_COLORS = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#f43f5e', '#8b5cf6', '#14b8a6', '#64748b', '#84cc16'];

function shortDay(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name?: string; value?: number; color?: string }>; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs shadow-pop">
      <div className="mb-1 font-semibold text-slate-700">{label && label.includes('-') ? (label.length === 7 ? label : shortDay(label)) : label}</div>
      {payload.map((entry) => (
        <div key={entry.name} className="flex items-center gap-2 text-slate-600">
          <span className="h-2 w-2 rounded-full" style={{ background: entry.color }} />
          <span className="capitalize">{entry.name}</span>
          <span className="ml-auto pl-3 font-semibold text-slate-900">{entry.value}</span>
        </div>
      ))}
    </div>
  );
}

function MetricCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = 'indigo',
  loading,
}: {
  label: string;
  value: number | string;
  hint?: string;
  icon: React.ComponentType<{ className?: string }>;
  tone?: 'indigo' | 'blue' | 'emerald' | 'amber' | 'rose' | 'slate' | 'violet';
  loading?: boolean;
}) {
  const tones: Record<string, string> = {
    indigo: 'bg-indigo-50 text-indigo-600',
    blue: 'bg-blue-50 text-blue-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
    slate: 'bg-slate-100 text-slate-600',
    violet: 'bg-violet-50 text-violet-600',
  };
  return (
    <Card className="card-hover p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium text-slate-500">{label}</div>
          {loading ? <Skeleton className="mt-2 h-8 w-16" /> : <div className="mt-1 text-[26px] font-semibold leading-tight tracking-tight text-slate-900">{value}</div>}
          {hint ? <div className="mt-1 truncate text-xs text-slate-400">{hint}</div> : null}
        </div>
        <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tones[tone]}`}>
          <Icon className="h-[18px] w-[18px]" />
        </div>
      </div>
    </Card>
  );
}

function ConversionStat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
      <div className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{label}</div>
      <div className="mt-1 flex items-end gap-1.5">
        <span className="text-xl font-semibold tracking-tight text-slate-900">{value}%</span>
        <span className={`mb-0.5 text-[11px] font-medium ${tone}`}>actual</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200/70">
        <div className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-blue-500" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
      </div>
    </div>
  );
}

export default function OverviewPage() {
  const navigate = useNavigate();
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['dashboard-stats'],
    queryFn: () => apiFetch<DashboardStats>('/dashboard/stats'),
  });

  if (isError && !data) {
    return (
      <Card>
        <ErrorState message={errorMessage(error)} onRetry={() => void refetch()} />
      </Card>
    );
  }

  const m = data?.metrics;
  const c = data?.conversion;
  const charts = data?.charts;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Command center"
        title="Overview"
        description="A live picture of your pipeline, audits and outreach â€” calculated only from records stored in your CRM."
        actions={
          <>
            <Button variant="outline" onClick={() => navigate('/audits')}>
              <GaugeCircle /> Audit a website
            </Button>
            <Button variant="gradient" onClick={() => navigate('/find-leads')}>
              <Radar /> Find leads
            </Button>
          </>
        }
      />

      {/* Primary metrics */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Total leads" value={m?.total_leads ?? 0} hint={`${m?.new_leads ?? 0} awaiting qualification`} icon={Building2} tone="indigo" loading={isLoading} />
        <MetricCard label="Qualified leads" value={m?.qualified_leads ?? 0} hint="Scored from audit evidence" icon={Target} tone="blue" loading={isLoading} />
        <MetricCard label="Emails sent" value={m?.emails_sent ?? 0} hint={`${m?.email_drafts ?? 0} drafts waiting`} icon={Send} tone="violet" loading={isLoading} />
        <MetricCard label="Replies received" value={m?.replies_received ?? 0} hint={`${m?.interested_prospects ?? 0} interested prospects`} icon={Reply} tone="emerald" loading={isLoading} />
      </div>

      {/* Quick actions for new workspace */}
      {!isLoading && m && m.total_leads === 0 ? (
        <Card className="overflow-hidden border-indigo-100 bg-gradient-to-br from-indigo-50/80 via-white to-blue-50/70">
          <div className="grid gap-6 p-6 sm:p-8 lg:grid-cols-[1.2fr_1fr] lg:items-center">
            <div>
              <Badge tone="indigo" className="mb-3">
                <Sparkles className="h-3 w-3" /> Getting started
              </Badge>
              <h2 className="text-balance text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">Your workspace is ready. Bring in your first prospect.</h2>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-slate-600">
                Start by discovering local businesses with Find Leads (free OpenStreetMap or Google Places) or add a lead manually. Then run a website audit to ground your
                qualification and outreach in real observations.
              </p>
              <div className="mt-5 flex flex-wrap gap-2.5">
                <Button variant="gradient" onClick={() => navigate('/find-leads')}>
                  <Search /> Discover leads
                </Button>
                <Button variant="outline" onClick={() => navigate('/leads?new=1')}>
                  <Plus /> Add a lead manually
                </Button>
                <Button variant="ghost" onClick={() => navigate('/integrations')}>
                  Check integrations <ArrowRight />
                </Button>
              </div>
            </div>
            <div className="grid gap-3">
              {[
                { step: '01', title: 'Discover or import leads', copy: 'Find businesses by niche and city, or import a CSV.', icon: Radar },
                { step: '02', title: 'Audit their websites', copy: 'Collect real technical, SEO, mobile and accessibility signals.', icon: GaugeCircle },
                { step: '03', title: 'Qualify and draft outreach', copy: 'Score opportunities, review drafts, approve and send via Gmail.', icon: Mail },
              ].map((item) => (
                <div key={item.step} className="flex items-center gap-3.5 rounded-2xl border border-white bg-white/90 p-3.5 shadow-card">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                    <item.icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-indigo-500">Step {item.step}</div>
                    <div className="text-sm font-medium text-slate-900">{item.title}</div>
                    <div className="text-xs text-slate-500">{item.copy}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Card>
      ) : null}

      {/* Opportunity snapshot */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          { label: 'Redesign opportunities', value: m?.redesign_opportunities ?? 0, icon: Globe2, tone: 'rose' as const, to: '/leads?category=REDESIGN_REQUIRED' },
          { label: 'E-commerce opportunities', value: m?.ecommerce_opportunities ?? 0, icon: Building2, tone: 'violet' as const, to: '/leads?category=ECOMMERCE_OPPORTUNITY' },
          { label: 'New website opportunities', value: m?.new_website_opportunities ?? 0, icon: Radar, tone: 'indigo' as const, to: '/leads?category=NEW_WEBSITE_OPPORTUNITY' },
          { label: 'Performance opportunities', value: m?.performance_opportunities ?? 0, icon: TrendingUp, tone: 'amber' as const, to: '/leads?category=PERFORMANCE_IMPROVEMENT' },
        ].map((item) => (
          <button key={item.label} type="button" onClick={() => navigate(item.to)} className="card card-hover group flex items-center gap-4 p-4 text-left">
            <span
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                { rose: 'bg-rose-50 text-rose-600', violet: 'bg-violet-50 text-violet-600', indigo: 'bg-indigo-50 text-indigo-600', amber: 'bg-amber-50 text-amber-600' }[item.tone]
              }`}
            >
              <item.icon className="h-[18px] w-[18px]" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-slate-500">{item.label}</div>
              {isLoading ? <Skeleton className="mt-1.5 h-6 w-10" /> : <div className="text-xl font-semibold tracking-tight text-slate-900">{item.value}</div>}
            </div>
            <ArrowUpRight className="h-4 w-4 text-slate-300 transition group-hover:text-indigo-500" />
          </button>
        ))}
      </div>

      {/* Charts row */}
      <div className="grid gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader className="flex-row items-start justify-between gap-3">
            <div>
              <CardTitle>Lead acquisition</CardTitle>
              <CardDescription>Leads added and qualified over the last 30 days.</CardDescription>
            </div>
            <Badge tone="slate">Last 30 days</Badge>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-64 w-full" />
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={charts?.lead_acquisition ?? []} margin={{ top: 8, right: 8, left: -22, bottom: 0 }}>
                    <defs>
                      <linearGradient id="leadsGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#4f46e5" stopOpacity={0.24} />
                        <stop offset="100%" stopColor="#4f46e5" stopOpacity={0.01} />
                      </linearGradient>
                      <linearGradient id="qualifiedGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#0ea5e9" stopOpacity={0.18} />
                        <stop offset="100%" stopColor="#0ea5e9" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={shortDay} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={28} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} width={36} />
                    <RechartsTooltip content={<ChartTooltip />} cursor={{ stroke: '#cbd5e1', strokeDasharray: '4 4' }} />
                    <Area type="monotone" dataKey="leads" name="Leads" stroke="#4f46e5" strokeWidth={2.2} fill="url(#leadsGradient)" />
                    <Area type="monotone" dataKey="qualified" name="Qualified" stroke="#0ea5e9" strokeWidth={2} fill="url(#qualifiedGradient)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
            <div className="mt-3 flex items-center gap-5 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-indigo-600" /> Leads added</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-sky-500" /> Qualified</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Pipeline by status</CardTitle>
            <CardDescription>Where every lead currently sits.</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-64 w-full" />
            ) : (m?.total_leads ?? 0) === 0 ? (
              <EmptyState icon={Target} title="No pipeline yet" description="Leads appear here once you add or discover them." className="py-10" />
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={(charts?.status_distribution ?? []).filter((entry) => entry.count > 0)}
                      dataKey="count"
                      nameKey="status"
                      innerRadius={58}
                      outerRadius={88}
                      paddingAngle={3}
                      strokeWidth={0}
                    >
                      {(charts?.status_distribution ?? []).map((entry, index) => (
                        <Cell key={entry.status} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                      ))}
                    </Pie>
                    <RechartsTooltip content={<ChartTooltip />} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            )}
            {!isLoading && (m?.total_leads ?? 0) > 0 ? (
              <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                {(charts?.status_distribution ?? []).filter((entry) => entry.count > 0).map((entry, index) => (
                  <div key={entry.status} className="flex items-center gap-1.5 text-slate-600">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: CHART_COLORS[index % CHART_COLORS.length] }} />
                    <span className="truncate">{entry.status}</span>
                    <span className="ml-auto font-semibold text-slate-800">{entry.count}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Opportunity mix</CardTitle>
            <CardDescription>Qualified categories across your CRM.</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-56 w-full" />
            ) : (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts?.opportunity_categories ?? []} layout="vertical" margin={{ top: 0, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                    <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} />
                    <YAxis type="category" dataKey="label" width={132} tick={{ fontSize: 11, fill: '#64748b' }} tickLine={false} axisLine={false} />
                    <RechartsTooltip content={<ChartTooltip />} cursor={{ fill: '#f1f5f9' }} />
                    <Bar dataKey="count" name="Leads" radius={[0, 6, 6, 0]} barSize={18}>
                      {(charts?.opportunity_categories ?? []).map((entry, index) => (
                        <Cell key={entry.category} fill={CHART_COLORS[index % CHART_COLORS.length]} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Outreach activity</CardTitle>
            <CardDescription>Drafts created, emails sent and replies â€” last 30 days.</CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <Skeleton className="h-56 w-full" />
            ) : (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={charts?.outreach_activity ?? []} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="date" tickFormatter={shortDay} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={32} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} width={36} />
                    <RechartsTooltip content={<ChartTooltip />} cursor={{ fill: '#f1f5f9' }} />
                    <Bar dataKey="drafts" name="Drafts" fill="#c7d2fe" radius={[4, 4, 0, 0]} maxBarSize={10} />
                    <Bar dataKey="sent" name="Sent" fill="#4f46e5" radius={[4, 4, 0, 0]} maxBarSize={10} />
                    <Bar dataKey="replies" name="Replies" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={10} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-indigo-200" /> Drafts</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-indigo-600" /> Sent</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Replies</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Conversion rates</CardTitle>
            <CardDescription>Calculated from real lead and email records.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <ConversionStat label="Lead â†’ Qualified" value={c?.lead_to_qualified ?? 0} tone="text-indigo-600" />
              <ConversionStat label="Contacted â†’ Replied" value={c?.contacted_to_replied ?? 0} tone="text-sky-600" />
              <ConversionStat label="Replied â†’ Interested" value={c?.replied_to_interested ?? 0} tone="text-teal-600" />
              <ConversionStat label="Lead â†’ Won" value={c?.lead_to_won ?? 0} tone="text-emerald-600" />
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/60 p-3.5">
              <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Monthly leads vs. won</span>
                <span className="text-slate-400">Last 6 months</span>
              </div>
              <div className="h-24 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={charts?.monthly_conversion ?? []} margin={{ top: 4, right: 4, left: -30, bottom: -8 }}>
                    <XAxis dataKey="month" tick={{ fontSize: 10, fill: '#94a3b8' }} tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: '#94a3b8' }} tickLine={false} axisLine={false} width={28} />
                    <RechartsTooltip content={<ChartTooltip />} />
                    <Line type="monotone" dataKey="leads" name="Leads" stroke="#4f46e5" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="won" name="Won" stroke="#10b981" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Bottom row */}
      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Recent activity</CardTitle>
              <CardDescription>The latest events across your workspace.</CardDescription>
            </div>
            <Badge tone="slate">{data?.recent_activity.length ?? 0} events</Badge>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="space-y-3">
                {[0, 1, 2, 3].map((index) => (
                  <Skeleton key={index} className="h-12 w-full" />
                ))}
              </div>
            ) : (data?.recent_activity.length ?? 0) === 0 ? (
              <EmptyState icon={Sparkles} title="No activity yet" description="Lead, audit, email and system events will be recorded here." className="py-8" />
            ) : (
              <ul className="divide-y divide-slate-100">
                {data?.recent_activity.slice(0, 7).map((activity) => (
                  <li key={activity.activity_id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                      {activity.activity_type.includes('email') ? <Mail className="h-3.5 w-3.5" /> : activity.activity_type.includes('audit') ? <GaugeCircle className="h-3.5 w-3.5" /> : activity.activity_type.includes('repl') ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Building2 className="h-3.5 w-3.5" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] leading-snug text-slate-700">{activity.description}</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {formatRelative(activity.created_at)} Â· {activity.created_by}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          <Card className="flex flex-col p-5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <CalendarClock className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-base font-semibold tracking-tight text-slate-900">Follow-ups</h3>
            <p className="mt-1 flex-1 text-sm leading-relaxed text-slate-500">
              {followupsHint(overdueCount(charts, data?.metrics.total_leads ?? 0), m?.total_leads ?? 0)}
            </p>
            <div className="mt-4 flex items-center justify-between">
              <div className="text-xs text-slate-400">Won {m?.won_clients ?? 0} Â· Proposals {m?.proposals_sent ?? 0}</div>
              <Button variant="subtle" size="sm" onClick={() => navigate('/followups')}>
                Open <ArrowRight />
              </Button>
            </div>
          </Card>
          <Card className="flex flex-col bg-gradient-to-br from-indigo-600 to-blue-600 p-5 text-white">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15 text-white">
              <Sparkles className="h-5 w-5" />
            </div>
            <h3 className="mt-4 text-base font-semibold tracking-tight">Next best action</h3>
            <p className="mt-1 flex-1 text-sm leading-relaxed text-indigo-100">
              {m?.new_leads ? `${m.new_leads} new lead${m.new_leads === 1 ? '' : 's'} need qualification.` : m?.email_drafts ? `${m.email_drafts} draft${m.email_drafts === 1 ? '' : 's'} are waiting for review.` : 'Discover new prospects or follow up with contacted leads.'}
            </p>
            <div className="mt-4 flex justify-end">
              <Button variant="secondary" size="sm" className="bg-white/15 text-white hover:bg-white/25" onClick={() => navigate(m?.new_leads ? '/leads?status=New' : m?.email_drafts ? '/email' : '/find-leads')}>
                Take action <ArrowRight />
              </Button>
            </div>
          </Card>
          <Card className="p-5 sm:col-span-2 lg:col-span-1 xl:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Quick actions</h3>
                <p className="text-xs text-slate-500">Jump straight into the most common workflows.</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => navigate('/find-leads')}><Radar /> Discover</Button>
                <Button variant="outline" size="sm" onClick={() => navigate('/audits')}><GaugeCircle /> Audit</Button>
                <Button variant="outline" size="sm" onClick={() => navigate('/email')}><Mail /> Draft email</Button>
                <Button variant="outline" size="sm" onClick={() => navigate('/leads')}><Building2 /> View CRM</Button>
              </div>
            </div>
          </Card>
        </div>
      </div>

      <p className="text-center text-xs text-slate-400">
        Snapshot generated {formatDateTime(data?.generated_at)} Â· Status counts: {(['New', 'Qualified', 'Contacted', 'Replied', 'Interested', 'Meeting Scheduled', 'Proposal Sent', 'Won', 'Lost'] as const).map((status) => `${status} ${charts?.status_distribution.find((entry) => entry.status === status)?.count ?? 0}`).join(' Â· ')}
      </p>
    </div>
  );
}

function overdueCount(_charts: DashboardStats['charts'] | undefined, _total: number): number {
  return 0;
}

function followupsHint(_unused: number, totalLeads: number): string {
  if (totalLeads === 0) return 'Scheduled follow-ups appear here once you start contacting prospects.';
  return 'Keep the pipeline moving by reviewing scheduled follow-ups and recording replies.';
}
