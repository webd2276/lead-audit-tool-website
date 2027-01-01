import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  Activity,
  AlertTriangle,
  Building2,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  GaugeCircle,
  Globe2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Sparkles,
  Target,
  Trash2,
  User,
} from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import type { Audit, EmailDraft, Lead, QualificationResult } from '../../../shared/types';
import { CATEGORY_LABELS, OPPORTUNITY_CATEGORIES, type OpportunityCategory } from '../../../shared/constants';
import { Badge, Button, Card, CardContent, ErrorState, Field, ProgressBar, Select, Skeleton, Textarea } from '@/components/ui/primitives';
import { ConfirmDialog, Drawer, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/overlays';
import { AuditDetailLoader, ScoreRing } from '@/components/audit/AuditDetailView';
import { formatDateTime, formatRelative, scoreColorClass } from '@/lib/utils';
import { CATEGORY_TONES, EMAIL_STATUS_LABELS, EMAIL_STATUS_TONES, LEAD_STATUS_TONES, PRIORITY_TONES } from '@/lib/domain';

interface LeadDetailResponse {
  lead: Lead;
  audits: Audit[];
  emails: EmailDraft[];
  activities: { activity_id: string; lead_id: string | null; activity_type: string; description: string; created_at: string; created_by: string }[];
}

export function LeadDetailDrawer({
  leadId,
  onClose,
  onEdit,
}: {
  leadId: string | null;
  onClose: () => void;
  onEdit: (lead: Lead) => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = React.useState('overview');
  const [auditUrl, setAuditUrl] = React.useState('');
  const [openAuditId, setOpenAuditId] = React.useState<string | null>(null);
  const [manualOpen, setManualOpen] = React.useState(false);
  const [manualScore, setManualScore] = React.useState('50');
  const [manualCategory, setManualCategory] = React.useState<OpportunityCategory | ''>('');
  const [manualReason, setManualReason] = React.useState('');
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [auditing, setAuditing] = React.useState(false);

  const detailQuery = useQuery({
    queryKey: ['lead-detail', leadId],
    queryFn: () => apiFetch<LeadDetailResponse>(`/leads/${encodeURIComponent(leadId as string)}`),
    enabled: Boolean(leadId),
  });

  React.useEffect(() => {
    setTab('overview');
    setOpenAuditId(null);
    setAuditUrl('');
    setManualOpen(false);
    setDeleteOpen(false);
  }, [leadId]);

  function refreshAll(id: string) {
    void queryClient.invalidateQueries({ queryKey: ['lead-detail', id] });
    void queryClient.invalidateQueries({ queryKey: ['leads'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
    void queryClient.invalidateQueries({ queryKey: ['followups'] });
    void queryClient.invalidateQueries({ queryKey: ['emails'] });
  }

  const qualify = useMutation({
    mutationFn: (payload: Record<string, unknown>) => apiFetch<{ lead: Lead; qualification: QualificationResult }>('/ai/qualify', { method: 'POST', body: payload }),
    onSuccess: ({ lead }) => {
      toast.success(`Qualified: ${lead.qualification?.score ?? '—'}/100 · ${lead.opportunity_category ? CATEGORY_LABELS[lead.opportunity_category] : lead.status}`);
      refreshAll(lead.lead_id);
    },
    onError: (error) => toast.error(errorMessage(error), { duration: 6000 }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/leads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Lead deleted.');
      setDeleteOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['followups'] });
      onClose();
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const lead = detailQuery.data?.lead ?? null;

  async function runAudit(event: React.FormEvent) {
    event.preventDefault();
    if (!lead) return;
    const target = auditUrl.trim() || lead.website || '';
    if (!target) {
      toast.error('This lead has no website on file. Enter a URL to audit anyway, or leave it unaudited.');
      return;
    }
    setAuditing(true);
    try {
      const { audit } = await apiFetch<{ audit: Audit }>('/website-audit', { method: 'POST', body: { url: target, lead_id: lead.lead_id } });
      toast.success(`Audit complete — score ${audit.overall_score ?? '—'}/100.`);
      setAuditUrl('');
      setOpenAuditId(audit.audit_id);
      setTab('audits');
      refreshAll(lead.lead_id);
      void queryClient.invalidateQueries({ queryKey: ['audit'] });
    } catch (error) {
      toast.error(errorMessage(error), { duration: 6500 });
    } finally {
      setAuditing(false);
    }
  }

  function submitManual(event: React.FormEvent) {
    event.preventDefault();
    if (!lead) return;
    const score = Number(manualScore);
    if (!Number.isInteger(score) || score < 0 || score > 100) {
      toast.error('Score must be a whole number between 0 and 100.');
      return;
    }
    if (manualReason.trim().length < 3) {
      toast.error('Add a short reason for the manual adjustment.');
      return;
    }
    qualify.mutate(
      { mode: 'manual', lead_id: lead.lead_id, score, category: manualCategory || undefined, reason: manualReason.trim() },
      {
        onSuccess: () => {
          setManualOpen(false);
          setManualReason('');
          setManualCategory('');
        },
      },
    );
  }

  return (
    <>
      <Drawer
        open={leadId !== null}
        onOpenChange={(open) => { if (!open) onClose(); }}
        title={lead ? lead.business_name : 'Lead details'}
        description={lead ? `${lead.industry}${lead.city ? ` · ${lead.city}` : ''}${lead.country ? `, ${lead.country}` : ''}` : undefined}
        widthClass="sm:max-w-2xl"
        footer={
          lead ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="destructive-outline" size="sm" onClick={() => setDeleteOpen(true)}>
                <Trash2 /> Delete lead
              </Button>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" onClick={() => onEdit(lead)}>
                  <Pencil /> Edit lead
                </Button>
                <Button variant="gradient" size="sm" onClick={() => navigate(`/email?lead=${encodeURIComponent(lead.lead_id)}`)}>
                  <Mail /> Draft email
                </Button>
              </div>
            </div>
          ) : null
        }
      >
        {detailQuery.isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : detailQuery.isError || !lead || !detailQuery.data ? (
          <ErrorState message={errorMessage(detailQuery.error)} onRetry={() => void detailQuery.refetch()} />
        ) : (
          <div className="space-y-5">
            {/* Summary */}
            <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-gradient-to-br from-white to-indigo-50/40 p-4 sm:flex-row sm:items-center">
              <ScoreRing score={lead.audit_score} size={84} stroke={7} label="Audit" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={LEAD_STATUS_TONES[lead.status]}>{lead.status}</Badge>
                  {lead.opportunity_category ? <Badge tone={CATEGORY_TONES[lead.opportunity_category]}>{CATEGORY_LABELS[lead.opportunity_category]}</Badge> : null}
                  {lead.priority ? <Badge tone={PRIORITY_TONES[lead.priority]}>{lead.priority} priority</Badge> : null}
                  {lead.opt_out ? <Badge tone="rose">Opted out</Badge> : null}
                </div>
                <div className="mt-2.5 grid gap-1 text-[13px] text-slate-600 sm:grid-cols-2">
                  {lead.contact_name ? <span className="inline-flex items-center gap-1.5 truncate"><User className="h-3.5 w-3.5 shrink-0 text-slate-400" />{lead.contact_name}</span> : null}
                  {lead.email ? <a href={`mailto:${lead.email}`} className="inline-flex items-center gap-1.5 truncate text-indigo-600 hover:underline"><Mail className="h-3.5 w-3.5 shrink-0" />{lead.email}</a> : null}
                  {lead.phone ? <span className="inline-flex items-center gap-1.5"><Phone className="h-3.5 w-3.5 shrink-0 text-slate-400" />{lead.phone}</span> : null}
                  {lead.website ? (
                    <a href={lead.website} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1.5 truncate text-indigo-600 hover:underline">
                      <Globe2 className="h-3.5 w-3.5 shrink-0" />{lead.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}<ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-amber-700"><Globe2 className="h-3.5 w-3.5 shrink-0" />No website listed</span>
                  )}
                  {lead.city || lead.country ? <span className="inline-flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />{[lead.city, lead.country].filter(Boolean).join(', ')}</span> : null}
                  <span className="inline-flex items-center gap-1.5"><Building2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />Source: {lead.source}</span>
                </div>
              </div>
            </div>

            <Tabs value={tab} onValueChange={setTab}>
              <TabsList className="w-full justify-start overflow-x-auto">
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="qualification">Qualification</TabsTrigger>
                <TabsTrigger value="audits">Audits ({detailQuery.data.audits.length})</TabsTrigger>
                <TabsTrigger value="emails">Emails ({detailQuery.data.emails.length})</TabsTrigger>
                <TabsTrigger value="activity">Activity ({detailQuery.data.activities.length})</TabsTrigger>
              </TabsList>

              <TabsContent value="overview" className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  {[
                    ['Owner', lead.assigned_owner || 'Unassigned'],
                    ['Created', formatDateTime(lead.created_at)],
                    ['Last contacted', lead.last_contacted_at ? formatDateTime(lead.last_contacted_at) : 'Not contacted yet'],
                    ['Next follow-up', lead.next_followup_at ? formatDateTime(lead.next_followup_at) : 'Not scheduled'],
                    ['Updated', formatRelative(lead.updated_at)],
                    ['Place ID', lead.place_id || '—'],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-xl border border-slate-100 bg-slate-50/50 px-3.5 py-3">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
                      <div className="mt-0.5 break-words text-[13px] text-slate-700">{value}</div>
                    </div>
                  ))}
                </div>
                <div className="rounded-xl border border-slate-100 p-4">
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Notes</div>
                  <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-slate-700">{lead.notes || 'No notes yet.'}</p>
                </div>
              </TabsContent>

              <TabsContent value="qualification" className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="gradient" loading={qualify.isPending && qualify.variables?.mode !== 'manual'} onClick={() => qualify.mutate({ mode: 'auto', lead_id: lead.lead_id })}>
                    <Sparkles /> {lead.qualification ? 'Re-run qualification' : 'Auto-qualify lead'}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => { setManualOpen((value) => !value); setManualScore(String(lead.qualification?.score ?? 50)); }}>
                    <Target /> Manual adjustment
                  </Button>
                  {!lead.website ? <span className="text-xs text-amber-700">No website listed — deterministic scoring handles this as a new-website opportunity with low confidence.</span> : null}
                </div>

                {manualOpen ? (
                  <form onSubmit={submitManual} className="space-y-3 rounded-xl border border-indigo-100 bg-indigo-50/40 p-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Score (0–100)" htmlFor="manual-score" required>
                        <input id="manual-score" type="number" min={0} max={100} step={1} value={manualScore} onChange={(event) => setManualScore(event.target.value)} className="input-base" />
                      </Field>
                      <Field label="Category (optional)" htmlFor="manual-category" hint="Leave blank to keep the current category or infer one from the score.">
                        <Select id="manual-category" value={manualCategory} onChange={(event) => setManualCategory(event.target.value as OpportunityCategory | '')}>
                          <option value="">Keep current / infer</option>
                          {OPPORTUNITY_CATEGORIES.map((category) => <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>)}
                        </Select>
                      </Field>
                    </div>
                    <Field label="Reason for adjustment" htmlFor="manual-reason" required>
                      <Textarea id="manual-reason" rows={2} value={manualReason} onChange={(event) => setManualReason(event.target.value)} placeholder="e.g. Spoke with owner — they are planning a rebrand next quarter." maxLength={500} />
                    </Field>
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setManualOpen(false)}>Cancel</Button>
                      <Button size="sm" type="submit" loading={qualify.isPending && qualify.variables?.mode === 'manual'}>Save adjustment</Button>
                    </div>
                  </form>
                ) : null}

                {lead.qualification ? (
                  <div className="space-y-4">
                    <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 p-4 sm:flex-row">
                      <ScoreRing score={lead.qualification.score} size={92} stroke={8} label="Fit score" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={CATEGORY_TONES[lead.qualification.category]}>{CATEGORY_LABELS[lead.qualification.category]}</Badge>
                          <Badge tone={lead.qualification.confidence === 'high' ? 'emerald' : lead.qualification.confidence === 'medium' ? 'amber' : 'slate'}>{lead.qualification.confidence} confidence</Badge>
                          <Badge tone={lead.qualification.provider === 'ai' ? 'violet' : 'slate'}>{lead.qualification.provider === 'ai' ? `AI · ${lead.qualification.model || 'model'}` : 'Deterministic'}</Badge>
                        </div>
                        <p className="mt-2 text-[13px] leading-relaxed text-slate-600">{lead.qualification.reasoning}</p>
                        <p className="mt-2 text-[11px] text-slate-400">Scored {formatDateTime(lead.qualification.scored_at)}{lead.qualification.baseline_score !== undefined ? ` · Deterministic baseline ${lead.qualification.baseline_score}/100` : ''}</p>
                      </div>
                    </div>

                    {lead.qualification.baseline_score !== undefined && lead.qualification.baseline_score !== lead.qualification.score && lead.qualification.provider === 'ai' ? (
                      <div className="rounded-xl border border-violet-100 bg-violet-50/50 px-3.5 py-3 text-xs leading-relaxed text-violet-900">
                        AI refinement moved the deterministic baseline of {lead.qualification.baseline_score} to {lead.qualification.score}, clamped to at most ±15 points and grounded in the same stored facts.
                      </div>
                    ) : null}

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="rounded-xl border border-slate-100 p-4">
                        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Evidence used</div>
                        <ul className="space-y-1.5 text-[13px] leading-relaxed text-slate-700">
                          {lead.qualification.evidence.map((item, index) => (
                            <li key={index} className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /><span>{item}</span></li>
                          ))}
                        </ul>
                      </div>
                      <div className="space-y-4">
                        <div className="rounded-xl border border-slate-100 p-4">
                          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Opportunities</div>
                          <ul className="space-y-1.5 text-[13px] leading-relaxed text-slate-700">
                            {lead.qualification.opportunities.map((item, index) => <li key={index}>• {item}</li>)}
                          </ul>
                        </div>
                        <div className="rounded-xl border border-slate-100 p-4">
                          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Recommended services</div>
                          <div className="flex flex-wrap gap-1.5">
                            {lead.qualification.recommended_services.map((service) => <Badge key={service} tone="blue">{service}</Badge>)}
                          </div>
                        </div>
                      </div>
                    </div>

                    {lead.qualification.adjustments && lead.qualification.adjustments.length > 0 ? (
                      <div className="rounded-xl border border-slate-100 p-4">
                        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Adjustment history</div>
                        <ul className="space-y-2 text-xs text-slate-600">
                          {lead.qualification.adjustments.map((adjustment, index) => (
                            <li key={index} className="flex items-start justify-between gap-3 border-b border-slate-50 pb-2 last:border-0 last:pb-0">
                              <span><span className="font-medium text-slate-800">{adjustment.from} → {adjustment.to}</span> · {adjustment.reason}</span>
                              <span className="shrink-0 text-slate-400">{formatDateTime(adjustment.date)}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-dashed border-slate-200 p-6 text-center">
                    <Target className="mx-auto h-6 w-6 text-slate-300" />
                    <p className="mt-2 text-sm font-medium text-slate-800">Not qualified yet</p>
                    <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-slate-500">
                      Run qualification to score this lead from its website audit (or lack of website) and public details. AI is optional — deterministic scoring always works and never invents facts.
                    </p>
                  </div>
                )}
              </TabsContent>

              <TabsContent value="audits" className="space-y-4">
                <form onSubmit={runAudit} className="rounded-xl border border-slate-200 p-4">
                  <div className="mb-2 text-[13px] font-semibold text-slate-800">Run a website audit</div>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      value={auditUrl}
                      onChange={(event) => setAuditUrl(event.target.value)}
                      placeholder={lead.website || 'https://example.com (this lead has no website listed)'}
                      className="input-base flex-1"
                      maxLength={500}
                    />
                    <Button type="submit" loading={auditing} variant="gradient" className="shrink-0"><GaugeCircle /> {auditing ? 'Auditing…' : 'Run audit'}</Button>
                  </div>
                  <p className="mt-2 text-xs text-slate-500">{lead.website ? 'Uses the lead’s website by default. Audit scores update the lead automatically.' : 'No website is listed for this lead. Add a URL above only if you know one exists.'}</p>
                </form>

                {detailQuery.data.audits.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-500">No audits linked to this lead yet.</div>
                ) : (
                  <div className="space-y-2.5">
                    {detailQuery.data.audits.map((audit) => (
                      <button key={audit.audit_id} type="button" onClick={() => setOpenAuditId(audit.audit_id)} className="flex w-full items-center gap-3 rounded-xl border border-slate-200 p-3.5 text-left transition hover:border-indigo-200 hover:bg-indigo-50/30">
                        <ScoreRing score={audit.overall_score} size={50} stroke={5} />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-[13px] font-semibold text-slate-900">{audit.website.replace(/^https?:\/\//, '').replace(/\/$/, '')}</div>
                          <div className="mt-0.5 text-xs text-slate-500">Grade {audit.findings.grade} · {audit.findings.pagespeed.available ? 'PageSpeed measured' : 'HTML checks only'} · {formatDateTime(audit.created_at)}</div>
                          {audit.recommendations.redesign_priorities[0] ? <div className="mt-1 truncate text-xs text-indigo-600">{audit.recommendations.redesign_priorities[0]}</div> : null}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="emails" className="space-y-3">
                {detailQuery.data.emails.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center">
                    <Mail className="mx-auto h-6 w-6 text-slate-300" />
                    <p className="mt-2 text-sm font-medium text-slate-800">No emails for this lead yet</p>
                    <p className="mt-1 text-xs text-slate-500">Draft a grounded email in Email Studio. Every send requires your review, approval and explicit confirmation.</p>
                    <Button size="sm" variant="subtle" className="mt-3" onClick={() => navigate(`/email?lead=${encodeURIComponent(lead.lead_id)}`)}>Open Email Studio</Button>
                  </div>
                ) : (
                  detailQuery.data.emails.map((email) => (
                    <div key={email.email_id} className="rounded-xl border border-slate-200 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold text-slate-900">{email.subject}</span>
                        <div className="flex items-center gap-1.5">
                          {email.reply_status === 'replied' ? <Badge tone="emerald">Replied</Badge> : null}
                          <Badge tone={EMAIL_STATUS_TONES[email.status]}>{EMAIL_STATUS_LABELS[email.status]}</Badge>
                        </div>
                      </div>
                      <div className="mt-1 text-xs text-slate-500">To {email.recipient} · {email.sent_at ? `Sent ${formatDateTime(email.sent_at)}` : `Created ${formatDateTime(email.created_at)}`}</div>
                      <p className="mt-2 line-clamp-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-600">{email.body}</p>
                    </div>
                  ))
                )}
                <div className="text-right"><Link to={`/email?lead=${encodeURIComponent(lead.lead_id)}`} className="text-xs font-medium text-indigo-600 hover:underline">Open in Email Studio →</Link></div>
              </TabsContent>

              <TabsContent value="activity" className="space-y-0">
                {detailQuery.data.activities.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-500">No recorded activity for this lead yet.</div>
                ) : (
                  <ol className="relative ml-2 space-y-4 border-l border-slate-200 pl-5">
                    {detailQuery.data.activities.map((activity) => (
                      <li key={activity.activity_id} className="relative">
                        <span className="absolute -left-[26px] top-1 flex h-3 w-3 items-center justify-center rounded-full border-2 border-white bg-indigo-500" />
                        <p className="text-[13px] leading-snug text-slate-700">{activity.description}</p>
                        <p className="mt-0.5 text-[11px] text-slate-400">{formatDateTime(activity.created_at)} · {activity.created_by}</p>
                      </li>
                    ))}
                  </ol>
                )}
              </TabsContent>
            </Tabs>
          </div>
        )}
      </Drawer>

      {/* Nested audit drawer */}
      <Drawer open={openAuditId !== null} onOpenChange={(open) => { if (!open) setOpenAuditId(null); }} title="Audit report" description={openAuditId ? `Audit ID ${openAuditId}` : undefined} widthClass="sm:max-w-3xl">
        {openAuditId ? <AuditDetailLoader auditId={openAuditId} leadHref={false} /> : null}
      </Drawer>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete this lead?"
        description={`“${lead?.business_name ?? 'This lead'}” will be removed from your CRM. Linked audits and email history are retained for reporting.`}
        confirmLabel="Delete lead"
        tone="danger"
        loading={remove.isPending}
        onConfirm={() => { if (lead) remove.mutate(lead.lead_id); }}
      />
    </>
  );
}
