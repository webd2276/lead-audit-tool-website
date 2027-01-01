import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowRight, Building2, Calendar, Mail, Megaphone, Pencil, Plus, Reply, Send, Target, Trash2, Users } from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { CAMPAIGN_STATUSES, TARGET_INDUSTRIES, type CampaignStatus } from '../../shared/constants';
import type { CampaignWithStats } from '../../shared/types';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, ErrorState, Field, Input, PageHeader, Select, Skeleton, Textarea } from '@/components/ui/primitives';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter } from '@/components/ui/overlays';
import { CAMPAIGN_STATUS_TONES } from '@/lib/domain';

export default function CampaignsPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [formOpen, setFormOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<CampaignWithStats | null>(null);
  const [deleting, setDeleting] = React.useState<CampaignWithStats | null>(null);
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [industry, setIndustry] = React.useState('');
  const [status, setStatus] = React.useState<CampaignStatus>('Draft');

  const campaignsQuery = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => apiFetch<{ items: CampaignWithStats[] }>('/campaigns'),
  });

  function openCreate() {
    setEditing(null);
    setName('');
    setDescription('');
    setIndustry('');
    setStatus('Draft');
    setFormOpen(true);
  }

  function openEdit(campaign: CampaignWithStats) {
    setEditing(campaign);
    setName(campaign.name);
    setDescription(campaign.description);
    setIndustry(campaign.target_industry);
    setStatus(campaign.status);
    setFormOpen(true);
  }

  const save = useMutation({
    mutationFn: async () => {
      const payload = { name: name.trim(), description: description.trim(), target_industry: industry, status };
      if (editing) return apiFetch<{ campaign: CampaignWithStats }>(`/campaigns/${encodeURIComponent(editing.campaign_id)}`, { method: 'PATCH', body: payload });
      return apiFetch<{ campaign: CampaignWithStats }>('/campaigns', { method: 'POST', body: payload });
    },
    onSuccess: ({ campaign }) => {
      toast.success(editing ? 'Campaign updated.' : `Campaign “${campaign.name}” created.`);
      setFormOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Campaign deleted. Leads and email history were not affected.');
      setDeleting(null);
      void queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    },
    onError: (error) => { setDeleting(null); toast.error(errorMessage(error)); },
  });

  const quickStatus = useMutation({
    mutationFn: ({ id, next }: { id: string; next: CampaignStatus }) => apiFetch(`/campaigns/${encodeURIComponent(id)}`, { method: 'PATCH', body: { status: next } }),
    onSuccess: () => { toast.success('Campaign status updated.'); void queryClient.invalidateQueries({ queryKey: ['campaigns'] }); },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const campaigns = campaignsQuery.data?.items ?? [];
  const activeCount = campaigns.filter((campaign) => campaign.status === 'Active').length;
  const totalLeads = campaigns.reduce((sum, campaign) => sum + campaign.matching_leads, 0);
  const totalSent = campaigns.reduce((sum, campaign) => sum + campaign.emails_sent, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Outreach planning"
        title="Campaigns"
        description="Group your outreach by target industry and track real pipeline progress. Campaigns are planning views — sending always stays manual, one approved email at a time."
        actions={<Button variant="gradient" onClick={openCreate}><Plus /> New campaign</Button>}
      />

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { label: 'Campaigns', value: campaigns.length, hint: `${activeCount} active`, icon: Megaphone, tone: 'bg-indigo-50 text-indigo-600' },
          { label: 'Leads in campaigns', value: totalLeads, hint: 'Matching target industries', icon: Users, tone: 'bg-blue-50 text-blue-600' },
          { label: 'Emails sent to matched leads', value: totalSent, hint: 'From stored email records', icon: Send, tone: 'bg-emerald-50 text-emerald-600' },
        ].map((item) => (
          <Card key={item.label} className="flex items-center gap-4 p-5">
            <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${item.tone}`}><item.icon className="h-5 w-5" /></span>
            <div>
              <div className="text-xs font-medium text-slate-500">{item.label}</div>
              <div className="text-2xl font-semibold tracking-tight text-slate-900">{campaignsQuery.isLoading ? '—' : item.value}</div>
              <div className="text-[11px] text-slate-400">{item.hint}</div>
            </div>
          </Card>
        ))}
      </div>

      {campaignsQuery.isLoading ? (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((index) => <Skeleton key={index} className="h-64 w-full" />)}</div>
      ) : campaignsQuery.isError ? (
        <Card><ErrorState message={errorMessage(campaignsQuery.error)} onRetry={() => void campaignsQuery.refetch()} /></Card>
      ) : campaigns.length === 0 ? (
        <Card>
          <EmptyState
            icon={Megaphone}
            title="No campaigns yet"
            description="Create a campaign for a target industry — for example “Austin Dental Clinics” — to see matching leads, sent emails and replies in one place."
            action={<Button variant="gradient" onClick={openCreate}><Plus /> Create your first campaign</Button>}
            className="py-16"
          />
        </Card>
      ) : (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {campaigns.map((campaign) => {
            const replyRate = campaign.emails_sent > 0 ? Math.round((campaign.replies / campaign.emails_sent) * 100) : 0;
            return (
              <Card key={campaign.campaign_id} className="card-hover flex flex-col p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-[15px] font-semibold tracking-tight text-slate-900">{campaign.name}</h3>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge tone={CAMPAIGN_STATUS_TONES[campaign.status]}>{campaign.status}</Badge>
                      {campaign.target_industry ? <Badge tone="outline"><Target className="h-3 w-3" />{campaign.target_industry}</Badge> : <Badge tone="outline">All industries</Badge>}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button variant="ghost" size="icon-sm" aria-label="Edit campaign" onClick={() => openEdit(campaign)}><Pencil /></Button>
                    <Button variant="ghost" size="icon-sm" aria-label="Delete campaign" onClick={() => setDeleting(campaign)}><Trash2 /></Button>
                  </div>
                </div>

                <p className="mt-3 line-clamp-3 flex-1 text-[13px] leading-relaxed text-slate-500">{campaign.description || 'No description added.'}</p>

                <div className="mt-4 grid grid-cols-2 gap-2.5">
                  {[
                    { label: 'Matching leads', value: campaign.matching_leads, icon: Building2 },
                    { label: 'Qualified', value: campaign.qualified_leads, icon: Target },
                    { label: 'Emails sent', value: campaign.emails_sent, icon: Send },
                    { label: 'Replies', value: campaign.replies, icon: Reply },
                  ].map((metric) => (
                    <div key={metric.label} className="rounded-xl border border-slate-100 bg-slate-50/60 px-3 py-2.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500"><metric.icon className="h-3 w-3" />{metric.label}</div>
                      <div className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900">{metric.value}</div>
                    </div>
                  ))}
                </div>

                <div className="mt-3 flex items-center justify-between text-[11px] text-slate-400">
                  <span className="inline-flex items-center gap-1"><Calendar className="h-3 w-3" />Created {formatDate(campaign.created_at, { year: undefined })}</span>
                  <span>Reply rate {replyRate}%</span>
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-3.5">
                  <Select
                    aria-label={`Status for ${campaign.name}`}
                    value={campaign.status}
                    onChange={(event) => quickStatus.mutate({ id: campaign.campaign_id, next: event.target.value as CampaignStatus })}
                    className="h-8 flex-1 rounded-lg text-xs"
                  >
                    {CAMPAIGN_STATUSES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                  </Select>
                  <Button variant="subtle" size="sm" onClick={() => navigate(campaign.target_industry ? `/leads?industry=${encodeURIComponent(campaign.target_industry)}` : '/leads')}>
                    View leads <ArrowRight />
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Card className="border-indigo-100 bg-indigo-50/40 shadow-none">
        <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-indigo-600 shadow-sm"><Mail className="h-4 w-4" /></span>
            <div>
              <div className="text-sm font-semibold text-slate-900">Ready to reach out to campaign leads?</div>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-600">Open Email Studio, choose a lead and generate an evidence-backed draft. Every email still requires approval and explicit send confirmation.</p>
            </div>
          </div>
          <Button variant="outline" className="shrink-0 bg-white" onClick={() => navigate('/email')}>Open Email Studio <ArrowRight /></Button>
        </CardContent>
      </Card>

      <Dialog open={formOpen} onOpenChange={(open) => (!save.isPending ? setFormOpen(open) : undefined)}>
        <DialogContent title={editing ? 'Edit campaign' : 'New campaign'} description="Campaigns group leads by target industry and show live metrics from your CRM." size="md">
          <form onSubmit={(event) => { event.preventDefault(); if (!name.trim()) { toast.error('Campaign name is required.'); return; } save.mutate(); }} className="space-y-4">
            <Field label="Campaign name" htmlFor="campaign-name" required>
              <Input id="campaign-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Austin Dental Clinics — Q1" maxLength={120} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Target industry" htmlFor="campaign-industry" hint="Leads with this industry are matched automatically.">
                <Select id="campaign-industry" value={industry} onChange={(event) => setIndustry(event.target.value)}>
                  <option value="">All industries</option>
                  {TARGET_INDUSTRIES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                </Select>
              </Field>
              <Field label="Status" htmlFor="campaign-status">
                <Select id="campaign-status" value={status} onChange={(event) => setStatus(event.target.value as CampaignStatus)}>
                  {CAMPAIGN_STATUSES.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
                </Select>
              </Field>
            </div>
            <Field label="Description" htmlFor="campaign-description">
              <Textarea id="campaign-description" rows={3} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Offer, angle, audience notes…" maxLength={1000} />
            </Field>
            <DialogFooter className="mt-2">
              <Button variant="outline" onClick={() => setFormOpen(false)} disabled={save.isPending}>Cancel</Button>
              <Button type="submit" variant="gradient" loading={save.isPending}>{editing ? 'Save changes' : 'Create campaign'}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => { if (!open) setDeleting(null); }}
        title="Delete this campaign?"
        description={`“${deleting?.name ?? ''}” will be removed. Leads and email history are not deleted.`}
        confirmLabel="Delete campaign"
        tone="danger"
        loading={remove.isPending}
        onConfirm={() => { if (deleting) remove.mutate(deleting.campaign_id); }}
      />
    </div>
  );
}
