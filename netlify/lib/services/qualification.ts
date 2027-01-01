import {
  CATEGORY_LABELS,
  ECOMMERCE_SENSITIVE_INDUSTRIES,
  SERVICE_CATALOG,
  type OpportunityCategory,
  type Priority,
  type ServiceName,
} from '../../../shared/constants';
import type { QualifyInput } from '../../../shared/schemas';
import type { Audit, Lead, QualificationAdjustment, QualificationResult } from '../../../shared/types';
import { categoryScore } from '../audit/scoring';
import { unprocessable } from '../errors';
import type { CrmRepository } from '../repository/types';
import { callAiJson, isAiAvailable } from './ai';
import { resolveAuditForLead } from './audits';
import { logActivity, nowIso } from './helpers';

export interface DeterministicQualification {
  score: number;
  category: OpportunityCategory;
  confidence: 'high' | 'medium' | 'low';
  evidence: string[];
  opportunities: string[];
  recommended_services: string[];
  reasoning: string;
}

export function priorityFromScore(score: number): Priority {
  if (score >= 75) return 'High';
  if (score >= 50) return 'Medium';
  return 'Low';
}

function clampScore(value: number, min = 0, max = 100): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function unique<T>(values: T[]): T[] {
  return values.filter((value, index) => values.indexOf(value) === index);
}

function validServices(values: unknown, fallback: string[]): string[] {
  const catalog = SERVICE_CATALOG as readonly string[];
  if (!Array.isArray(values)) return fallback;
  const cleaned = values
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter((value) => catalog.includes(value));
  const result = unique(cleaned).slice(0, 5);
  return result.length > 0 ? result : fallback;
}

function categoryOpportunities(category: OpportunityCategory): string[] {
  switch (category) {
    case 'NEW_WEBSITE_OPPORTUNITY':
      return [
        'No website is listed for this business, so a credible web presence is the first gap to discuss.',
        'A conversion-focused WordPress or Elementor site with clear services and enquiry paths is the natural first project.',
      ];
    case 'REDESIGN_REQUIRED':
      return [
        'The current site has material usability, structure or freshness issues that a redesign can resolve.',
        'A modern, mobile-first redesign with a clearer enquiry path is the lead offer.',
      ];
    case 'ECOMMERCE_OPPORTUNITY':
      return [
        'The business sells (or is positioned to sell) online but the storefront path is incomplete.',
        'A WooCommerce store with product pages, cart, checkout and payments addresses the gap.',
      ];
    case 'PERFORMANCE_IMPROVEMENT':
      return [
        'The site is structurally sound but speed and technical delivery hold it back.',
        'Speed optimisation, caching and image delivery are the fastest wins to propose.',
      ];
    default:
      return ['The observable website basics look healthy; keep this lead warm for future redesign or growth work.'];
  }
}

function serviceForCategory(category: OpportunityCategory): ServiceName {
  switch (category) {
    case 'NEW_WEBSITE_OPPORTUNITY':
      return 'WordPress Migration & Rebuild';
    case 'REDESIGN_REQUIRED':
      return 'Elementor Website Redesign';
    case 'ECOMMERCE_OPPORTUNITY':
      return 'WooCommerce Store Development';
    case 'PERFORMANCE_IMPROVEMENT':
      return 'Speed Optimization';
    default:
      return 'Website Maintenance';
  }
}

/**
 * Deterministic, evidence-only qualification. Every number is derived transparently from the audit
 * and explicit CRM facts; the business industry is only used to interpret e-commerce intent.
 */
