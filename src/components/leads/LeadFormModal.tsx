import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { apiFetch, ApiError, errorMessage } from '@/lib/api';
import { LEAD_STATUSES, PRIORITIES, TARGET_INDUSTRIES, type LeadStatus, type Priority } from '../../../shared/constants';
import type { Lead } from '../../../shared/types';
import { Button, Field, Input, Select, Textarea } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/overlays';
import { fromDateTimeLocalInput, toDateTimeLocalInput } from '@/lib/utils';

interface FormState {
  business_name: string;
  contact_name: string;
  email: string;
  phone: string;
  website: string;
  country: string;
  city: string;
  industry: string;
  source: string;
  status: LeadStatus;
  priority: Priority | '';
  notes: string;
  assigned_owner: string;
  next_followup_at: string;
  opt_out: boolean;
}

function emptyForm(): FormState {
  return {
    business_name: '',
    contact_name: '',
    email: '',
    phone: '',
    website: '',
    country: '',
    city: '',
    industry: 'Other',
    source: 'Manual',
    status: 'New',
    priority: '',
    notes: '',
    assigned_owner: '',
    next_followup_at: '',
    opt_out: false,
  };
}

function fromLead(lead: Lead): FormState {
  return {
    business_name: lead.business_name,
    contact_name: lead.contact_name ?? '',
    email: lead.email ?? '',
    phone: lead.phone ?? '',
    website: lead.website ?? '',
    country: lead.country ?? '',
    city: lead.city ?? '',
    industry: lead.industry,
    source: lead.source,
    status: lead.status,
    priority: lead.priority ?? '',
    notes: lead.notes,
    assigned_owner: lead.assigned_owner ?? '',
    next_followup_at: toDateTimeLocalInput(lead.next_followup_at),
    opt_out: lead.opt_out,
  };
}

function payloadFrom(form: FormState) {
  return {
    business_name: form.business_name.trim(),
    contact_name: form.contact_name.trim() || null,
    email: form.email.trim() || null,
    phone: form.phone.trim() || null,
    website: form.website.trim() || null,
    country: form.country.trim() || null,
    city: form.city.trim() || null,
    industry: form.industry || 'Other',
    source: form.source.trim() || 'Manual',
    status: form.status,
    priority: form.priority || null,
    notes: form.notes.trim(),
    assigned_owner: form.assigned_owner.trim() || null,
    next_followup_at: fromDateTimeLocalInput(form.next_followup_at),
    opt_out: form.opt_out,
  };
}

