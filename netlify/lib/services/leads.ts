import { LEAD_EXPORT_HEADERS, csvEscape } from '../../../shared/csv';
import type { LeadCreateInput, LeadImportInput, LeadListQuery, LeadUpdateInput } from '../../../shared/schemas';
import type { Lead, LeadListResult } from '../../../shared/types';
import { LEAD_STATUSES } from '../../../shared/constants';
import { conflict, notFound } from '../errors';
import type { CrmRepository } from '../repository/types';
import { logActivity, newId, nowIso, sortByDateDesc, truncate } from './helpers';

export interface DuplicateCandidate {
  lead_id?: string;
  business_name?: string | null;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  place_id?: string | null;
  city?: string | null;
  country?: string | null;
}

export interface DuplicateMatch {
  lead: Lead;
  matched_on: string;
  keys: string[];
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function normalizeNameForMatch(value: string | null | undefined): string {
  return (value || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeDomainForMatch(value: string | null | undefined): string {
  if (!value) return '';
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    return url.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function normalizePhoneForMatch(value: string | null | undefined): string {
  const digits = (value || '').replace(/\D/g, '');
  if (digits.length < 7) return '';
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

export function normalizeEmailForMatch(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase();
}

/** Ordered identity keys; earlier keys are stronger duplicate signals. */
export function buildLeadKeys(candidate: DuplicateCandidate): Map<string, string> {
  const keys = new Map<string, string>();
  const placeId = (candidate.place_id || '').trim();
  if (placeId) keys.set(`place:${placeId}`, 'Google Place ID');
  const domain = normalizeDomainForMatch(candidate.website);
  if (domain) keys.set(`domain:${domain}`, 'website domain');
  const email = normalizeEmailForMatch(candidate.email);
  if (email) keys.set(`email:${email}`, 'email address');
  const phone = normalizePhoneForMatch(candidate.phone);
  if (phone) keys.set(`phone:${phone}`, 'phone number');

  const name = normalizeNameForMatch(candidate.business_name);
  if (name && name.length >= 2) {
    const city = normalizeWhitespace(candidate.city || '').toLowerCase();
    const country = normalizeWhitespace(candidate.country || '').toLowerCase();
    if (city) keys.set(`name:${name}|city:${city}`, 'business name and city');
    else if (country) keys.set(`name:${name}|country:${country}`, 'business name and country');
    else keys.set(`name:${name}`, 'business name');
  }
  return keys;
}

export function findDuplicateLead(
  candidate: DuplicateCandidate,
  existingLeads: Lead[],
  excludeLeadId?: string,
): DuplicateMatch | null {
  const candidateKeys = buildLeadKeys(candidate);
  if (candidateKeys.size === 0) return null;
  for (const lead of existingLeads) {
    if (excludeLeadId && lead.lead_id === excludeLeadId) continue;
    const leadKeys = buildLeadKeys(lead);
    for (const [key, label] of candidateKeys) {
      if (leadKeys.has(key)) {
        return { lead, matched_on: label, keys: [key] };
      }
    }
  }
  return null;
}

function duplicateError(match: DuplicateMatch) {
  return conflict(
    `A similar lead already exists: ${match.lead.business_name} (matched on ${match.matched_on}). Open the existing lead instead of adding a duplicate.`,
    'DUPLICATE_LEAD',
    {
      existing_lead_id: match.lead.lead_id,
      existing_business_name: match.lead.business_name,
      matched_on: match.matched_on,
    },
  );
}

function normalizeLeadFields(input: LeadCreateInput, actor: string): Lead {
  const now = nowIso();
  return {
    lead_id: newId('lead'),
    business_name: normalizeWhitespace(input.business_name),
    contact_name: input.contact_name ? normalizeWhitespace(input.contact_name) : null,
    email: input.email ? input.email.trim().toLowerCase() : null,
    phone: input.phone ? normalizeWhitespace(input.phone) : null,
    website: input.website || null,
    country: input.country ? normalizeWhitespace(input.country) : null,
    city: input.city ? normalizeWhitespace(input.city) : null,
    industry: input.industry || 'Other',
    source: input.source || 'Manual',
    place_id: input.place_id || null,
    audit_score: null,
    opportunity_category: null,
    priority: input.priority ?? null,
    status: input.status || 'New',
    notes: input.notes || '',
    created_at: now,
    updated_at: now,
    last_contacted_at: null,
    next_followup_at: input.next_followup_at ?? null,
    opt_out: Boolean(input.opt_out),
    assigned_owner: input.assigned_owner || actor,
    qualification: null,
  };
}

async function addOptOutSuppression(repo: CrmRepository, lead: Lead, actor: string): Promise<void> {
  if (!lead.opt_out || !lead.email) return;
  await repo.addSuppression({ email: lead.email, reason: 'Lead marked opt-out in CRM', created_at: nowIso() });
  void actor;
}

export async function createLead(repo: CrmRepository, input: LeadCreateInput, actor: string): Promise<Lead> {
  const existing = await repo.listLeads();
  const lead = normalizeLeadFields(input, actor);
  const duplicate = findDuplicateLead(lead, existing);
  if (duplicate) throw duplicateError(duplicate);
  const created = await repo.createLead(lead);
  await logActivity(repo, {
    lead_id: created.lead_id,
    activity_type: 'lead_created',
    description: `Lead created from ${created.source}${created.place_id ? ` (Place ID ${created.place_id})` : ''}.`,
    created_by: actor,
  });
  await addOptOutSuppression(repo, created, actor);
  return created;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  imported_leads: Lead[];
  skipped_rows: { row: number; business_name: string; reason: string; existing_lead_id?: string }[];
}

export async function importLeads(
  repo: CrmRepository,
  input: LeadImportInput,
  actor: string,
): Promise<ImportResult> {
  const existing = await repo.listLeads();
  const accepted: Lead[] = [];
  const skipped: ImportResult['skipped_rows'] = [];
  const seenKeys = new Map<string, string>();
  const knownKeys = new Map<string, string>();
  for (const lead of existing) {
    for (const key of buildLeadKeys(lead).keys()) knownKeys.set(key, lead.lead_id);
  }

  input.rows.forEach((row, index) => {
    const rowNumber = index + 2; // header is row 1
    try {
      const source = input.source || row.source || 'CSV Import';
      const lead = normalizeLeadFields({ ...row, source }, actor);
      const keys = buildLeadKeys(lead);
      for (const [key, label] of keys) {
        const existingId = knownKeys.get(key) ?? seenKeys.get(key);
        if (existingId) {
          skipped.push({
            row: rowNumber,
            business_name: lead.business_name,
            reason: `Duplicate matched on ${label}`,
            existing_lead_id: existingId,
          });
          return;
        }
      }
      for (const key of keys.keys()) seenKeys.set(key, lead.lead_id);
      accepted.push(lead);
    } catch (error) {
      skipped.push({
        row: rowNumber,
        business_name: row.business_name || '(blank)',
        reason: error instanceof Error ? error.message : 'Could not normalize row',
      });
    }
  });

  if (accepted.length === 0) {
    return { imported: 0, skipped: skipped.length, imported_leads: [], skipped_rows: skipped };
  }

  const created = await repo.createLeads(accepted);
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'leads_imported',
    description: `CSV import added ${created.length} lead(s) and skipped ${skipped.length} duplicate/invalid row(s).`,
    created_by: actor,
  });
  for (const lead of created) {
    if (lead.opt_out && lead.email) await addOptOutSuppression(repo, lead, actor);
  }
  return { imported: created.length, skipped: skipped.length, imported_leads: created, skipped_rows: skipped };
}

export async function markLatestSentEmailReplied(repo: CrmRepository, leadId: string): Promise<void> {
  const emails = await repo.listEmails();
  const sent = sortByDateDesc(
    emails.filter((email) => email.lead_id === leadId && email.status === 'sent'),
    (email) => email.sent_at || email.created_at,
  );
  const latest = sent[0];
  if (!latest || latest.reply_status === 'replied') return;
  try {
    await repo.updateEmail(latest.email_id, { reply_status: 'replied' }, { expected: { reply_status: 'none' } });
  } catch {
    // Another request already updated the email; safe to ignore.
  }
}

const REPLY_OR_LATER = new Set(['Replied', 'Interested', 'Meeting Scheduled', 'Proposal Sent', 'Won']);

export async function updateLead(
  repo: CrmRepository,
  leadId: string,
  input: LeadUpdateInput,
  actor: string,
  expectedUpdatedAt?: string,
): Promise<Lead> {
  const current = await repo.getLead(leadId);
  if (!current) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
  if (expectedUpdatedAt && current.updated_at !== expectedUpdatedAt) {
    throw conflict('This lead was changed by someone else. Refresh and try again.', 'LEAD_CONFLICT');
  }

  const patch: Partial<Lead> = {};
  const changedFields: string[] = [];
  const assign = <K extends keyof Lead>(key: K, value: Lead[K] | undefined) => {
    if (value === undefined) return;
    if (!Object.is(current[key], value)) {
      patch[key] = value;
      changedFields.push(String(key));
    }
  };

  if (input.business_name !== undefined) assign('business_name', normalizeWhitespace(input.business_name));
  if (input.contact_name !== undefined) assign('contact_name', input.contact_name ? normalizeWhitespace(input.contact_name) : null);
  if (input.email !== undefined) assign('email', input.email ? input.email.trim().toLowerCase() : null);
  if (input.phone !== undefined) assign('phone', input.phone ? normalizeWhitespace(input.phone) : null);
  if (input.website !== undefined) assign('website', input.website || null);
  if (input.country !== undefined) assign('country', input.country ? normalizeWhitespace(input.country) : null);
  if (input.city !== undefined) assign('city', input.city ? normalizeWhitespace(input.city) : null);
  if (input.industry !== undefined) assign('industry', input.industry || 'Other');
  if (input.source !== undefined) assign('source', input.source || 'Manual');
  if (input.priority !== undefined) assign('priority', input.priority);
  if (input.status !== undefined) assign('status', input.status);
  if (input.notes !== undefined) assign('notes', input.notes);
  if (input.assigned_owner !== undefined) assign('assigned_owner', input.assigned_owner || null);
  if (input.opt_out !== undefined) assign('opt_out', Boolean(input.opt_out));
  if (input.next_followup_at !== undefined) assign('next_followup_at', input.next_followup_at ?? null);

  const nextStatus = patch.status ?? current.status;
  if ((nextStatus === 'Won' || nextStatus === 'Lost') && input.next_followup_at === undefined && current.next_followup_at) {
    patch.next_followup_at = null;
    changedFields.push('next_followup_at');
  }

  if (changedFields.length === 0) return current;

  const candidate: DuplicateCandidate = { ...current, ...patch, lead_id: current.lead_id };
  const duplicate = findDuplicateLead(candidate, await repo.listLeads(), current.lead_id);
  if (duplicate) throw duplicateError(duplicate);

  const updated = await repo.updateLead(leadId, patch, { expected: { updated_at: current.updated_at } });

  if (patch.status && patch.status !== current.status) {
    await logActivity(repo, {
      lead_id: leadId,
      activity_type: 'status_changed',
      description: `Status changed from ${current.status} to ${patch.status}.`,
      created_by: actor,
    });
    if (REPLY_OR_LATER.has(patch.status)) await markLatestSentEmailReplied(repo, leadId);
  }
  const otherChanges = changedFields.filter((field) => field !== 'status');
  if (otherChanges.length > 0) {
    await logActivity(repo, {
      lead_id: leadId,
      activity_type: 'lead_updated',
      description: `Lead details updated: ${otherChanges.map((field) => field.replace(/_/g, ' ')).join(', ')}.`,
      created_by: actor,
    });
  }
  if (patch.opt_out === true) await addOptOutSuppression(repo, updated, actor);
  return updated;
}

export async function bulkUpdateLeadStatus(
  repo: CrmRepository,
  ids: string[],
  status: Lead['status'],
  actor: string,
): Promise<Lead[]> {
  const uniqueIds = [...new Set(ids)];
  const existing = await repo.listLeads();
  const existingIds = new Set(existing.map((lead) => lead.lead_id));
  const validIds = uniqueIds.filter((id) => existingIds.has(id));
  if (validIds.length === 0) throw notFound('None of the selected leads exist', 'LEAD_NOT_FOUND');

  const patch: Partial<Lead> = { status };
  if (status === 'Won' || status === 'Lost') patch.next_followup_at = null;
  const updated = await repo.bulkUpdateLeads(validIds, patch);
  await repo.createActivities(
    updated.map((lead) => ({
      activity_id: newId('act'),
      lead_id: lead.lead_id,
      activity_type: 'status_changed',
      description: `Status changed to ${status} via bulk update.`,
      created_at: nowIso(),
      created_by: actor,
    })),
  );
  if (REPLY_OR_LATER.has(status)) {
    for (const lead of updated) await markLatestSentEmailReplied(repo, lead.lead_id);
  }
  return updated;
}

export async function deleteLead(repo: CrmRepository, leadId: string, actor: string): Promise<void> {
  const current = await repo.getLead(leadId);
  if (!current) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
  await repo.deleteLead(leadId);
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'lead_deleted',
    description: `Lead "${current.business_name}" (${leadId}) was deleted. Related audit and email history is retained for reporting.`,
    created_by: actor,
  });
}

function matchesQuery(lead: Lead, query: LeadListQuery, ignoreStatus = false): boolean {
  if (!ignoreStatus && query.status && lead.status !== query.status) return false;
  if (query.category && lead.opportunity_category !== query.category) return false;
  if (query.priority && lead.priority !== query.priority) return false;
  if (query.industry && lead.industry.toLowerCase() !== query.industry.toLowerCase()) return false;
  if (query.owner && (lead.assigned_owner || '').toLowerCase() !== query.owner.toLowerCase()) return false;
  const search = query.search.trim().toLowerCase();
  if (search) {
    const haystack = [
      lead.business_name,
      lead.contact_name,
      lead.email,
      lead.phone,
      lead.website,
      lead.city,
      lead.country,
      lead.industry,
      lead.notes,
      lead.assigned_owner,
      lead.place_id,
      lead.source,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (!haystack.includes(search)) return false;
  }
  return true;
}

function compareLeads(a: Lead, b: Lead, sortBy: LeadListQuery['sortBy'], dir: 'asc' | 'desc'): number {
  const multiplier = dir === 'asc' ? 1 : -1;
  if (sortBy === 'audit_score') {
    if (a.audit_score === null && b.audit_score === null) return 0;
    if (a.audit_score === null) return 1; // nulls always last
    if (b.audit_score === null) return -1;
    return (a.audit_score - b.audit_score) * multiplier;
  }
  const aRaw = (a as unknown as Record<string, unknown>)[sortBy];
  const bRaw = (b as unknown as Record<string, unknown>)[sortBy];
  if (aRaw === null || aRaw === undefined || aRaw === '') return bRaw === null || bRaw === undefined || bRaw === '' ? 0 : 1;
  if (bRaw === null || bRaw === undefined || bRaw === '') return -1;
  if (typeof aRaw === 'number' && typeof bRaw === 'number') return (aRaw - bRaw) * multiplier;
  const aText = String(aRaw).toLowerCase();
  const bText = String(bRaw).toLowerCase();
  return aText.localeCompare(bText) * multiplier;
}

export async function listLeads(repo: CrmRepository, query: LeadListQuery): Promise<LeadListResult> {
  const all = await repo.listLeads();

  const statusCounts: Record<string, number> = {};
  for (const status of LEAD_STATUSES) statusCounts[status] = 0;
  for (const lead of all) {
    if (matchesQuery(lead, query, true)) statusCounts[lead.status] = (statusCounts[lead.status] || 0) + 1;
  }

  const filtered = all.filter((lead) => matchesQuery(lead, query)).sort((a, b) => compareLeads(a, b, query.sortBy, query.sortDir));
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(query.page, totalPages);
  const start = (page - 1) * query.pageSize;
  return {
    items: filtered.slice(start, start + query.pageSize),
    total,
    page,
    pageSize: query.pageSize,
    totalPages,
    statusCounts,
  };
}

export interface LeadDetail {
  lead: Lead;
  audits: Awaited<ReturnType<CrmRepository['listAudits']>>;
  emails: Awaited<ReturnType<CrmRepository['listEmails']>>;
  activities: Awaited<ReturnType<CrmRepository['listActivities']>>;
}

export async function getLeadDetail(repo: CrmRepository, leadId: string): Promise<LeadDetail> {
  const lead = await repo.getLead(leadId);
  if (!lead) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
  const [audits, emails, activities] = await Promise.all([
    repo.listAudits(),
    repo.listEmails(),
    repo.listActivities(),
  ]);
  return {
    lead,
    audits: sortByDateDesc(audits.filter((audit) => audit.lead_id === leadId), (audit) => audit.created_at),
    emails: sortByDateDesc(emails.filter((email) => email.lead_id === leadId), (email) => email.created_at),
    activities: sortByDateDesc(activities.filter((activity) => activity.lead_id === leadId), (activity) => activity.created_at),
  };
}

/** Prevent spreadsheet formula execution when CSV is opened in Excel / Sheets. */
export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) return `'${text}`;
  return text;
}

export async function exportLeadsCsv(repo: CrmRepository, query: LeadListQuery): Promise<string> {
  let page = 1;
  let totalPages = 1;
  const collected: Lead[] = [];
  do {
    const result = await listLeads(repo, { ...query, page, pageSize: 200 });
    collected.push(...result.items);
    totalPages = result.totalPages;
    page += 1;
  } while (page <= totalPages && page <= 100);

  const lines = [LEAD_EXPORT_HEADERS.map(csvEscape).join(',')];
  for (const lead of collected) {
    const values = LEAD_EXPORT_HEADERS.map((header) => {
      if (header === 'opt_out') return lead.opt_out ? 'true' : 'false';
      const value = (lead as unknown as Record<string, unknown>)[header];
      return csvEscape(sanitizeCsvCell(value));
    });
    lines.push(values.join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function summariseLeadChanges(before: Lead, after: Lead): string {
  const fields = Object.keys(after) as (keyof Lead)[];
  const changed = fields.filter((field) => !Object.is(before[field], after[field]));
  return truncate(changed.join(', '), 140);
}