export function computeDeterministicQualification(lead: Lead, audit: Audit | null): DeterministicQualification {
  const evidence: string[] = [];
  const industry = lead.industry || 'Other';
  const ecommerceSensitive = (ECOMMERCE_SENSITIVE_INDUSTRIES as readonly string[]).includes(industry);
  const hasWebsite = Boolean(lead.website && lead.website.trim());

  // ── No website listed ─────────────────────────────────────────────────────────
  if (!hasWebsite) {
    evidence.push('No website URL is stored for this lead (shown as "not listed"; this does not prove the business has no site).');
    if (lead.city) evidence.push(`Business location on record: ${lead.city}${lead.country ? `, ${lead.country}` : ''}.`);
    let score = 80;
    const opportunities = categoryOpportunities('NEW_WEBSITE_OPPORTUNITY');
    const services: string[] = ['WordPress Migration & Rebuild', 'Landing Page Redesign', 'Website Maintenance'];
    if (ecommerceSensitive) {
      score += 6;
      services.unshift('WooCommerce Store Development');
      evidence.push(`Industry "${industry}" often benefits from an online storefront, which increases the opportunity weight.`);
    }
    evidence.push('No live site could be scored, so confidence is limited until a website is confirmed or an audit is run.');
    return {
      score: clampScore(score),
      category: 'NEW_WEBSITE_OPPORTUNITY',
      confidence: 'low',
      evidence,
      opportunities,
      recommended_services: unique(services).slice(0, 5),
      reasoning: `No website is listed for ${lead.business_name}. A new, conversion-focused website is the headline opportunity${ecommerceSensitive ? ', with a WooCommerce storefront worth exploring given the industry' : ''}. Score is based on an absent online presence rather than an audit, so verify before outreach.`,
    };
  }

  // ── Website listed but not audited ────────────────────────────────────────────
  if (!audit) {
    evidence.push(`A website is on record (${lead.website}) but it has not been audited yet.`);
    evidence.push('Qualification is provisional until a website audit provides observed evidence.');
    return {
      score: 55,
      category: 'REDESIGN_REQUIRED',
      confidence: 'low',
      evidence,
      opportunities: ['Run a website audit to replace this provisional assessment with observed evidence.'],
      recommended_services: ['Elementor Website Redesign', 'Website Maintenance', 'SEO Foundations'],
      reasoning: `${lead.business_name} has a website on record, but no audit exists yet. The provisional score (55) only signals that an audit is the next step; it is not based on observed website issues.`,
    };
  }

  // ── Website listed but unreachable ────────────────────────────────────────────
  if (!audit.findings.fetch_ok || audit.findings.overall_score === null) {
    const error = audit.findings.fetch_error || 'The site could not be reached during the audit.';
    evidence.push(`Audit on ${audit.created_at.slice(0, 10)}: the website could not be evaluated. ${error}`);
    if (audit.findings.https_enabled === false) evidence.push('No working HTTPS endpoint was confirmed for this host.');
    evidence.push('An unreachable website is an opportunity signal, not proof that the business is inactive.');
    return {
      score: 72,
      category: 'NEW_WEBSITE_OPPORTUNITY',
      confidence: 'low',
      evidence,
      opportunities: [
        ...categoryOpportunities('NEW_WEBSITE_OPPORTUNITY'),
        'Verify the business is active and the outage is not temporary before leading with a rebuild pitch.',
      ],
      recommended_services: ['Website Maintenance', 'WordPress Migration & Rebuild', 'Landing Page Redesign'],
      reasoning: `A website is listed for ${lead.business_name}, but the audit could not reach a working page. That makes availability and a potential rebuild the first conversation, while remembering the outage might be temporary.`,
    };
  }

  // ── Audited site ──────────────────────────────────────────────────────────────
  const overall = audit.findings.overall_score;
  const opportunity = 100 - overall;
  const technical = categoryScore(audit.findings, 'technical');
  const seo = categoryScore(audit.findings, 'seo');
  const mobile = categoryScore(audit.findings, 'mobile');
  const accessibility = categoryScore(audit.findings, 'accessibility');
  const ecommerce = categoryScore(audit.findings, 'ecommerce');
  const design = categoryScore(audit.findings, 'design');
  const ps = audit.findings.pagespeed;
  const performance = ps.available ? ps.scores.performance : null;
  const scores = `Technical ${technical}, SEO ${seo}, mobile ${mobile}, accessibility ${accessibility}, e-commerce readiness ${ecommerce}, design & conversion ${design}.`;

  evidence.push(`Website audit on ${audit.created_at.slice(0, 10)} scored ${overall}/100 (grade ${audit.findings.grade}): ${scores}`);
  if (audit.findings.https_enabled === false) evidence.push('The audited page is not served over HTTPS.');
  if (audit.findings.viewport === false) evidence.push('No responsive viewport meta tag was found in the page HTML.');
  if (audit.findings.h1_present === false) evidence.push('No H1 heading was found in the page HTML.');
  if (audit.findings.meta_description === null) evidence.push('No meta description was found in the page HTML.');
  if (audit.findings.image_alt_coverage !== null && audit.findings.image_alt_coverage < 70) {
    evidence.push(`Image alt coverage is ${audit.findings.image_alt_coverage}% (${audit.findings.images_missing_alt} image(s) missing alt).`);
  }
  if (audit.findings.ecommerce.signals.length > 0) {
    evidence.push(`Observed e-commerce signals: ${audit.findings.ecommerce.signals.join(', ')}.`);
  }
  if (performance !== null) {
    evidence.push(`Measured PageSpeed Insights mobile performance score: ${performance}/100 (PageSpeed SEO ${ps.scores.seo ?? 'n/a'}, accessibility ${ps.scores.accessibility ?? 'n/a'}).`);
  } else if (ps.configured) {
    evidence.push(`PageSpeed Insights data was unavailable for this run (${ps.error || 'no measurements returned'}).`);
  } else {
    evidence.push('PageSpeed Insights is not configured, so performance conclusions rely on HTML observations only.');
  }
  evidence.push(
    `Critical audit findings: ${audit.recommendations.critical_findings.length ? audit.recommendations.critical_findings.slice(0, 3).join(' | ') : 'none recorded'}.`,
  );

  let category: OpportunityCategory;
  let score: number;
  let confidence: QualificationResult['confidence'] = performance !== null || !ps.configured ? 'high' : 'medium';
  const signals = audit.findings.ecommerce.signals;
  const hasCommerceSignals = signals.length > 0;
  const checkoutComplete = audit.findings.ecommerce.has_cart_link && audit.findings.ecommerce.has_checkout_link;

  const ecommerceCase = hasCommerceSignals && !checkoutComplete && (ecommerce < 70 || ecommerceSensitive);
  const newWebsiteCase = technical < 25 && audit.findings.https_enabled === false && overall < 35;
  const redesignCase = overall < 55 || design < 50 || mobile < 45;
  const performanceCase = performance !== null && performance < 50;

  if (ecommerceCase) {
    category = 'ECOMMERCE_OPPORTUNITY';
    score = Math.max(68, opportunity + 8);
    if (ecommerceSensitive) score += 4;
    evidence.push(
      hasCommerceSignals
        ? `E-commerce signals exist but the storefront path is incomplete (e-commerce readiness score ${ecommerce}${checkoutComplete ? '' : '; missing a full cart + checkout path'}).`
        : `Industry "${industry}" points to online-selling intent, and e-commerce readiness is low (${ecommerce}).`,
    );
  } else if (newWebsiteCase) {
    category = 'NEW_WEBSITE_OPPORTUNITY';
    score = 86;
    evidence.push('The listed site is effectively unusable: very low overall score, failing technical checks and no working HTTPS.');
  } else if (redesignCase) {
    category = 'REDESIGN_REQUIRED';
    if (overall < 35) score = 94;
    else if (overall < 45) score = 86;
    else if (overall < 55) score = 74;
    else score = 64;
    if (overall >= 45 && (design < 45 || mobile < 40)) score = Math.max(score, 70);
    evidence.push(`Overall score ${overall} with design & conversion ${design} and mobile ${mobile} places this in the redesign band.`);
  } else if (performanceCase) {
    category = 'PERFORMANCE_IMPROVEMENT';
    score = clampScore(100 - performance + (overall >= 75 ? 0 : 6), 50, 78);
    evidence.push(`Measured mobile performance is ${performance}/100 while the overall score is ${overall}, so speed is the clearest gap.`);
  } else if (overall >= 75 && (!performanceCase || performance === null)) {
    category = 'LOW_PRIORITY';
    score = clampScore(opportunity * 0.8, 5, 35);
    evidence.push(`Overall score ${overall} with no major observed deficiencies; treat as a lower-priority nurture lead.`);
  } else {
    category = 'REDESIGN_REQUIRED';
    score = 58;
    evidence.push(`Overall score ${overall} sits in the borderline band between optimisation and redesign.`);
  }

  if (category !== 'LOW_PRIORITY') {
    if (lead.priority === 'High') evidence.push('The lead was already flagged High priority in the CRM.');
  }

  const defaultCategoryServices = categoryOpportunities(category);
  const mergedOpportunities = unique([...audit.recommendations.opportunities, ...defaultCategoryServices]).slice(0, 6);
  const suggested = audit.recommendations.suggested_services.filter((service) => (SERVICE_CATALOG as readonly string[]).includes(service));
  const primaryService = serviceForCategory(category);
  const services = unique([primaryService, ...suggested, ...(ecommerceSensitive ? ['WooCommerce Store Development'] : [])]).slice(0, 5);

  const reasoning =
    category === 'LOW_PRIORITY'
      ? `${lead.business_name}'s site scores ${overall}/100 with a healthy technical and content baseline. The gap to a compelling offer is small, so the opportunity score is ${clampScore(score)} and the lead should be nurtured rather than pushed.`
      : category === 'PERFORMANCE_IMPROVEMENT'
        ? `${lead.business_name}'s site scores ${overall}/100 overall, but measured mobile performance is ${performance}/100. Speed optimisation is the most credible opening, with ${primaryService} as the lead service.`
        : category === 'ECOMMERCE_OPPORTUNITY'
          ? `${lead.business_name}'s site scores ${overall}/100 and shows e-commerce intent that the current storefront path does not fully serve (e-commerce readiness ${ecommerce}/100). The strongest proposal is a ${primaryService} project.`
          : category === 'NEW_WEBSITE_OPPORTUNITY'
            ? `${lead.business_name}'s listed website is not delivering a working, secure page (overall score ${overall}/100${audit.findings.https_enabled === false ? ', HTTPS failing' : ''}). A rebuild is the headline opportunity, with ${primaryService} as the lead service.`
            : `${lead.business_name}'s site scores ${overall}/100 (design & conversion ${design}/100, mobile ${mobile}/100). The evidence supports a redesign conversation led by ${primaryService}.`;

  return {
    score: clampScore(score),
    category,
    confidence,
    evidence: evidence.slice(0, 12),
    opportunities: mergedOpportunities,
    recommended_services: services.length ? services : [primaryService],
    reasoning,
  };
}