export function LeadFormModal({
  open,
  onOpenChange,
  lead,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  lead?: Lead | null;
  onSaved?: (lead: Lead) => void;
}) {
  const queryClient = useQueryClient();
  const [form, setForm] = React.useState<FormState>(emptyForm);
  const [error, setError] = React.useState<string | null>(null);
  const [duplicateLeadId, setDuplicateLeadId] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setForm(lead ? fromLead(lead) : emptyForm());
    setError(null);
    setDuplicateLeadId(null);
  }, [open, lead]);

  const mutation = useMutation({
    mutationFn: async (state: FormState) => {
      if (lead) {
        return apiFetch<{ lead: Lead }>(`/leads/${encodeURIComponent(lead.lead_id)}`, { method: 'PATCH', body: payloadFrom(state) });
      }
      return apiFetch<{ lead: Lead }>('/leads', { method: 'POST', body: payloadFrom(state) });
    },
    onSuccess: ({ lead: saved }) => {
      toast.success(lead ? 'Lead updated.' : `${saved.business_name} added to your CRM.`);
      void queryClient.invalidateQueries({ queryKey: ['leads'] });
      void queryClient.invalidateQueries({ queryKey: ['lead-detail', saved.lead_id] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
      void queryClient.invalidateQueries({ queryKey: ['followups'] });
      onOpenChange(false);
      onSaved?.(saved);
    },
    onError: (caught) => {
      setError(errorMessage(caught));
      if (caught instanceof ApiError && caught.code === 'DUPLICATE_LEAD') {
        const details = caught.details as { existing_lead_id?: string } | undefined;
        setDuplicateLeadId(details?.existing_lead_id ?? null);
      }
    },
  });

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setDuplicateLeadId(null);
    if (!form.business_name.trim()) {
      setError('Business name is required.');
      return;
    }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      setError('Enter a valid email address, or leave it blank.');
      return;
    }
    mutation.mutate(form);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!mutation.isPending ? onOpenChange(next) : undefined)}>
      <DialogContent title={lead ? 'Edit lead' : 'Add a lead'} description={lead ? 'Update contact details, pipeline stage and follow-up plans.' : 'Capture a prospect manually. Duplicate detection runs automatically on save.'} size="lg">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Business name" htmlFor="lead-business" required className="sm:col-span-2">
              <Input id="lead-business" value={form.business_name} onChange={(event) => update('business_name', event.target.value)} placeholder="e.g. Bright Smile Dental" maxLength={200} required />
            </Field>
            <Field label="Contact name" htmlFor="lead-contact">
              <Input id="lead-contact" value={form.contact_name} onChange={(event) => update('contact_name', event.target.value)} placeholder="e.g. Dr. Sarah Lee" maxLength={120} />
            </Field>
            <Field label="Email" htmlFor="lead-email">
              <Input id="lead-email" type="email" value={form.email} onChange={(event) => update('email', event.target.value)} placeholder="contact@business.com" maxLength={254} />
            </Field>
            <Field label="Phone" htmlFor="lead-phone">
              <Input id="lead-phone" value={form.phone} onChange={(event) => update('phone', event.target.value)} placeholder="+1 555 010 2000" maxLength={60} />
            </Field>
            <Field label="Website" htmlFor="lead-website" hint="Leave blank only if the business has no website listed.">
              <Input id="lead-website" value={form.website} onChange={(event) => update('website', event.target.value)} placeholder="https://example.com" maxLength={500} />
            </Field>
            <Field label="City" htmlFor="lead-city">
              <Input id="lead-city" value={form.city} onChange={(event) => update('city', event.target.value)} placeholder="Austin" maxLength={100} />
            </Field>
            <Field label="Country" htmlFor="lead-country">
              <Input id="lead-country" value={form.country} onChange={(event) => update('country', event.target.value)} placeholder="United States" maxLength={100} />
            </Field>
            <Field label="Industry" htmlFor="lead-industry">
              <Select id="lead-industry" value={form.industry} onChange={(event) => update('industry', event.target.value)}>
                {TARGET_INDUSTRIES.map((industry) => <option key={industry} value={industry}>{industry}</option>)}
              </Select>
            </Field>
            <Field label="Source" htmlFor="lead-source">
              <Input id="lead-source" value={form.source} onChange={(event) => update('source', event.target.value)} placeholder="Manual, Google Places, Referral…" maxLength={100} />
            </Field>
            <Field label="Status" htmlFor="lead-status">
              <Select id="lead-status" value={form.status} onChange={(event) => update('status', event.target.value as LeadStatus)}>
                {LEAD_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
              </Select>
            </Field>
            <Field label="Priority" htmlFor="lead-priority">
              <Select id="lead-priority" value={form.priority} onChange={(event) => update('priority', event.target.value as Priority | '')}>
                <option value="">Not set</option>
                {PRIORITIES.map((priority) => <option key={priority} value={priority}>{priority}</option>)}
              </Select>
            </Field>
            <Field label="Assigned owner" htmlFor="lead-owner">
              <Input id="lead-owner" value={form.assigned_owner} onChange={(event) => update('assigned_owner', event.target.value)} placeholder="Defaults to you" maxLength={200} />
            </Field>
            <Field label="Next follow-up" htmlFor="lead-followup" hint="Leave empty until a follow-up is planned.">
              <Input id="lead-followup" type="datetime-local" value={form.next_followup_at} onChange={(event) => update('next_followup_at', event.target.value)} />
            </Field>
            <Field label="Notes" htmlFor="lead-notes" className="sm:col-span-2">
              <Textarea id="lead-notes" rows={3} value={form.notes} onChange={(event) => update('notes', event.target.value)} placeholder="Context, research notes, call outcomes…" maxLength={5000} />
            </Field>
          </div>

          <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/60 px-3.5 py-3">
            <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" checked={form.opt_out} onChange={(event) => update('opt_out', event.target.checked)} />
            <span className="text-xs leading-relaxed text-slate-600">
              <span className="font-medium text-slate-800">Prospect has opted out of email.</span> When checked, their email is added to the suppression list and the send workflow blocks outreach.
            </span>
          </label>

          {error ? (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700">
              {error}
              {duplicateLeadId ? (
                <a href={`/leads?lead=${encodeURIComponent(duplicateLeadId)}`} className="ml-2 font-semibold underline">Open existing lead</a>
              ) : null}
            </div>
          ) : null}

          <DialogFooter className="mt-2">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>Cancel</Button>
            <Button type="submit" variant="gradient" loading={mutation.isPending}>{lead ? 'Save changes' : 'Add lead'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
