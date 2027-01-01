import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { AlarmClock, CalendarClock, CheckCircle2, Clock, ExternalLink, Mail, RefreshCw, Search, Timer, XCircle } from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import { buildQuery, cn, formatDate, formatDateTime, fromDateTimeLocalInput, toDateTimeLocalInput } from '@/lib/utils';
import type { FollowupBucket, FollowupItem, FollowupsResult } from '../../shared/types';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, ErrorState, Field, Input, PageHeader, Skeleton } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/overlays';
import { CATEGORY_TONES, LEAD_STATUS_TONES } from '@/lib/domain';
import { CATEGORY_LABELS } from '../../shared/constants';

const BUCKET_META: Record<FollowupBucket, { label: string; tone: 'rose' | 'amber' | 'indigo' | 'slate'; description: string }> = {
  overdue: { label: 'Overdue', tone: 'rose', description: 'Follow-up date has passed — reach out or reschedule today.' },
  today: { label: 'Due today', tone: 'amber', description: 'Follow up before the end of the day (UTC).' },
  upcoming: { label: 'Upcoming', tone: 'indigo', description: 'Scheduled for later.' },
  unscheduled: { label: 'Unscheduled active leads', tone: 'slate', description: 'Contacted or replied leads with no next follow-up date.' },
};

