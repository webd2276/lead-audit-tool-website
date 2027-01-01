import type { AuditListItem, Audit, Lead } from '../../../shared/types';
import { notFound, unprocessable } from '../errors';
import type { CrmRepository } from '../repository/types';
import { analyzeHtml } from '../audit/analyzers';
import { runWebsiteAudit, type RunAuditOptions } from '../audit/run-audit';
import { normalizeDomainForMatch } from './leads';
import { logActivity, newId, nowIso, sortByDateDesc } from './helpers';

export interface AuditListOptions {
  page: number;
  pageSize: number;
  search: string;
  lead_id?: string;
  sortDir: 'asc' | 'desc';
}

export async function runAndSaveAudit(
  repo: CrmRepository,
  rawUrl: string,
  leadId: string | null | undefined,
  actor: string,
  runOptions?: RunAuditOptions,
): Promise<Audit> {
  let linkedLeadId = leadId || null;
  let linkedLead: Lead | null = null;
  if (linkedLeadId) {
    linkedLead = await repo.getLead(linkedLeadId);
    if (!linkedLead) throw notFound('The selected lead no longer exists.', 'LEAD_NOT_FOUND');
  }

  const result = await runWebsiteAudit(rawUrl, runOptions);

  // If no lead was selected, attach automatically when exactly one CRM lead shares the domain.
  if (!linkedLeadId) {
    const domain = normalizeDomainForMatch(result.website);
    if (domain) {
      const leads = await repo.listLeads();
      const matches = leads.filter((lead) => normalizeDomainForMatch(lead.website) === domain);
      if (matches.length === 1) {
        linkedLeadId = matches[0].lead_id;
        linkedLead = matches[0];
      }
    }
  }

  const pagespeed = result.findings.pagespeed;
  const audit: Audit = {
    audit_id: newId('audit'),
    lead_id: linkedLeadId,
    website: result.website,
    http_status: result.findings.http_status,
    https_enabled: result.findings.https_enabled,
    page_title: result.findings.title,
    meta_description: result.findings.meta_description,
    viewport: result.findings.viewport,
    h1_present: result.findings.h1_present,
    image_alt_coverage: result.findings.image_alt_coverage,
    performance_score: pagespeed.scores.performance,
    accessibility_score: pagespeed.scores.accessibility,
    seo_score: pagespeed.scores.seo,
    overall_score: result.findings.overall_score,
    findings: result.findings,
    recommendations: result.recommendations,
    created_at: nowIso(),
  };

  await repo.createAudit(audit);

  if (linkedLead) {
    try {
      await repo.updateLead(
        linkedLead.lead_id,
        { audit_score: audit.overall_score },
        { expected: { updated_at: linkedLead.updated_at } },
      );
    } catch {
      // A concurrent lead edit should not discard a completed audit; the audit is still attached.
    }
    const topPriority = audit.recommendations.redesign_priorities[0];
    await logActivity(repo, {
      lead_id: linkedLead.lead_id,
      activity_type: 'audit_completed',
      description: `Website audit completed for ${audit.website}: score ${audit.overall_score ?? 0}/100 (grade ${audit.findings.grade}), ${audit.recommendations.critical_findings.length} critical finding(s).${topPriority ? ` Top priority: ${topPriority}.` : ''}`,
      created_by: actor,
    });
  } else {
    await logActivity(repo, {
      lead_id: null,
      activity_type: 'audit_completed',
      description: `Website audit completed for ${audit.website}: score ${audit.overall_score ?? 0}/100 (grade ${audit.findings.grade}). Not linked to a lead.`,
      created_by: actor,
    });
  }
  return audit;
}

export function toAuditListItem(audit: Audit): AuditListItem {
  const { findings, recommendations, ...rest } = audit;
  return {
    ...rest,
    critical_count: recommendations.critical_findings.length,
    top_priority: recommendations.redesign_priorities[0] ?? null,
    pagespeed_available: findings.pagespeed.available,
    category_scores: findings.categories.map((category) => ({ key: category.key, label: category.label, score: category.score })),
  };
}

export async function listAudits(
  repo: CrmRepository,
  options: AuditListOptions,
): Promise<{ items: AuditListItem[]; total: number; page: number; pageSize: number; totalPages: number }> {
  const all = await repo.listAudits();
  const search = options.search.trim().toLowerCase();
  const filtered = all.filter((audit) => {
    if (options.lead_id && audit.lead_id !== options.lead_id) return false;
    if (!search) return true;
    return [audit.website, audit.page_title, audit.page_title, audit.lead_id, audit.audit_id]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
      .includes(search);
  });
  filtered.sort((a, b) => {
    const diff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
    return options.sortDir === 'asc' ? diff : -diff;
  });
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / options.pageSize));
  const page = Math.min(options.page, totalPages);
  const start = (page - 1) * options.pageSize;
  return {
    items: filtered.slice(start, start + options.pageSize).map(toAuditListItem),
    total,
    page,
    pageSize: options.pageSize,
    totalPages,
  };
}

export async function getAudit(repo: CrmRepository, auditId: string): Promise<Audit> {
  const audit = await repo.getAudit(auditId);
  if (!audit) throw notFound('Audit not found', 'AUDIT_NOT_FOUND');
  return audit;
}

export async function attachAuditToLead(
  repo: CrmRepository,
  auditId: string,
  leadId: string | null,
  actor: string,
): Promise<Audit> {
  const audit = await getAudit(repo, auditId);
  let lead: Lead | null = null;
  if (leadId) {
    lead = await repo.getLead(leadId);
    if (!lead) throw notFound('Lead not found', 'LEAD_NOT_FOUND');
  }
  const updated = await repo.attachAuditToLead(auditId, leadId);
  if (lead) {
    try {
      await repo.updateLead(lead.lead_id, { audit_score: audit.overall_score }, { expected: { updated_at: lead.updated_at } });
    } catch {
      // best-effort score update
    }
    await logActivity(repo, {
      lead_id: lead.lead_id,
      activity_type: 'audit_attached',
      description: `Audit ${audit.audit_id} for ${audit.website} (score ${audit.overall_score ?? 0}/100) was attached to this lead.`,
      created_by: actor,
    });
  }
  return updated;
}

export async function getLatestAuditForLead(repo: CrmRepository, lead: Lead): Promise<Audit | null> {
  const audits = await repo.listAudits();
  const linked = sortByDateDesc(
    audits.filter((audit) => audit.lead_id === lead.lead_id),
    (audit) => audit.created_at,
  );
  if (linked.length > 0) return linked[0];
  const domain = normalizeDomainForMatch(lead.website);
  if (!domain) return null;
  const domainMatches = sortByDateDesc(
    audits.filter((audit) => normalizeDomainForMatch(audit.website) === domain),
    (audit) => audit.created_at,
  );
  return domainMatches[0] ?? null;
}

export async function resolveAuditForLead(
  repo: CrmRepository,
  lead: Lead,
  auditId?: string | null,
): Promise<Audit | null> {
  if (auditId) {
    const audit = await repo.getAudit(auditId);
    if (!audit) throw notFound('The selected audit no longer exists.', 'AUDIT_NOT_FOUND');
    if (audit.lead_id && audit.lead_id !== lead.lead_id) {
      throw unprocessable('The selected audit belongs to a different lead.', 'AUDIT_LEAD_MISMATCH');
    }
    return audit;
  }
  return getLatestAuditForLead(repo, lead);
}

export function parseRawHtmlForTests(html: string, url: string) {
  return analyzeHtml(html, new URL(url));
}