function buildAiPrompt(lead: Lead, audit: Audit | null, baseline: DeterministicQualification): string {
  const facts = {
    lead: {
      business_name: lead.business_name,
      industry: lead.industry,
      city: lead.city,
      country: lead.country,
      website_listed: Boolean(lead.website),
      website: lead.website,
      notes: lead.notes ? lead.notes.slice(0, 600) : '',
    },
    audit: audit
      ? {
          audit_date: audit.created_at.slice(0, 10),
          fetch_ok: audit.findings.fetch_ok,
          fetch_error: audit.findings.fetch_error,
          overall_score: audit.findings.overall_score,
          grade: audit.findings.grade,
          categories: audit.findings.categories.map((category) => ({ key: category.key, score: category.score })),
          pagespeed: audit.findings.pagespeed,
          critical_findings: audit.recommendations.critical_findings,
          priorities: audit.recommendations.priorities,
          suggested_services: audit.recommendations.suggested_services,
        }
      : null,
    deterministic_baseline: baseline,
  };
  return [
    'You are a senior web-agency qualification analyst. Evaluate this prospect using ONLY the supplied facts.',
    'Never invent metrics, technologies, revenue, traffic, or business details that are not in the facts.',
    'Choose the single best opportunity category and a 0-100 opportunity score (higher = stronger fit for the agency).',
    'The allowed categories are: REDESIGN_REQUIRED, NEW_WEBSITE_OPPORTUNITY, ECOMMERCE_OPPORTUNITY, PERFORMANCE_IMPROVEMENT, LOW_PRIORITY.',
    'Allowed services are limited to: ' + SERVICE_CATALOG.join(', ') + '.',
    'Respond with a single JSON object with keys: score (integer 0-100), category (one allowed category), confidence ("high"|"medium"|"low"), reasoning (2-4 sentences), evidence (array of 3-8 short strings, each grounded in the facts), opportunities (array of 2-5 strings), recommended_services (array of 1-5 allowed services).',
    '',
    'FACTS:',
    JSON.stringify(facts),
  ].join('\n');
}

