import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  FileText,
  Inbox,
  Mail,
  PenLine,
  RefreshCw,
  Reply,
  Save,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { apiFetch, errorMessage } from '@/lib/api';
import { buildQuery, formatDateTime, formatRelative } from '@/lib/utils';
import type { EmailDraft, GeneratedEmail, GeneratedSubjects, GmailStatus, Lead, LeadListResult } from '../../shared/types';
import { EMAIL_STYLES } from '../../shared/constants';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, ErrorState, Field, Input, Select, Skeleton, Textarea } from '@/components/ui/primitives';
import { ConfirmDialog } from '@/components/ui/overlays';
import { EMAIL_STATUS_LABELS, EMAIL_STATUS_TONES, STYLE_LABELS } from '@/lib/domain';

interface EmailListResponse {
  items: EmailDraft[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

type EditorMode = 'idle' | 'compose' | 'edit';

export default function EmailStudioPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = React.useState('');
  const [listSearch, setListSearch] = React.useState('');
  const [debouncedListSearch, setDebouncedListSearch] = React.useState('');
  const [selectedEmailId, setSelectedEmailId] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<EditorMode>('idle');

  // Composer state
  const [leadId, setLeadId] = React.useState(searchParams.get('lead') || '');
  const [style, setStyle] = React.useState('professional');
  const [emailType, setEmailType] = React.useState<'initial' | 'followup'>('initial');
  const [additionalContext, setAdditionalContext] = React.useState('');
  const [generating, setGenerating] = React.useState(false);
  const [subjects, setSubjects] = React.useState<string[]>([]);
  const [subjectsLoading, setSubjectsLoading] = React.useState(false);
  const [generationInfo, setGenerationInfo] = React.useState<Pick<GeneratedEmail, 'provider' | 'model' | 'notice' | 'evidence_used'> | null>(null);

  // Editor state
  const [recipient, setRecipient] = React.useState('');
  const [subject, setSubject] = React.useState('');
  const [body, setBody] = React.useState('');
  const [dirty, setDirty] = React.useState(false);
  const [sendConfirmOpen, setSendConfirmOpen] = React.useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = React.useState(false);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedListSearch(listSearch.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [listSearch]);

  React.useEffect(() => {
    const leadParam = searchParams.get('lead');
    if (leadParam) {
      setLeadId(leadParam);
      setSelectedEmailId(null);
      setMode('compose');
    }
  }, [searchParams]);

  const emailsQuery = useQuery({
    queryKey: ['emails', statusFilter, debouncedListSearch],
    queryFn: () => apiFetch<EmailListResponse>(`/emails${buildQuery({ status: statusFilter || undefined, search: debouncedListSearch, pageSize: 50 })}`),
  });

  const leadsQuery = useQuery({
    queryKey: ['leads', 'email-picker'],
    queryFn: () => apiFetch<LeadListResult>('/leads?pageSize=200&sortBy=updated_at&sortDir=desc'),
    staleTime: 30_000,
  });

  const gmailQuery = useQuery({
    queryKey: ['gmail-status'],
    queryFn: () => apiFetch<GmailStatus>('/gmail/status'),
    staleTime: 30_000,
  });

  const selectedEmail = React.useMemo(
    () => emailsQuery.data?.items.find((email) => email.email_id === selectedEmailId) ?? null,
    [emailsQuery.data, selectedEmailId],
  );

  const selectedLead = React.useMemo(() => leadsQuery.data?.items.find((lead) => lead.lead_id === leadId) ?? null, [leadsQuery.data, leadId]);

  function invalidateAll() {
    void queryClient.invalidateQueries({ queryKey: ['emails'] });
    void queryClient.invalidateQueries({ queryKey: ['followups'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
    void queryClient.invalidateQueries({ queryKey: ['leads'] });
  }

  function startCompose() {
    setSelectedEmailId(null);
    setMode('compose');
    setRecipient(selectedLead?.email ?? '');
    setSubject('');
    setBody('');
    setSubjects([]);
    setGenerationInfo(null);
    setDirty(false);
  }

  function selectEmail(email: EmailDraft) {
    if (dirty && mode === 'edit' && selectedEmailId !== email.email_id) {
      if (!window.confirm('You have unsaved changes in the current draft. Discard them and open another email?')) return;
    }
    setSelectedEmailId(email.email_id);
    setMode('edit');
    setRecipient(email.recipient);
    setSubject(email.subject);
    setBody(email.body);
    setDirty(false);
    setSubjects([]);
    setGenerationInfo(null);
  }

  function clearSelection() {
    setSelectedEmailId(null);
    setMode('idle');
    setDirty(false);
  }

  async function generate() {
    if (!leadId) {
      toast.error('Choose a lead first so the email can be grounded in real details.');
      return;
    }
    setGenerating(true);
    try {
      const result = await apiFetch<GeneratedEmail>('/ai/generate-email', {
        method: 'POST',
        body: { lead_id: leadId, style, email_type: emailType, mode: 'full', additional_context: additionalContext.trim() },
      });
      setSubject(result.subject);
      setBody(result.body);
      setRecipient(selectedLead?.email ?? '');
      setGenerationInfo({ provider: result.provider, model: result.model, notice: result.notice, evidence_used: result.evidence_used });
      setDirty(true);
      toast.success(result.provider === 'ai' ? 'Email drafted with AI from stored evidence. Review carefully before saving.' : 'Email drafted with the deterministic template. Review and personalise before saving.');
    } catch (error) {
      toast.error(errorMessage(error), { duration: 6000 });
    } finally {
      setGenerating(false);
    }
  }

  async function suggestSubjects() {
    if (!leadId) {
      toast.error('Choose a lead first.');
      return;
    }
    setSubjectsLoading(true);
    try {
      const result = await apiFetch<GeneratedSubjects>('/ai/generate-email', {
        method: 'POST',
        body: { lead_id: leadId, style, email_type: emailType, mode: 'subjects' },
      });
      setSubjects(result.subjects);
      if (result.notice) toast.info(result.notice);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSubjectsLoading(false);
    }
  }

  const saveDraft = useMutation({
    mutationFn: async () => {
      const payload = { recipient: recipient.trim(), subject: subject.trim(), body: body.trim() };
      if (!payload.recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.recipient)) throw new Error('Enter a valid recipient email address.');
      if (!payload.subject) throw new Error('Add a subject line.');
      if (!payload.body) throw new Error('Add a message body.');
      if (mode === 'edit' && selectedEmailId) {
        return apiFetch<{ email: EmailDraft }>(`/emails/${encodeURIComponent(selectedEmailId)}`, { method: 'PATCH', body: payload });
      }
      return apiFetch<{ email: EmailDraft }>('/emails', { method: 'POST', body: { ...payload, lead_id: leadId || null } });
    },
    onSuccess: ({ email }) => {
      toast.success('Draft saved.');
      setSelectedEmailId(email.email_id);
      setMode('edit');
      setDirty(false);
      setRecipient(email.recipient);
      setSubject(email.subject);
      setBody(email.body);
      invalidateAll();
      if (selectedEmailId === null) {
        const next = new URLSearchParams(searchParams);
        next.delete('lead');
        setSearchParams(next, { replace: true });
      }
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const approve = useMutation({
    mutationFn: async () => {
      if (!selectedEmailId) throw new Error('Save the draft before approving it.');
      return apiFetch<{ email: EmailDraft }>(`/emails/${encodeURIComponent(selectedEmailId)}`, { method: 'PATCH', body: { status: 'approved' } });
    },
    onSuccess: ({ email }) => {
      toast.success('Email approved. It is ready to send after your explicit confirmation.');
      invalidateAll();
      if (email) {
        setRecipient(email.recipient);
        setSubject(email.subject);
        setBody(email.body);
        setDirty(false);
      }
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const send = useMutation({
    mutationFn: async () => {
      if (!selectedEmailId) throw new Error('Select a saved draft first.');
      return apiFetch<{ email: EmailDraft; lead_status_updated: boolean }>('/gmail/send', { method: 'POST', body: { email_id: selectedEmailId, confirm: true } });
    },
    onSuccess: ({ email, lead_status_updated }) => {
      toast.success(`Email sent to ${email.recipient} via Gmail.${lead_status_updated ? ' Lead moved to Contacted.' : ''}`, { duration: 6000 });
      setSendConfirmOpen(false);
      invalidateAll();
    },
    onError: (error) => {
      setSendConfirmOpen(false);
      toast.error(errorMessage(error), { duration: 7000 });
      void queryClient.invalidateQueries({ queryKey: ['emails'] });
    },
  });

  const remove = useMutation({
    mutationFn: async () => {
      if (!selectedEmailId) throw new Error('No email selected.');
      return apiFetch(`/emails/${encodeURIComponent(selectedEmailId)}`, { method: 'DELETE' });
    },
    onSuccess: () => {
      toast.success('Draft deleted.');
      setDeleteConfirmOpen(false);
      clearSelection();
      invalidateAll();
    },
    onError: (error) => {
      setDeleteConfirmOpen(false);
      toast.error(errorMessage(error));
    },
  });

  const emails = emailsQuery.data?.items ?? [];
  const gmail = gmailQuery.data;
  const gmailReady = Boolean(gmail?.connected && gmail?.can_send);
  const editable = mode === 'compose' || (selectedEmail && selectedEmail.status !== 'sent' && selectedEmail.status !== 'sending');
  const isSaved = mode === 'edit' && selectedEmail !== null;
  const canApprove = isSaved && selectedEmail.status !== 'sent' && selectedEmail.status !== 'sending' && selectedEmail.status !== 'approved';
  const canSend = isSaved && (selectedEmail.status === 'approved' || selectedEmail.status === 'failed') && !dirty;

  // Warn before losing unsaved edits.
  React.useEffect(() => {
    function handler(event: BeforeUnloadEvent) {
      if (dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    }
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-[0.14em] text-indigo-600">Outreach</div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-[28px]">Email Studio</h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-500">
            Generate evidence-grounded drafts, review and edit every word, approve them, and send individually via Gmail. Nothing is sent automatically.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => { clearSelection(); setLeadId(''); setRecipient(''); setSubject(''); setBody(''); setMode('compose'); setDirty(false); setSubjects([]); setGenerationInfo(null); }}>
            <PenLine /> New blank draft
          </Button>
          <Button variant="gradient" onClick={startCompose}>
            <Sparkles /> Compose from a lead
          </Button>
        </div>
      </div>

      {/* Gmail status banner */}
      {gmailQuery.data && !gmailReady ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <div className="font-semibold">{gmail?.connected ? 'Gmail needs attention' : 'Gmail is not connected yet'}</div>
              <p className="mt-0.5 text-xs leading-relaxed text-amber-800">
                {gmail?.connected
                  ? 'The connected account is missing send permission or the token became invalid. Reconnect Gmail in Integrations to enable sending. You can still draft, approve and prepare emails.'
                  : 'You can draft and approve emails now. To send, connect a Google account with Gmail send and read-only access in Integrations.'}
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" className="shrink-0 border-amber-300 bg-white text-amber-900 hover:bg-amber-100" onClick={() => { window.location.href = '/integrations'; }}>
            Open Integrations
          </Button>
        </div>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[320px_minmax(0,1fr)]">
        {/* Email list */}
        <Card className="flex max-h-[calc(100vh-210px)] min-h-[520px] flex-col overflow-hidden">
          <div className="space-y-3 border-b border-slate-100 p-4">
            <div className="relative">
              <Inbox className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <Input value={listSearch} onChange={(event) => setListSearch(event.target.value)} placeholder="Search drafts and sent mail…" className="pl-9" />
            </div>
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
              {[
                { value: '', label: 'All' },
                { value: 'draft', label: 'Drafts' },
                { value: 'approved', label: 'Approved' },
                { value: 'sent', label: 'Sent' },
                { value: 'failed', label: 'Failed' },
              ].map((entry) => (
                <button
                  key={entry.value}
                  type="button"
                  onClick={() => setStatusFilter(entry.value)}
                  className={`shrink-0 rounded-full px-2.5 py-1 text-[11.5px] font-medium transition ${statusFilter === entry.value ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
            {emailsQuery.isLoading ? (
              <div className="space-y-2 p-3">{[0, 1, 2, 3].map((index) => <Skeleton key={index} className="h-20 w-full" />)}</div>
            ) : emailsQuery.isError ? (
              <ErrorState message={errorMessage(emailsQuery.error)} onRetry={() => void emailsQuery.refetch()} />
            ) : emails.length === 0 ? (
              <EmptyState icon={Mail} title="No emails yet" description="Compose a draft from a lead to get started." className="py-10" />
            ) : (
              <ul className="divide-y divide-slate-100">
                {emails.map((email) => (
                  <li key={email.email_id}>
                    <button
                      type="button"
                      onClick={() => selectEmail(email)}
                      className={`w-full px-4 py-3.5 text-left transition ${selectedEmailId === email.email_id && mode === 'edit' ? 'bg-indigo-50/70' : 'hover:bg-slate-50'}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12.5px] font-medium text-slate-700">{email.recipient}</span>
                        <Badge tone={EMAIL_STATUS_TONES[email.status]} className="shrink-0 px-1.5 py-0 text-[10px]">{EMAIL_STATUS_LABELS[email.status]}</Badge>
                      </div>
                      <div className="mt-1 truncate text-[13px] font-semibold text-slate-900">{email.subject}</div>
                      <div className="mt-1 line-clamp-2 text-xs leading-relaxed text-slate-500">{email.body}</div>
                      <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-400">
                        <span>{formatRelative(email.sent_at || email.created_at)}</span>
                        {email.reply_status === 'replied' ? <span className="inline-flex items-center gap-1 font-medium text-emerald-600"><Reply className="h-3 w-3" />Replied</span> : null}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>

        {/* Workspace */}
        {mode === 'idle' ? (
          <Card className="flex min-h-[520px] items-center justify-center">
            <EmptyState
              icon={FileText}
              title="Select an email or start a new draft"
              description="Choose a draft from the list to review, approve or send it — or compose a new evidence-based email from one of your leads."
              action={
                <>
                  <Button variant="gradient" onClick={startCompose}><Sparkles /> Compose from a lead</Button>
                  <Button variant="outline" onClick={() => { clearSelection(); setMode('compose'); }}><PenLine /> Blank draft</Button>
                </>
              }
            />
          </Card>
        ) : (
          <div className="min-w-0 space-y-5">
            {/* Generate panel (compose mode) */}
            {mode === 'compose' ? (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2"><Wand2 className="h-4 w-4 text-indigo-600" /> Generate from CRM evidence</CardTitle>
                  <CardDescription>AI is optional. Without it (or if the AI call fails), a deterministic template grounded in the lead and latest audit is used.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-3">
                    <Field label="Lead" htmlFor="email-lead" required className="sm:col-span-1">
                      <Select id="email-lead" value={leadId} onChange={(event) => { setLeadId(event.target.value); const lead = leadsQuery.data?.items.find((item) => item.lead_id === event.target.value); if (lead?.email) setRecipient(lead.email); }}>
                        <option value="">Select a lead…</option>
                        {leadsQuery.data?.items.map((lead) => (
                          <option key={lead.lead_id} value={lead.lead_id}>{lead.business_name}{lead.email ? '' : ' (no email)'}</option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Style" htmlFor="email-style">
                      <Select id="email-style" value={style} onChange={(event) => setStyle(event.target.value)}>
                        {EMAIL_STYLES.map((entry) => <option key={entry} value={entry}>{STYLE_LABELS[entry] ?? entry}</option>)}
                      </Select>
                    </Field>
                    <Field label="Email type" htmlFor="email-type">
                      <Select id="email-type" value={emailType} onChange={(event) => setEmailType(event.target.value as 'initial' | 'followup')}>
                        <option value="initial">Initial outreach</option>
                        <option value="followup">Follow-up</option>
                      </Select>
                    </Field>
                  </div>
                  {selectedLead ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3.5 py-2.5 text-xs text-slate-600">
                      <span className="font-semibold text-slate-800">{selectedLead.business_name}</span>
                      <span>·</span><span>{selectedLead.status}</span>
                      {selectedLead.audit_score !== null ? <><span>·</span><span>Audit {selectedLead.audit_score}/100</span></> : <><span>·</span><span>{selectedLead.website ? 'Not audited yet' : 'No website listed'}</span></>}
                      {selectedLead.email ? <><span>·</span><span className="text-indigo-600">{selectedLead.email}</span></> : <><span>·</span><span className="text-amber-700">No email on file — fill in the recipient below</span></>}
                    </div>
                  ) : null}
                  <Field label="Additional context (optional)" htmlFor="email-context" hint="Only facts you provide here are treated as true; the generator will not invent details.">
                    <Textarea id="email-context" rows={2} value={additionalContext} onChange={(event) => setAdditionalContext(event.target.value)} placeholder="e.g. We met at the Austin business expo and they mentioned wanting online bookings." maxLength={500} />
                  </Field>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="gradient" onClick={() => void generate()} loading={generating} disabled={!leadId}>
                      <Sparkles /> {generating ? 'Generating…' : 'Generate email'}
                    </Button>
                    <Button variant="outline" onClick={() => void suggestSubjects()} loading={subjectsLoading} disabled={!leadId}>
                      <RefreshCw /> Suggest subjects
                    </Button>
                  </div>
                  {subjects.length > 0 ? (
                    <div className="rounded-xl border border-indigo-100 bg-indigo-50/50 p-3.5">
                      <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-indigo-700">Subject suggestions</div>
                      <div className="flex flex-wrap gap-2">
                        {subjects.map((entry) => (
                          <button key={entry} type="button" onClick={() => { setSubject(entry); setDirty(true); }} className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-left text-xs text-indigo-800 transition hover:bg-indigo-100">
                            {entry}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}

            {/* Editor */}
            <Card>
              <CardHeader className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Mail className="h-4 w-4 text-slate-400" /> {mode === 'compose' ? 'Compose email' : 'Review email'}
                  </CardTitle>
                  <CardDescription>
                    {mode === 'compose'
                      ? 'Generate a starting point or write from scratch, then save it as a draft.'
                      : selectedEmail
                        ? `Created ${formatDateTime(selectedEmail.created_at)}${selectedEmail.sent_at ? ` · Sent ${formatDateTime(selectedEmail.sent_at)}` : ''}`
                        : ''}
                  </CardDescription>
                </div>
                {selectedEmail ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={EMAIL_STATUS_TONES[selectedEmail.status]}>{EMAIL_STATUS_LABELS[selectedEmail.status]}</Badge>
                    {selectedEmail.reply_status === 'replied' ? <Badge tone="emerald"><Reply className="h-3 w-3" /> Replied</Badge> : null}
                    {selectedEmail.approved_by ? <Badge tone="slate">Approved by {selectedEmail.approved_by}</Badge> : null}
                  </div>
                ) : (
                  <Badge tone="slate">Unsaved draft</Badge>
                )}
              </CardHeader>
              <CardContent className="space-y-4">
                {generationInfo ? (
                  <div className={`rounded-xl border px-3.5 py-3 text-xs leading-relaxed ${generationInfo.provider === 'ai' ? 'border-violet-100 bg-violet-50/60 text-violet-900' : 'border-slate-200 bg-slate-50 text-slate-600'}`}>
                    <div className="flex items-center gap-2 font-semibold">
                      {generationInfo.provider === 'ai' ? <Sparkles className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                      {generationInfo.provider === 'ai' ? `Drafted with AI (${generationInfo.model || 'configured model'})` : 'Drafted with deterministic template'}
                    </div>
                    {generationInfo.notice ? <p className="mt-1">{generationInfo.notice}</p> : null}
                    {generationInfo.evidence_used.length > 0 ? (
                      <ul className="mt-2 space-y-0.5">
                        {generationInfo.evidence_used.slice(0, 6).map((item, index) => <li key={index}>• {item}</li>)}
                      </ul>
                    ) : null}
                  </div>
                ) : null}

                {selectedEmail?.status === 'failed' ? (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs leading-relaxed text-rose-700">
                    The last send attempt failed. Review the message, then confirm to retry sending. No duplicate will be created — this draft is re-used.
                  </div>
                ) : null}

                <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
                  <Field label="Recipient" htmlFor="editor-recipient" required>
                    <Input id="editor-recipient" type="email" value={recipient} onChange={(event) => { setRecipient(event.target.value); setDirty(true); }} placeholder="contact@business.com" disabled={!editable} />
                  </Field>
                  <div className="flex items-end">
                    <Button variant="outline" onClick={() => void suggestSubjects()} loading={subjectsLoading} disabled={!leadId || !editable} title={!leadId ? 'Link a lead in compose mode to suggest subjects' : 'Suggest subject lines'}>
                      <Wand2 /> Suggest subjects
                    </Button>
                  </div>
                </div>

                <Field label="Subject" htmlFor="editor-subject" required>
                  <Input id="editor-subject" value={subject} onChange={(event) => { setSubject(event.target.value); setDirty(true); }} placeholder="A quick idea for {{business}}" disabled={!editable} maxLength={200} />
                </Field>
                <Field label="Message" htmlFor="editor-body" required hint={`${body.length.toLocaleString()} characters · Plain text. Links and claims should be verifiable.`}>
                  <Textarea id="editor-body" rows={14} value={body} onChange={(event) => { setBody(event.target.value); setDirty(true); }} placeholder="Write your email…" disabled={!editable} className="font-[450] leading-relaxed" />
                </Field>

                {dirty && selectedEmail?.status === 'approved' ? (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>You are editing an approved email. Saving these changes will reset its status to Draft and require approval again before sending.</span>
                  </div>
                ) : null}

                {/* Actions */}
                <div className="flex flex-col gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex flex-wrap items-center gap-2">
                    {editable ? (
                      <Button variant="outline" onClick={() => saveDraft.mutate()} loading={saveDraft.isPending} disabled={!dirty && isSaved}>
                        <Save /> {isSaved ? (dirty ? 'Save changes' : 'Saved') : 'Save draft'}
                      </Button>
                    ) : null}
                    {isSaved && editable && canApprove ? (
                      <Button
                        variant="subtle"
                        loading={approve.isPending}
                        disabled={dirty}
                        title={dirty ? 'Save your changes before approving' : 'Approve this email for sending'}
                        onClick={() => { if (dirty) { toast.error('Save your changes first.'); return; } approve.mutate(); }}
                      >
                        <CheckCircle2 /> Approve email
                      </Button>
                    ) : null}
                    {isSaved && selectedEmail?.status === 'sent' ? (
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700"><Check className="h-4 w-4" /> Sent via Gmail{selectedEmail.gmail_message_id ? ` · message ${selectedEmail.gmail_message_id}` : ''}</span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    {isSaved && selectedEmail && selectedEmail.status !== 'sent' && selectedEmail.status !== 'sending' ? (
                      <Button variant="destructive-outline" size="sm" onClick={() => setDeleteConfirmOpen(true)}>
                        <Trash2 /> Delete
                      </Button>
                    ) : null}
                    {isSaved ? (
                      <Button
                        variant="gradient"
                        disabled={!canSend}
                        title={dirty ? 'Save changes and re-approve before sending' : selectedEmail.status === 'draft' ? 'Approve this draft before sending' : selectedEmail.status === 'sent' ? 'Already sent' : !gmailReady ? 'Connect Gmail in Integrations to send' : 'Send this email via Gmail'}
                        onClick={() => setSendConfirmOpen(true)}
                      >
                        <Send /> Send via Gmail
                      </Button>
                    ) : (
                      <Button variant="gradient" onClick={() => saveDraft.mutate()} loading={saveDraft.isPending}>
                        <Save /> Save draft to continue
                      </Button>
                    )}
                  </div>
                </div>
                {isSaved && selectedEmail?.status === 'draft' && !dirty ? (
                  <p className="text-right text-xs text-slate-500">Approve this draft to enable sending. Editing requires saving and re-approving.</p>
                ) : isSaved && selectedEmail?.status === 'approved' && !dirty ? (
                  <p className="text-right text-xs font-medium text-emerald-700">Approved and ready. Click “Send via Gmail” to review the final confirmation.</p>
                ) : null}
              </CardContent>
            </Card>
          </div>
        )}
      </div>

      {/* Send confirmation */}
      <ConfirmDialog
        open={sendConfirmOpen}
        onOpenChange={(open) => { if (!send.isPending) setSendConfirmOpen(open); }}
        title="Send this email via Gmail?"
        description="This action sends a real email from your connected Gmail account. It cannot be undone."
        confirmLabel={send.isPending ? 'Sending…' : 'Confirm & send now'}
        tone="success"
        loading={send.isPending}
        onConfirm={() => send.mutate()}
      >
        {selectedEmail ? (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-sm">
            <div className="grid grid-cols-[72px_1fr] gap-y-1.5 text-[13px]">
              <span className="text-slate-400">From</span>
              <span className="font-medium text-slate-800">{gmail?.email || 'Connected Gmail account'}{gmail?.connected ? '' : ' (not connected)'}</span>
              <span className="text-slate-400">To</span>
              <span className="break-all font-medium text-slate-800">{selectedEmail.recipient}</span>
              <span className="text-slate-400">Subject</span>
              <span className="font-medium text-slate-800">{selectedEmail.subject}</span>
            </div>
            <div className="max-h-44 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-3 text-[13px] leading-relaxed text-slate-700 scrollbar-thin">
              {selectedEmail.body}
            </div>
            {!gmailReady ? (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                Gmail is not ready to send. Connect an account in Integrations first — otherwise the send will be rejected and no email will leave your account.
              </p>
            ) : null}
          </div>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={deleteConfirmOpen}
        onOpenChange={setDeleteConfirmOpen}
        title="Delete this draft?"
        description="The draft will be permanently removed from your workspace. Sent emails cannot be deleted."
        confirmLabel="Delete draft"
        tone="danger"
        loading={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
    </div>
  );
}
