import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowUpRight, Building2, Calendar, ExternalLink, GaugeCircle, Globe2, Info, RefreshCw, Search, ShieldCheck, Sparkles } from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import { buildQuery, formatDateTime } from '@/lib/utils';
import type { Audit, AuditListItem, LeadListResult } from '../../shared/types';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Field,
  Input,
  PageHeader,
  Pagination,
  Select,
  Skeleton,
} from '@/components/ui/primitives';
import { Drawer, ConfirmDialog } from '@/components/ui/overlays';
import { AuditDetailLoader, ScoreRing } from '@/components/audit/AuditDetailView';

interface AuditListResponse {
  items: AuditListItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export default function AuditsPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [url, setUrl] = React.useState(searchParams.get('url') || '');
  const [leadId, setLeadId] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  const [page, setPage] = React.useState(1);
  const [openAuditId, setOpenAuditId] = React.useState<string | null>(searchParams.get('audit'));
  const [attachAuditId, setAttachAuditId] = React.useState<string | null>(null);
  const [attachLeadId, setAttachLeadId] = React.useState('');

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  React.useEffect(() => {
    const fromUrl = searchParams.get('url');
    if (fromUrl) setUrl(fromUrl);
    const auditParam = searchParams.get('audit');
    if (auditParam) setOpenAuditId(auditParam);
  }, [searchParams]);

  const auditsQuery = useQuery({
    queryKey: ['audits', page, debouncedSearch],
    queryFn: () => apiFetch<AuditListResponse>(`/audits${buildQuery({ page, pageSize: 9, search: debouncedSearch })}`),
  });

  const leadsQuery = useQuery({
    queryKey: ['leads', 'audit-picker'],
    queryFn: () => apiFetch<LeadListResult>('/leads?pageSize=200&sortBy=business_name&sortDir=asc'),
    staleTime: 60_000,
  });

  const runAudit = useMutation({
    mutationFn: (payload: { url: string; lead_id: string | null }) => apiFetch<{ audit: Audit }>('/website-audit', { method: 'POST', body: payload }),
    onSuccess: ({ audit }) => {
      toast.success(`Audit complete — score ${audit.overall_score ?? '—'}/100 (grade ${audit.findings.grade}).`);
      setOpenAuditId(audit.audit_id);
      const next = new URLSearchParams(searchParams);
      next.delete('url');
      next.set('audit', audit.audit_id);
      setSearchParams(next, { replace: true });
      void queryClient.invalidateQueries({ queryKey: ['audits'] });
      void queryClient.invalidateQueries({ queryKey: ['audit'] });
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      setUrl('');
      setLeadId('');
    },
    onError: (error) => toast.error(errorMessage(error), { duration: 6500 }),
  });