const VALID_CATEGORIES = ['REDESIGN_REQUIRED', 'NEW_WEBSITE_OPPORTUNITY', 'ECOMMERCE_OPPORTUNITY', 'PERFORMANCE_IMPROVEMENT', 'LOW_PRIORITY'];
const VALID_CONFIDENCE = ['high', 'medium', 'low'];

function baselineResult(baseline: DeterministicQualification, scoredAt: string): QualificationResult {
  return {
    ...baseline,
    provider: 'deterministic',
    model: null,
    scored_at: scoredAt,
    baseline_score: baseline.score,
    adjustments: [],
  };
}

/**
 * Auto qualification: deterministic baseline, optionally refined by the configured AI provider.
 * The AI result is validated and its score is clamped to ±15 of the deterministic baseline.
 * Any AI failure falls back to the deterministic result with an explanatory adjustment entry.
 */
export async function autoQualifyLead(
  repo: CrmRepository,
  lead: Lead,
  audit: Audit | null,
  actor: string,
): Promise<QualificationResult> {
  const baseline = computeDeterministicQualification(lead, audit);
  const scoredAt = nowIso();
  const fallback = baselineResult(baseline, scoredAt);

  if (!isAiAvailable()) return fallback;

  const ai = await callAiJson({
    system: 'You return strict JSON only. You never fabricate facts about a business or its website.',
    user: buildAiPrompt(lead, audit, baseline),
    maxTokens: 1100,
    temperature: 0.2,
  });

  if (!ai.ok) {
    return {
      ...fallback,
      adjustments: [
        {
          date: scoredAt,
          from: baseline.score,
          to: baseline.score,
          by: 'ai-fallback',
          reason: `AI refinement was unavailable (${ai.reason}); the deterministic assessment was kept.`,
        },
      ],
    };
  }

  const data = ai.data;
  const rawScore = typeof data.score === 'number' ? data.score : typeof data.score === 'string' ? Number(data.score) : NaN;
  const category = typeof data.category === 'string' && VALID_CATEGORIES.includes(data.category) ? (data.category as OpportunityCategory) : null;
  const confidence = typeof data.confidence === 'string' && VALID_CONFIDENCE.includes(data.confidence) ? (data.confidence as QualificationResult['confidence']) : baseline.confidence;

  if (!Number.isFinite(rawScore) || !category) {
    return {
      ...fallback,
      adjustments: [
        {
          date: scoredAt,
          from: baseline.score,
          to: baseline.score,
          by: 'ai-fallback',
          reason: 'The AI response did not contain a valid score and category; the deterministic assessment was kept.',
        },
      ],
    };
  }

  const minScore = Math.max(0, baseline.score - 15);
  const maxScore = Math.min(100, baseline.score + 15);
  const clamped = Math.min(maxScore, Math.max(minScore, Math.round(rawScore)));
  const evidence = Array.isArray(data.evidence)
    ? data.evidence.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim().slice(0, 300)).slice(0, 8)
    : [];
  const opportunities = Array.isArray(data.opportunities)
    ? data.opportunities.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim().slice(0, 300)).slice(0, 5)
    : [];
  const reasoning = typeof data.reasoning === 'string' && data.reasoning.trim() ? data.reasoning.trim().slice(0, 1500) : baseline.reasoning;
  // Always retain the deterministic evidence so the AI cannot hide observed facts.
  const mergedEvidence = unique([...baseline.evidence, ...evidence]).slice(0, 14);
  const mergedOpportunities = unique([...baseline.opportunities, ...opportunities]).slice(0, 7);

  const adjustments: QualificationAdjustment[] = [];
  if (clamped !== Math.round(rawScore)) {
    adjustments.push({
      date: scoredAt,
      from: Math.round(rawScore),
      to: clamped,
      by: 'system-limit',
      reason: `AI score ${Math.round(rawScore)} was limited to within 15 points of the deterministic baseline (${baseline.score}).`,
    });
  }

  return {
    score: clamped,
    category,
    confidence,
    evidence: mergedEvidence,
    opportunities: mergedOpportunities,
    recommended_services: validServices(data.recommended_services, baseline.recommended_services),
    reasoning,
    provider: 'ai',
    model: ai.model,
    scored_at: scoredAt,
    baseline_score: baseline.score,
    adjustments,
  };
}

