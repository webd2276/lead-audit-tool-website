import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, CalendarClock, CheckCircle2, Clock, Info, Mail, Plus, Save, Send, ShieldCheck, Trash2, User, UserX } from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import { formatDateTime, formatRelative } from '@/lib/utils';
import type { Activity, AppSettings, SuppressionEntry } from '../../shared/types';
import { SUPPRESSION_REASONS } from '../../shared/constants';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, ErrorState, Field, Input, PageHeader, Select, Skeleton, Textarea } from '@/components/ui/primitives';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/overlays';
import { useAuth } from '@/contexts/AuthContext';

interface SettingsForm {
  agency_name: string;
  portfolio_url: string;
  sender_name: string;
  reply_to: string;
  email_signature: string;
  default_followup_days: string;
  daily_send_limit: string;
}

function toForm(settings: AppSettings): SettingsForm {
  return {
    agency_name: settings.agency_name,
    portfolio_url: settings.portfolio_url,
    sender_name: settings.sender_name,
    reply_to: settings.reply_to || '',
    email_signature: settings.email_signature,
    default_followup_days: String(settings.default_followup_days),
    daily_send_limit: String(settings.daily_send_limit),
  };
}

export default function SettingsPage() {
  const queryClient = useQueryClient();
  const { session } = useAuth();
  const [tab, setTab] = React.useState('workspace');
  const [form, setForm] = React.useState<SettingsForm | null>(null);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [suppressEmail, setSuppressEmail] = React.useState('');
  const [suppressReason, setSuppressReason] = React.useState<string>(SUPPRESSION_REASONS[0]);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: () => apiFetch<{ settings: AppSettings }>('/settings'),
  });

  const suppressionQuery = useQuery({
    queryKey: ['suppression'],
    queryFn: () => apiFetch<{ items: SuppressionEntry[] }>('/suppression'),
  });

  const activityQuery = useQuery({
    queryKey: ['activities', 'settings'],
    queryFn: () => apiFetch<{ items: Activity[]; total: number }>('/activities?limit=25'),
    enabled: tab === 'activity',
  });

  React.useEffect(() => {
    if (settingsQuery.data && form === null) setForm(toForm(settingsQuery.data.settings));
  }, [settingsQuery.data, form]);

  const save = useMutation({
    mutationFn: (payload: Record<string, unknown>) => apiFetch<{ settings: AppSettings }>('/settings/update', { method: 'PUT', body: payload }),
    onSuccess: ({ settings }) => {
      toast.success('Settings saved. New emails and follow-ups will use these values.');
      setForm(toForm(settings));
      setErrors({});
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      void queryClient.invalidateQueries({ queryKey: ['integrations-status'] });
      void queryClient.invalidateQueries({ queryKey: ['activities'] });
    },
    onError: (error) => toast.error(errorMessage(error), { duration: 6000 }),
  });

  const addSuppression = useMutation({
    mutationFn: () => apiFetch<{ entry: SuppressionEntry }>('/suppression', { method: 'POST', body: { email: suppressEmail.trim(), reason: suppressReason.trim() } }),
    onSuccess: ({ entry }) => {
      toast.success(`${entry.email} added to the suppression list.`);
      setSuppressEmail('');
      void queryClient.invalidateQueries({ queryKey: ['suppression'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const removeSuppression = useMutation({
    mutationFn: (email: string) => apiFetch(`/suppression?email=${encodeURIComponent(email)}`, { method: 'DELETE' }),
    onSuccess: (_data, email) => {
      toast.success(`${email} removed from the suppression list.`);
      void queryClient.invalidateQueries({ queryKey: ['suppression'] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  function update<K extends keyof SettingsForm>(key: K, value: SettingsForm[K]) {
    setForm((current) => (current ? { ...current, [key]: value } : current));
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    const nextErrors: Record<string, string> = {};
    if (!form.agency_name.trim()) nextErrors.agency_name = 'Agency name is required.';
    try {
      const portfolio = new URL(form.portfolio_url.trim());
      if (portfolio.protocol !== 'https:' && portfolio.protocol !== 'http:') nextErrors.portfolio_url = 'Use an http:// or https:// URL.';
    } catch {
      nextErrors.portfolio_url = 'Enter a valid URL including https://';
    }
    if (!form.sender_name.trim()) nextErrors.sender_name = 'Sender name is required.';
    if (form.reply_to.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.reply_to.trim())) nextErrors.reply_to = 'Enter a valid email address or leave blank.';
    if (!form.email_signature.trim()) nextErrors.email_signature = 'Signature is required.';
    const days = Number(form.default_followup_days);
    if (!Number.isInteger(days) || days < 1 || days > 60) nextErrors.default_followup_days = 'Enter a whole number between 1 and 60.';
    const limit = Number(form.daily_send_limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 300) nextErrors.daily_send_limit = 'Enter a whole number between 1 and 300.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      toast.error('Fix the highlighted fields before saving.');
      return;
    }
    save.mutate({
      agency_name: form.agency_name.trim(),
      portfolio_url: form.portfolio_url.trim(),
      sender_name: form.sender_name.trim(),
      reply_to: form.reply_to.trim(),
      email_signature: form.email_signature.trim(),
      default_followup_days: days,
      daily_send_limit: limit,
    });
  }

  function submitSuppression(event: React.FormEvent) {
    event.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(suppressEmail.trim())) {
      toast.error('Enter a valid email address.');
      return;
    }
    addSuppression.mutate();
  }

  const suppression = suppressionQuery.data?.items ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Workspace"
        title="Settings"
        description="Tune your agency identity, email defaults, sending limits, suppression list and review recent account activity."
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full justify-start overflow-x-auto sm:w-auto">
          <TabsTrigger value="workspace"><Building2 className="h-3.5 w-3.5" /> Agency & sender</TabsTrigger>
          <TabsTrigger value="outreach"><Send className="h-3.5 w-3.5" /> Outreach limits</TabsTrigger>
          <TabsTrigger value="suppression"><UserX className="h-3.5 w-3.5" /> Suppression list</TabsTrigger>
          <TabsTrigger value="activity"><Clock className="h-3.5 w-3.5" /> Activity</TabsTrigger>
          <TabsTrigger value="security"><ShieldCheck className="h-3.5 w-3.5" /> Security</TabsTrigger>
        </TabsList>

        {/* Workspace settings */}
        <TabsContent value="workspace">
          <Card>
            <CardHeader>
              <CardTitle>Agency identity & email sender</CardTitle>
              <CardDescription>These values are used in deterministic email templates and AI prompts, and as sender details for Gmail messages.</CardDescription>
            </CardHeader>
            <CardContent>
              {settingsQuery.isLoading || !form ? (
                <div className="space-y-4"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-28 w-full" /></div>
              ) : settingsQuery.isError ? (
                <ErrorState message={errorMessage(settingsQuery.error)} onRetry={() => void settingsQuery.refetch()} />
              ) : (
                <form onSubmit={submit} className="space-y-5" noValidate>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Agency name" htmlFor="set-agency" required error={errors.agency_name} hint="Shown in emails and the workspace.">
                      <Input id="set-agency" value={form.agency_name} onChange={(event) => update('agency_name', event.target.value)} maxLength={100} />
                    </Field>
                    <Field label="Portfolio URL" htmlFor="set-portfolio" required error={errors.portfolio_url} hint="Shared in outreach so prospects can see your work.">
                      <Input id="set-portfolio" value={form.portfolio_url} onChange={(event) => update('portfolio_url', event.target.value)} placeholder="https://your-portfolio.com" maxLength={500} type="url" />
                    </Field>
                    <Field label="Sender name" htmlFor="set-sender" required error={errors.sender_name} hint="The display name recipients see in their inbox.">
                      <Input id="set-sender" value={form.sender_name} onChange={(event) => update('sender_name', event.target.value)} placeholder="e.g. Alex from DigitalWave" maxLength={100} />
                    </Field>
                    <Field label="Reply-to email (optional)" htmlFor="set-reply" error={errors.reply_to} hint="Defaults to the connected Gmail account when blank.">
                      <Input id="set-reply" type="email" value={form.reply_to} onChange={(event) => update('reply_to', event.target.value)} placeholder="hello@youragency.com" maxLength={254} />
                    </Field>
                  </div>
                  <Field label="Email signature" htmlFor="set-signature" required error={errors.email_signature} hint="Appended to deterministic drafts. Include your name, role and portfolio link.">
                    <Textarea id="set-signature" rows={5} value={form.email_signature} onChange={(event) => update('email_signature', event.target.value)} maxLength={1000} />
                  </Field>
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <p className="text-xs text-slate-500">Changes apply to newly generated emails and future follow-ups. Existing drafts are not modified.</p>
                    <Button type="submit" variant="gradient" loading={save.isPending}><Save /> Save settings</Button>
                  </div>
                </form>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Outreach limits */}
        <TabsContent value="outreach">
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
            <Card>
              <CardHeader>
                <CardTitle>Follow-up & sending safeguards</CardTitle>
                <CardDescription>Sending is always manual and individually confirmed. These limits bound how much can be sent and when follow-ups are suggested.</CardDescription>
              </CardHeader>
              <CardContent>
                {!form ? (
                  <Skeleton className="h-40 w-full" />
                ) : (
                  <form onSubmit={submit} className="space-y-5" noValidate>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="Default follow-up interval (days)" htmlFor="set-days" required error={errors.default_followup_days} hint="When an email is sent to a lead with no scheduled follow-up, one is scheduled this many days later.">
                        <Input id="set-days" type="number" min={1} max={60} step={1} value={form.default_followup_days} onChange={(event) => update('default_followup_days', event.target.value)} />
                      </Field>
                      <Field label="Daily send limit" htmlFor="set-limit" required error={errors.daily_send_limit} hint="Maximum emails sent per UTC day plus any in-flight sends. Hard-blocked by the server.">
                        <Input id="set-limit" type="number" min={1} max={300} step={1} value={form.daily_send_limit} onChange={(event) => update('daily_send_limit', event.target.value)} />
                      </Field>
                    </div>
                    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                      <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-800"><CalendarClock className="h-4 w-4 text-indigo-600" /> How the send workflow is protected</div>
                      <ul className="mt-3 grid gap-2 text-xs leading-relaxed text-slate-600 sm:grid-cols-2">
                        <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Draft → review → approve → explicit send confirmation</li>
                        <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Editing an approved email resets it to Draft for re-approval</li>
                        <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Suppressed recipients and opted-out leads are blocked</li>
                        <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Duplicate sends to the same recipient are blocked</li>
                        <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> Atomic in-flight claim prevents concurrent double sends</li>
                        <li className="flex items-start gap-2"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /> No automatic bulk sending and no automatic follow-up emails</li>
                      </ul>
                    </div>
                    <div className="flex justify-end">
                      <Button type="submit" variant="gradient" loading={save.isPending}><Save /> Save limits</Button>
                    </div>
                  </form>
                )}
              </CardContent>
            </Card>
            <Card className="h-fit border-indigo-100 bg-indigo-50/40 shadow-none">
              <CardContent className="p-5">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Info className="h-4 w-4 text-indigo-600" /> Why limits matter</div>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">
                  Cold outreach works best when it is personal and paced. A conservative daily limit keeps your Gmail account healthy and gives you time to review each draft for accuracy and relevance. Start with a low limit (for example 15–25/day) and adjust based on replies.
                </p>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  <Badge tone="indigo">Manual sends only</Badge>
                  <Badge tone="emerald">Suppression enforced</Badge>
                  <Badge tone="blue">Duplicate-proof</Badge>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Suppression list */}
        <TabsContent value="suppression">
          <div className="grid gap-5 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
            <Card className="h-fit">
              <CardHeader>
                <CardTitle>Add to suppression list</CardTitle>
                <CardDescription>Emails on this list are always blocked from sending, regardless of draft approval.</CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={submitSuppression} className="space-y-4">
                  <Field label="Email address" htmlFor="sup-email" required>
                    <Input id="sup-email" type="email" value={suppressEmail} onChange={(event) => setSuppressEmail(event.target.value)} placeholder="person@example.com" maxLength={254} />
                  </Field>
                  <Field label="Reason" htmlFor="sup-reason" required>
                    <Select id="sup-reason" value={suppressReason} onChange={(event) => setSuppressReason(event.target.value)}>
                      {SUPPRESSION_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
                    </Select>
                  </Field>
                  <Button type="submit" variant="gradient" loading={addSuppression.isPending} disabled={!suppressEmail.trim()}><Plus /> Add to suppression list</Button>
                  <p className="text-xs leading-relaxed text-slate-500">Leads marked “opted out” in the CRM are added automatically when they have an email address.</p>
                </form>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Suppressed emails</CardTitle>
                <CardDescription>{suppression.length} email{suppression.length === 1 ? '' : 's'} on the list. Remove only if you have a legitimate reason and consent to contact again.</CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                {suppressionQuery.isLoading ? (
                  <div className="space-y-3 p-5">{[0, 1, 2].map((index) => <Skeleton key={index} className="h-12 w-full" />)}</div>
                ) : suppressionQuery.isError ? (
                  <ErrorState message={errorMessage(suppressionQuery.error)} onRetry={() => void suppressionQuery.refetch()} />
                ) : suppression.length === 0 ? (
                  <EmptyState icon={UserX} title="No suppressed emails" description="Opt-outs, hard bounces and manual do-not-contact addresses will appear here." />
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {suppression.map((entry) => (
                      <li key={entry.email} className="flex items-center justify-between gap-3 px-5 py-3.5 sm:px-6">
                        <div className="min-w-0">
                          <div className="truncate text-[13.5px] font-medium text-slate-900">{entry.email}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <Badge tone="rose" className="px-1.5 py-0 text-[10px]">{entry.reason}</Badge>
                            <span>Added {formatRelative(entry.created_at)}</span>
                          </div>
                        </div>
                        <Button variant="ghost" size="icon-sm" aria-label={`Remove ${entry.email} from suppression list`} loading={removeSuppression.isPending && removeSuppression.variables === entry.email} onClick={() => removeSuppression.mutate(entry.email)}>
                          <Trash2 />
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        {/* Activity */}
        <TabsContent value="activity">
          <Card>
            <CardHeader>
              <CardTitle>Recent account activity</CardTitle>
              <CardDescription>The latest 25 events recorded across leads, audits, emails, settings and authentication.</CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              {activityQuery.isLoading ? (
                <div className="space-y-3 p-5">{[0, 1, 2, 3].map((index) => <Skeleton key={index} className="h-12 w-full" />)}</div>
              ) : activityQuery.isError ? (
                <ErrorState message={errorMessage(activityQuery.error)} onRetry={() => void activityQuery.refetch()} />
              ) : (activityQuery.data?.items.length ?? 0) === 0 ? (
                <EmptyState icon={Clock} title="No activity recorded yet" description="Actions taken in the workspace will be listed here." />
              ) : (
                <ul className="divide-y divide-slate-100">
                  {activityQuery.data?.items.map((activity) => (
                    <li key={activity.activity_id} className="flex items-start gap-3 px-5 py-3.5 sm:px-6">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-400" />
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] leading-snug text-slate-700">{activity.description}</p>
                        <p className="mt-0.5 text-[11px] text-slate-400">{activity.activity_type.replace(/_/g, ' ')} · {formatDateTime(activity.created_at)} · {activity.created_by}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Security */}
        <TabsContent value="security">
          <div className="grid gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><User className="h-4 w-4 text-slate-400" /> Current session</CardTitle>
                <CardDescription>You are signed in to the private admin workspace.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {[
                  ['Admin email', session?.user.email ?? '—'],
                  ['Role', 'Administrator'],
                  ['Session expires', formatDateTime(session?.expires_at)],
                  ['Session cookie', 'HttpOnly · SameSite=Lax · Secure on HTTPS'],
                  ['CSRF protection', 'Required header on every state-changing request'],
                ].map(([label, value]) => (
                  <div key={label} className="flex flex-col justify-between gap-1 border-b border-slate-50 pb-3 text-sm last:border-0 last:pb-0 sm:flex-row sm:items-center">
                    <span className="text-xs font-medium text-slate-500">{label}</span>
                    <span className="font-medium text-slate-800">{value}</span>
                  </div>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-emerald-600" /> Security posture</CardTitle>
                <CardDescription>Built-in protections for this private tool.</CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2.5 text-[13px] leading-relaxed text-slate-600">
                  {[
                    'Passwords hashed with scrypt (N=16384, r=8, p=1) and a random salt. No hardcoded credentials exist.',
                    'Sessions are signed JWTs stored in HttpOnly cookies; Secure is set automatically on HTTPS.',
                    'Login attempts are rate limited per IP and account; API mutations are rate limited by action.',
                    'Non-GET API requests require a CSRF token tied to the signed session.',
                    'Website audits block localhost, private, link-local and internal IP ranges (SSRF protection) and re-validate every redirect.',
                    'Gmail OAuth tokens are encrypted with AES-256-GCM using TOKEN_ENCRYPTION_KEY; they never reach the browser.',
                    'API responses send no-store caching and X-Content-Type-Options: nosniff; Netlify adds CSP and security headers.',
                    'All request payloads are validated with strict schemas; CSV exports neutralise formula injection.',
                  ].map((item) => (
                    <li key={item} className="flex items-start gap-2.5"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" /><span>{item}</span></li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}