  const attachAudit = useMutation({
    mutationFn: (payload: { auditId: string; leadId: string | null }) =>
      apiFetch<{ audit: Audit }>(`/audits/${encodeURIComponent(payload.auditId)}`, { method: 'PATCH', body: { lead_id: payload.leadId } }),
    onSuccess: () => {
      toast.success('Audit link updated.');
      setAttachAuditId(null);
      setAttachLeadId('');
      void queryClient.invalidateQueries({ queryKey: ['audits'] });
      void queryClient.invalidateQueries({ queryKey: ['audit'] });
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['lead-detail'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      toast.error('Enter a website URL to audit.');
      return;
    }
    runAudit.mutate({ url: trimmed, lead_id: leadId || null });
  }

  function closeDrawer(open: boolean) {
    if (open) return;
    setOpenAuditId(null);
    const next = new URLSearchParams(searchParams);
    next.delete('audit');
    next.delete('url');
    setSearchParams(next, { replace: true });
  }

  function openAudit(id: string) {
    setOpenAuditId(id);
    const next = new URLSearchParams(searchParams);
    next.set('audit', id);
    setSearchParams(next, { replace: true });
  }

  const leads = leadsQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Website intelligence"
        title="Website Audits"
        description="Fetch a public website and record real observations: HTTP health, HTML structure, SEO basics, mobile readiness, accessibility signals, e-commerce indicators and measured PageSpeed metrics."
      />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600"><GaugeCircle className="h-3.5 w-3.5" /></span>
              Run a new audit
            </CardTitle>
            <CardDescription>Audits inspect a single public page. Only http:// and https:// URLs are allowed; private networks and local addresses are blocked.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={submit} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-[1.4fr_1fr]">
                <Field label="Website URL" htmlFor="audit-url" required hint="Example: example.com or https://example.com">
                  <div className="relative">
                    <Globe2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <Input id="audit-url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="example.com" className="pl-9" maxLength={500} />
                  </div>
                </Field>
                <Field label="Attach to lead (optional)" htmlFor="audit-lead" hint="Automatically attached when the domain matches exactly one lead.">
                  <Select id="audit-lead" value={leadId} onChange={(event) => setLeadId(event.target.value)}>
                    <option value="">No specific lead</option>
                    {leads.map((lead) => (
                      <option key={lead.lead_id} value={lead.lead_id}>{lead.business_name}</option>
                    ))}
                  </Select>
                </Field>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="flex items-center gap-1.5 text-xs text-slate-500">
                  <Info className="h-3.5 w-3.5 text-slate-400" /> Audits can take 10–30 seconds when PageSpeed Insights is enabled.
                </p>
                <Button type="submit" variant="gradient" loading={runAudit.isPending}>
                  {runAudit.isPending ? 'Auditing website…' : 'Run website audit'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>

        <Card className="border-slate-200/80 bg-slate-50/50 shadow-none">
          <CardContent className="p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900"><ShieldCheck className="h-4 w-4 text-indigo-600" /> How scoring works</div>
            <div className="mt-3 grid gap-2 text-xs leading-relaxed text-slate-600">
              <p><span className="font-semibold text-slate-800">Weighted categories:</span> Technical 25% · SEO 20% · Mobile 15% · Accessibility 15% · E-commerce 10% · Design & conversion 15%.</p>
              <p><span className="font-semibold text-slate-800">Transparent sources:</span> every check is labelled <em>measured</em> (PageSpeed), <em>observed</em> (fetched HTML) or <em>heuristic</em> (rule of thumb).</p>
              <p><span className="font-semibold text-slate-800">No invented data:</span> when a signal cannot be observed or measured it is reported as unknown, never guessed.</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle>Audit history</CardTitle>
            <CardDescription>{auditsQuery.data ? `${auditsQuery.data.total} audit${auditsQuery.data.total === 1 ? '' : 's'} stored` : 'Loading your audits…'}</CardDescription>
          </div>
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <div className="relative flex-1 sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by website or title…" className="pl-9" />
            </div>
            <Button variant="outline" size="icon" aria-label="Refresh audits" onClick={() => void auditsQuery.refetch()}>
              <RefreshCw className={auditsQuery.isFetching ? 'animate-spin' : ''} />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {auditsQuery.isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2, 3, 4, 5].map((index) => <Skeleton key={index} className="h-56 w-full" />)}
            </div>
          ) : auditsQuery.isError ? (
            <ErrorState message={errorMessage(auditsQuery.error)} onRetry={() => void auditsQuery.refetch()} />
          ) : (auditsQuery.data?.items.length ?? 0) === 0 ? (
            <EmptyState
              icon={GaugeCircle}
              title={debouncedSearch ? 'No audits match your search' : 'No website audits yet'}
              description={debouncedSearch ? 'Try a different website or title.' : 'Enter a URL above to run your first audit. You can also start an audit from any lead in your CRM or from lead discovery results.'}
            />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {auditsQuery.data?.items.map((audit) => (
                  <button
                    key={audit.audit_id}
                    type="button"
                    onClick={() => openAudit(audit.audit_id)}
                    className="card card-hover group flex flex-col p-5 text-left"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate text-[14px] font-semibold tracking-tight text-slate-900 group-hover:text-indigo-700">{audit.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</div>
                        <div className="mt-1 truncate text-xs text-slate-500">{audit.page_title || 'No page title found'}</div>
                      </div>
                      <ScoreRing score={audit.overall_score} size={56} stroke={5} />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      {audit.http_status ? <Badge tone={audit.http_status < 400 ? 'emerald' : 'rose'}>HTTP {audit.http_status}</Badge> : <Badge tone="rose">Fetch failed</Badge>}
                      {audit.https_enabled === true ? <Badge tone="emerald">HTTPS</Badge> : audit.https_enabled === false ? <Badge tone="amber">No HTTPS</Badge> : null}
                      {audit.pagespeed_available ? <Badge tone="blue">PageSpeed measured</Badge> : <Badge tone="slate">HTML checks only</Badge>}
                      {audit.critical_count > 0 ? <Badge tone="rose">{audit.critical_count} critical</Badge> : null}
                    </div>
                    <div className="mt-4 grid grid-cols-3 gap-2">
                      {audit.category_scores.slice(0, 6).map((category) => (
                        <div key={category.key} className="rounded-lg bg-slate-50 px-2 py-1.5">
                          <div className="truncate text-[10px] font-medium uppercase tracking-wide text-slate-400">{category.label.split(' ')[0]}</div>
                          <div className="text-sm font-semibold text-slate-800">{category.score}</div>
                        </div>
                      ))}
                    </div>
                    {audit.top_priority ? <p className="mt-3 line-clamp-2 text-xs leading-relaxed text-slate-500"><Sparkles className="mr-1 inline h-3 w-3 text-indigo-500" />{audit.top_priority}</p> : null}
                    <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-[11px] text-slate-400">
                      <span className="inline-flex items-center gap-1"><Calendar className="h-3 w-3" />{formatDateTime(audit.created_at)}</span>
                      {audit.lead_id ? <span className="inline-flex items-center gap-1 font-medium text-indigo-600"><Building2 className="h-3 w-3" />Linked lead</span> : <span>Unlinked</span>}
                    </div>
                  </button>
                ))}
              </div>
              <Pagination page={auditsQuery.data?.page ?? 1} totalPages={auditsQuery.data?.totalPages ?? 1} total={auditsQuery.data?.total} pageSize={auditsQuery.data?.pageSize} onPageChange={setPage} className="mt-4 px-0" />
            </>
          )}
        </CardContent>
      </Card>