export function categoryFromManualScore(score: number, fallback: OpportunityCategory | null): OpportunityCategory {
  if (fallback) return fallback;
  if (score >= 70) return 'REDESIGN_REQUIRED';
  if (score >= 50) return 'PERFORMANCE_IMPROVEMENT';
  return 'LOW_PRIORITY';
}

export interface QualifyOutcome {
  lead: Lead;
  qualification: QualificationResult;
}

/** Shared persistence for auto and manual qualification. */
export async function applyQualification(
  repo: CrmRepository,
  lead: Lead,
  qualification: QualificationResult,
  actor: string,
  description: string,
): Promise<QualifyOutcome> {
  const patch: Partial<Lead> = {
    qualification,
    opportunity_category: qualification.category,
    priority: priorityFromScore(qualification.score),
  };
  if (lead.status === 'New') patch.status = 'Qualified';
  const updated = await repo.updateLead(lead.lead_id, patch, { expected: { updated_at: lead.updated_at } });
  await logActivity(repo, {
    lead_id: lead.lead_id,
    activity_type: 'qualification_updated',
    description,
    created_by: actor,
  });
  return { lead: updated, qualification };
}

export async function qualifyLead(repo: CrmRepository, input: QualifyInput, actor: string): Promise<QualifyOutcome> {
  const lead = await repo.getLead(input.lead_id);
  if (!lead) throw unprocessable('The selected lead no longer exists.', 'LEAD_NOT_FOUND');
  const scoredAt = nowIso();

  if (input.mode === 'manual') {
    const category = input.category ?? lead.opportunity_category ?? categoryFromManualScore(input.score, null);
    const existingAdjustments = lead.qualification?.adjustments ?? [];
    const previousScore = lead.qualification?.score ?? lead.qualification?.baseline_score ?? null;
    const previousCategory = lead.qualification?.category ?? null;
    const adjustment: QualificationAdjustment = {
      date: scoredAt,
      from: previousScore ?? input.score,
      to: input.score,
      by: actor,
      reason: input.reason,
    };
    const evidence = [...(lead.qualification?.evidence ?? [])];
    evidence.push(`Manual score set to ${input.score} by ${actor}: ${input.reason}`);
    if (previousCategory === null) evidence.push('This is the first qualification for the lead, set manually.');
    const qualification: QualificationResult = {
      score: input.score,
      category,
      confidence: 'high',
      evidence: evidence.slice(-14),
      opportunities: lead.qualification?.opportunities?.length
        ? lead.qualification.opportunities
        : categoryOpportunities(category),
      recommended_services: lead.qualification?.recommended_services?.length
        ? lead.qualification.recommended_services
        : [serviceForCategory(category)],
      reasoning: lead.qualification?.reasoning
        ? `${lead.qualification.reasoning} Manual override: ${input.reason}`
        : `Manually scored ${input.score}/100 by ${actor}: ${input.reason}`,
      provider: 'deterministic',
      model: null,
      scored_at: scoredAt,
      baseline_score: lead.qualification?.baseline_score ?? previousScore ?? undefined,
      adjustments: [...existingAdjustments, adjustment].slice(-25),
    };
    return applyQualification(
      repo,
      lead,
      qualification,
      actor,
      `Lead qualified manually: score ${previousScore ?? '—'} → ${input.score}, category ${CATEGORY_LABELS[category]}. Reason: ${input.reason}`,
    );
  }

  const audit = await resolveAuditForLead(repo, lead, input.audit_id);
  const qualification = await autoQualifyLead(repo, lead, audit, actor);
  const method = qualification.provider === 'ai' ? `AI (${qualification.model})` : 'deterministic analysis';
  const auditNote = audit ? ` using audit ${audit.audit_id} (${audit.overall_score ?? 'n/a'}/100)` : ' with no audit on file';
  return applyQualification(
    repo,
    lead,
    qualification,
    actor,
    `Lead auto-qualified via ${method}${auditNote}: score ${qualification.score}/100, category ${CATEGORY_LABELS[qualification.category]}, priority ${priorityFromScore(qualification.score)}.`,
  );
}