export default function FollowupsPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [view, setView] = React.useState<'all' | FollowupBucket>('all');
  const [search, setSearch] = React.useState('');
  const [rescheduleItem, setRescheduleItem] = React.useState<FollowupItem | null>(null);
  const [rescheduleValue, setRescheduleValue] = React.useState('');

  const query = buildQuery({ view, search: search.trim() });
  const followupsQuery = useQuery({
    queryKey: ['followups', query],
    queryFn: () => apiFetch<FollowupsResult>(`/followups${query}`),
  });

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ['followups'] });
    void queryClient.invalidateQueries({ queryKey: ['leads'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
    void queryClient.invalidateQueries({ queryKey: ['lead-detail'] });
  }

  const update = useMutation({
    mutationFn: ({ leadId, body }: { leadId: string; body: Record<string, unknown> }) => apiFetch(`/followups/${encodeURIComponent(leadId)}`, { method: 'PATCH', body }),
    onSuccess: (_data, variables) => {
      const action = variables.body.action;
      toast.success(action === 'complete' ? 'Follow-up marked complete and rescheduled.' : action === 'cancel' ? 'Follow-up cancelled.' : action === 'snooze' ? 'Follow-up snoozed.' : 'Follow-up rescheduled.');
      setRescheduleItem(null);
      invalidate();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  function openReschedule(item: FollowupItem, defaultDays = 3) {
    setRescheduleItem(item);
    const base = item.next_followup_at ? new Date(item.next_followup_at) : new Date();
    if (!item.next_followup_at || base.getTime() < Date.now()) {
      base.setTime(Date.now() + defaultDays * 86_400_000);
      base.setHours(9, 0, 0, 0);
    }
    setRescheduleValue(toDateTimeLocalInput(base));
  }

  function submitReschedule(event: React.FormEvent) {
    event.preventDefault();
    if (!rescheduleItem) return;
    const iso = fromDateTimeLocalInput(rescheduleValue);
    if (!iso) {
      toast.error('Choose a valid date and time.');
      return;
    }
    update.mutate({ leadId: rescheduleItem.lead_id, body: { action: 'reschedule', next_followup_at: iso } });
  }

  const data = followupsQuery.data;
  const counts = data?.counts;
  const items = data?.items ?? [];
  const totalDue = (counts?.overdue ?? 0) + (counts?.today ?? 0);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Pipeline hygiene"
        title="Follow-ups"
        description="Stay on top of every scheduled next step. Buckets use UTC day boundaries. Marking a follow-up complete schedules the next one automatically using your default interval."
        actions={
          <Button variant="outline" onClick={() => void followupsQuery.refetch()}>
            <RefreshCw className={followupsQuery.isFetching ? 'animate-spin' : ''} /> Refresh
          </Button>
        }
      />

      {/* Buckets */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {(Object.keys(BUCKET_META) as FollowupBucket[]).map((bucket) => {
          const meta = BUCKET_META[bucket];
          const active = view === bucket;
          const tones: Record<string, string> = {
            rose: 'bg-rose-50 text-rose-600',
            amber: 'bg-amber-50 text-amber-600',
            indigo: 'bg-indigo-50 text-indigo-600',
            slate: 'bg-slate-100 text-slate-600',
          };
          return (
            <button
              key={bucket}
              type="button"
              onClick={() => setView(active ? 'all' : bucket)}
              className={cn('card card-hover flex items-center gap-4 p-4 text-left', active && 'ring-2 ring-indigo-500/40')}
            >
              <span className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', tones[meta.tone])}>
                {bucket === 'overdue' ? <AlarmClock className="h-5 w-5" /> : bucket === 'today' ? <Clock className="h-5 w-5" /> : bucket === 'upcoming' ? <CalendarClock className="h-5 w-5" /> : <Timer className="h-5 w-5" />}
              </span>
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-500">{meta.label}</div>
                <div className="text-2xl font-semibold tracking-tight text-slate-900">{counts ? counts[bucket] : '—'}</div>
              </div>
            </button>
          );
        })}
      </div>

      {totalDue > 0 ? (
        <div className="flex flex-col gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2.5"><AlarmClock className="h-4 w-4 shrink-0 text-amber-600" /><span><strong>{totalDue}</strong> follow-up{totalDue === 1 ? ' is' : 's are'} due or overdue. Clear them to keep your pipeline accurate.</span></div>
          {view === 'all' ? <Button variant="outline" size="sm" className="shrink-0 border-amber-300 bg-white text-amber-900 hover:bg-amber-100" onClick={() => setView('overdue')}>Show overdue</Button> : null}
        </div>
      ) : null}

      <Card>
        <CardHeader className="flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>{view === 'all' ? 'All follow-ups' : BUCKET_META[view].label}</CardTitle>
            <CardDescription>{view === 'all' ? 'Overdue, due today, upcoming and unscheduled active leads.' : BUCKET_META[view].description}</CardDescription>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search business or contact…" className="pl-9" />
          </div>
        </CardHeader>
        <CardContent className="px-0 pb-0 sm:px-0">
          {followupsQuery.isLoading ? (
            <div className="space-y-3 px-5 pb-5 sm:px-6">{[0, 1, 2, 3].map((index) => <Skeleton key={index} className="h-20 w-full" />)}</div>
          ) : followupsQuery.isError ? (
            <ErrorState message={errorMessage(followupsQuery.error)} onRetry={() => void followupsQuery.refetch()} />
          ) : items.length === 0 ? (
            <EmptyState
              icon={CalendarClock}
              title={view === 'all' && !search ? 'No follow-ups to show' : 'Nothing matches this view'}
              description={view === 'all' && !search ? 'Once you contact leads or schedule a next step, follow-ups appear here. Sent emails schedule one automatically when the lead has none.' : 'Try another bucket or clear your search.'}
              className="pb-12"
            />
          ) : (
            <ul className="divide-y divide-slate-100">
              {items.map((item) => {
                const meta = BUCKET_META[item.bucket];
                return (
                  <li key={item.lead_id} className="flex flex-col gap-4 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
                    <div className="flex min-w-0 items-start gap-3.5">
                      <span className={cn('mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', item.bucket === 'overdue' ? 'bg-rose-50 text-rose-600' : item.bucket === 'today' ? 'bg-amber-50 text-amber-600' : item.bucket === 'upcoming' ? 'bg-indigo-50 text-indigo-600' : 'bg-slate-100 text-slate-500')}>
                        {item.bucket === 'overdue' ? <AlarmClock className="h-[18px] w-[18px]" /> : item.bucket === 'today' ? <Clock className="h-[18px] w-[18px]" /> : item.bucket === 'upcoming' ? <CalendarClock className="h-[18px] w-[18px]" /> : <Timer className="h-[18px] w-[18px]" />}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <button type="button" onClick={() => navigate(`/leads?lead=${encodeURIComponent(item.lead_id)}`)} className="text-[14px] font-semibold tracking-tight text-slate-900 hover:text-indigo-700">{item.business_name}</button>
                          <Badge tone={LEAD_STATUS_TONES[item.status]}>{item.status}</Badge>
                          <Badge tone={meta.tone}>{meta.label}</Badge>
                          {item.opportunity_category ? <Badge tone={CATEGORY_TONES[item.opportunity_category]} className="hidden md:inline-flex">{CATEGORY_LABELS[item.opportunity_category]}</Badge> : null}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                          {item.contact_name ? <span>{item.contact_name}</span> : null}
                          {item.email ? <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" />{item.email}</span> : null}
                          <span className={cn('inline-flex items-center gap-1 font-medium', item.bucket === 'overdue' ? 'text-rose-600' : item.bucket === 'today' ? 'text-amber-700' : 'text-slate-600')}>
                            <CalendarClock className="h-3 w-3" />
                            {item.next_followup_at ? formatDateTime(item.next_followup_at) : 'No follow-up scheduled'}
                          </span>
                          {item.last_contacted_at ? <span>Last contacted {formatDate(item.last_contacted_at, { year: undefined })}</span> : <span>Not contacted yet</span>}
                        </div>
                        {item.last_activity ? <p className="mt-1 line-clamp-1 text-xs text-slate-400">Last activity: {item.last_activity.description}</p> : null}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                      {item.email ? (
                        <Button variant="gradient" size="sm" onClick={() => navigate(`/email?lead=${encodeURIComponent(item.lead_id)}`)}>
                          <Mail /> Draft email
                        </Button>
                      ) : null}
                      <Button variant="outline" size="sm" onClick={() => navigate(`/leads?lead=${encodeURIComponent(item.lead_id)}`)}>
                        Open lead <ExternalLink />
                      </Button>
                      {item.next_followup_at ? (
                        <>
                          <Button variant="subtle" size="sm" loading={update.isPending && update.variables?.leadId === item.lead_id && update.variables?.body.action === 'snooze'} onClick={() => update.mutate({ leadId: item.lead_id, body: { action: 'snooze', days: 3 } })}>
                            <Timer /> Snooze 3d
                          </Button>
                          <Button variant="outline" size="sm" onClick={() => openReschedule(item)}><CalendarClock /> Reschedule</Button>
                          <Button variant="ghost" size="icon-sm" aria-label="Mark follow-up complete" title="Mark complete (schedules the next follow-up)" onClick={() => update.mutate({ leadId: item.lead_id, body: { action: 'complete' } })}>
                            <CheckCircle2 className="text-emerald-600" />
                          </Button>
                          <Button variant="ghost" size="icon-sm" aria-label="Cancel follow-up" title="Cancel follow-up" onClick={() => update.mutate({ leadId: item.lead_id, body: { action: 'cancel' } })}>
                            <XCircle className="text-slate-400" />
                          </Button>
                        </>
                      ) : (
                        <Button variant="outline" size="sm" onClick={() => openReschedule(item, 2)}><CalendarClock /> Schedule</Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <p className="text-center text-xs text-slate-400">
        {data?.generated_at ? `Snapshot ${formatDateTime(data.generated_at)} · ` : ''}Won and Lost leads are excluded. «Complete» records the follow-up as done and schedules the next one using the default interval in Settings.
      </p>

      <Dialog open={rescheduleItem !== null} onOpenChange={(open) => (!update.isPending && !open ? setRescheduleItem(null) : undefined)}>
        <DialogContent title={rescheduleItem?.next_followup_at ? 'Reschedule follow-up' : 'Schedule follow-up'} description={rescheduleItem ? `Choose the next follow-up date and time for ${rescheduleItem.business_name}.` : undefined} size="sm">
          <form onSubmit={submitReschedule} className="space-y-4">
            <Field label="Next follow-up (your local time)" htmlFor="reschedule-at" required>
              <Input id="reschedule-at" type="datetime-local" value={rescheduleValue} onChange={(event) => setRescheduleValue(event.target.value)} required />
            </Field>
            <DialogFooter className="mt-2">
              <Button variant="outline" onClick={() => setRescheduleItem(null)} disabled={update.isPending}>Cancel</Button>
              <Button type="submit" loading={update.isPending}>Save follow-up</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