      <Drawer
        open={openAuditId !== null}
        onOpenChange={closeDrawer}
        title="Audit report"
        description={openAuditId ? `Audit ID ${openAuditId}` : undefined}
        widthClass="sm:max-w-3xl"
        footer={
          openAuditId ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="outline" size="sm" onClick={() => { setAttachAuditId(openAuditId); setAttachLeadId(''); }}>
                <Building2 /> Link to a lead
              </Button>
              <Button variant="ghost" size="sm" onClick={() => closeDrawer(false)}>Close</Button>
            </div>
          ) : null
        }
      >
        {openAuditId ? <AuditDetailLoader auditId={openAuditId} /> : null}
      </Drawer>

      <ConfirmDialog
        open={attachAuditId !== null}
        onOpenChange={(open) => { if (!open) setAttachAuditId(null); }}
        title="Link audit to a lead"
        description="The lead's audit score and latest audit reference will be updated. Leave empty to unlink."
        confirmLabel={attachLeadId ? 'Save link' : 'Unlink audit'}
        loading={attachAudit.isPending}
        onConfirm={() => { if (attachAuditId) attachAudit.mutate({ auditId: attachAuditId, leadId: attachLeadId || null }); }}
      >
        <Field label="Lead" htmlFor="attach-lead" hint="Only leads with a matching website are recommended.">
          <Select id="attach-lead" value={attachLeadId} onChange={(event) => setAttachLeadId(event.target.value)}>
            <option value="">No lead (unlink)</option>
            {leads.map((lead) => (
              <option key={lead.lead_id} value={lead.lead_id}>{lead.business_name}{lead.website ? ` — ${lead.website.replace(/^https?:\/\//, '')}` : ''}</option>
            ))}
          </Select>
        </Field>
      </ConfirmDialog>
    </div>
  );
}
