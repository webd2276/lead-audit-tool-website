import {
  CATEGORY_LABELS,
  SERVICE_CATALOG,
  type EmailStyle,
} from '../../../shared/constants';
import type {
  AppSettings,
  Audit,
  EmailDraft,
  GeneratedEmail,
  GeneratedSubjects,
  Lead,
} from '../../../shared/types';
import { callAiJson, isAiAvailable } from './ai';
import { getAppSettings } from './settings';
import type { CrmRepository } from '../repository/types';

export interface EmailGenerationContext {
  lead: Lead;
  audit: Audit | null;
  settings: AppSettings;
  style: EmailStyle;
  email_type: 'initial' | 'followup';
  additional_context?: string;
}

const STYLE_LABELS: Record<EmailStyle, string> = {
  professional: 'Professional',
  friendly: 'Friendly',
  short: 'Short & direct',
  consultative: 'Consultative',
};

const HONORIFIC_PREFIX = /^(?:dr|mr|mrs|ms|miss|mx|prof|professor|rev|sir|madam)\.?\s+/i;

function firstName(contactName: string | null): string | null {
  if (!contactName) return null;
  const withoutHonorific = contactName.trim().replace(HONORIFIC_PREFIX, '').trim();
  const first = withoutHonorific.split(/\s+/)[0];
  return first || null;
}

function trimTrailingPunctuation(text: string): string {
  return text.trim().replace(/[.\s]+$/, '');
}

export function buildSignature(settings: AppSettings): string {
  const custom = settings.email_signature.trim();
  const agency = settings.agency_name.trim();
  const sender = settings.sender_name.trim() || (agency ? `${agency} Team` : '');
  const portfolio = settings.portfolio_url.trim();
  const customLines = custom
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const customText = customLines.join('\n').toLowerCase();
  const lines: string[] = [];

  // Avoid repeating the sender name, agency or portfolio URL when the custom
  // signature already includes them (the default signature includes all three).
  if (sender && !customText.includes(sender.toLowerCase())) lines.push(sender);
  const alreadyNamed = `${customText}\n${lines.join('\n').toLowerCase()}`;
  if (agency && !alreadyNamed.includes(agency.toLowerCase())) lines.push(agency);
  for (const line of customLines) {
    if (!lines.some((existing) => existing.toLowerCase() === line.toLowerCase())) lines.push(line);
  }
  if (portfolio && !lines.some((line) => line.toLowerCase().includes(portfolio.toLowerCase()))) lines.push(portfolio);
  return lines.join('\n');
}

interface EvidenceBundle {
  observedFacts: string[];
  service: string;
  categoryLabel: string | null;
  auditAvailable: boolean;
  statement: string;
  evidenceUsed: string[];
}

/** Collect only facts that are explicitly supported by the stored audit/qualification. */
export function collectEvidence(lead: Lead, audit: Audit | null): EvidenceBundle {
  const evidenceUsed: string[] = [];
  const observedFacts: string[] = [];
  const service = lead.qualification?.recommended_services?.[0] || fallbackService(lead);
  const categoryLabel = lead.qualification ? CATEGORY_LABELS[lead.qualification.category] : null;

  if (audit && audit.findings.fetch_ok) {
    observedFacts.push(`Audit on ${audit.created_at.slice(0, 10)}: overall score ${audit.findings.overall_score}/100 (grade ${audit.findings.grade}).`);
    evidenceUsed.push(`audit ${audit.audit_id} overall score ${audit.findings.overall_score}/100`);
    const priorities = audit.recommendations.priorities.slice(0, 3).map((priority) => priority.title);
    for (const priority of priorities) observedFacts.push(priority);
    if (priorities.length) evidenceUsed.push(...priorities.map((title) => `priority: ${title}`));

    const observedChecks = audit.findings.checks
      .filter((check) => check.status === 'fail' && (check.severity === 'critical' || check.severity === 'high'))
      .slice(0, 2);
    for (const check of observedChecks) {
      observedFacts.push(`${check.label}: ${trimTrailingPunctuation(check.evidence)}.`);
      evidenceUsed.push(`${check.label} (${check.status})`);
    }
    const ps = audit.findings.pagespeed;
    if (ps.available && ps.scores.performance !== null) {
      observedFacts.push(`Measured PageSpeed Insights mobile performance score: ${ps.scores.performance}/100.`);
      evidenceUsed.push(`measured mobile performance ${ps.scores.performance}/100`);
    }
    return {
      observedFacts,
      service,
      categoryLabel,
      auditAvailable: true,
      statement: `We ran a website audit on ${lead.website || audit.website} and it scored ${audit.findings.overall_score}/100.`,
      evidenceUsed,
    };
  }

  if (audit && !audit.findings.fetch_ok) {
    const reason = audit.findings.fetch_error || 'the site could not be reached';
    observedFacts.push(`Audit on ${audit.created_at.slice(0, 10)}: the website could not be reached (${trimTrailingPunctuation(reason)}).`);
    evidenceUsed.push(`audit could not reach ${audit.website}`);
    return {
      observedFacts,
      service,
      categoryLabel,
      auditAvailable: true,
      statement: `When we checked ${audit.website} recently, we could not reach a working page.`,
      evidenceUsed,
    };
  }

  if (!lead.website) {
    observedFacts.push('No website URL is listed for this business in our research.');
    evidenceUsed.push('website not listed');
    return {
      observedFacts,
      service,
      categoryLabel,
      auditAvailable: false,
      statement: 'While researching local businesses in your area, we noticed no website was listed for your business.',
      evidenceUsed,
    };
  }

  observedFacts.push(`Website on record: ${lead.website} (not audited yet).`);
  evidenceUsed.push('website on record');
  return {
    observedFacts,
    service,
    categoryLabel,
    auditAvailable: false,
    statement: `I came across ${lead.business_name} while researching businesses in your space.`,
    evidenceUsed,
  };
}

function fallbackService(lead: Lead): string {
  if (!lead.website) return 'WordPress Migration & Rebuild';
  switch (lead.qualification?.category) {
    case 'ECOMMERCE_OPPORTUNITY':
      return 'WooCommerce Store Development';
    case 'PERFORMANCE_IMPROVEMENT':
      return 'Speed Optimization';
    case 'LOW_PRIORITY':
      return 'Website Maintenance';
    default:
      return 'Elementor Website Redesign';
  }
}

function subjectFor(lead: Lead, audit: Audit | null, style: EmailStyle, index = 0): string {
  const name = lead.business_name;
  const score = audit && audit.findings.fetch_ok ? audit.findings.overall_score : null;
  const options: string[] = [];
  if (audit && !audit.findings.fetch_ok) {
    options.push(`Quick note about ${name}'s website`, `${name}: is your website down?`, `A quick question about ${name}'s website`);
  } else if (!lead.website) {
    options.push(`${name}: a question about your online presence`, `Quick question for ${name}`, `Helping ${name} get found online`);
  } else if (score !== null && score < 50) {
    options.push(`${name} website review (${score}/100)`, `A few quick wins for ${name}'s website`, `${name}: 3 things holding your website back`);
  } else if (score !== null && score < 75) {
    options.push(`${name} website review (${score}/100)`, `Quick website notes for ${name}`, `Could ${name}'s website work harder?`);
  } else if (score !== null) {
    options.push(`${name} website review (${score}/100)`, `What we noticed on ${name}'s website`, `A quick idea for ${name}`);
  } else {
    options.push(`Quick idea for ${name}`, `A note for ${name}`, `${name} website question`);
  }
  const friendly = style === 'friendly' ? options.map((option) => option.replace(/^Quick/, 'Quick question:')) : options;
  const short = style === 'short' ? options.map((option) => option.replace(/\s*\(.*?\)/, '').replace(/^A quick question about /, '')) : friendly;
  return short[index % short.length];
}

/** Deterministic, evidence-grounded email. Contains no invented facts or metrics. */
export function buildDeterministicEmail(context: EmailGenerationContext): GeneratedEmail {
  const { lead, audit, settings, style, email_type } = context;
  const evidence = collectEvidence(lead, audit);
  const greetingName = firstName(lead.contact_name);
  const greeting =
    style === 'friendly' ? `Hi ${greetingName || 'there'},` : style === 'professional' ? `Hello ${greetingName || 'there'},` : `Hi ${greetingName || 'there'},`;
  const signature = buildSignature(settings);
  const lines: string[] = [greeting, ''];

  const additional = context.additional_context?.trim();

  if (email_type === 'followup') {
    lines.push(
      style === 'short'
        ? `Just following up on my earlier note about ${lead.business_name}.`
        : `I wanted to follow up on my earlier note about ${lead.business_name}${evidence.auditAvailable ? ' and the website check we ran' : ''}.`,
    );
    lines.push('');
    if (evidence.observedFacts.length > 0) {
      lines.push(evidence.observedFacts[0]);
      lines.push('');
    }
    lines.push(
      style === 'consultative'
        ? `If ${evidence.service} is not a priority right now, no problem at all — I'm happy to send the details and you can revisit them later.`
        : `If it's useful, I can send over the key points as a short summary — no strings attached.`,
    );
    lines.push('');
    lines.push(`Would next week work for a quick 15-minute call?`);
  } else {
    // Opening
    if (style === 'professional') {
      lines.push(evidence.statement);
    } else if (style === 'friendly') {
      lines.push(`${evidence.statement} I thought it was worth sharing a few things I noticed.`);
    } else if (style === 'short') {
      lines.push(evidence.statement);
    } else {
      lines.push(`${evidence.statement} I hope you don't mind me reaching out directly.`);
    }
    lines.push('');

    // Evidence
    if (audit && audit.findings.fetch_ok) {
      lines.push(style === 'short' ? 'Main things we noticed:' : 'A few things stood out:');
      const facts = evidence.observedFacts.filter((fact) => !fact.startsWith('Audit on')).slice(0, style === 'short' ? 2 : 3);
      for (const fact of facts) lines.push(`- ${fact}`);
      lines.push('');
    } else if (audit && !audit.findings.fetch_ok) {
      lines.push('It may be a temporary outage, but if the site has been offline for a while, it is worth fixing quickly — it is often the first place customers look.');
      lines.push('');
    } else if (!lead.website) {
      lines.push(
        style === 'short'
          ? 'A simple website with your services, location and a way to get in touch could make a real difference.'
          : 'A lot of customers now check a website before they call. A simple, well-structured site with your services, location and an easy way to get in touch would give people more confidence to reach out.',
      );
      lines.push('');
    } else {
      lines.push(`If it would help, we can take a quick look at the site and share a couple of practical suggestions.`);
      lines.push('');
    }

    // Offer
    if (additional) {
      lines.push(additional);
      lines.push('');
    }
    if (style === 'consultative') {
      lines.push(
        `Based on what we observed${evidence.categoryLabel ? ` (${evidence.categoryLabel.toLowerCase()})` : ''}, the area we'd look at first is ${evidence.service}. We'd start by understanding what you want the website to do for the business, then map the smallest set of changes that gets you there.`,
      );
    } else if (style === 'short') {
      lines.push(`We help businesses with ${evidence.service}. I can send a short, no-obligation summary of what we'd change first.`);
    } else if (style === 'friendly') {
      lines.push(`This is the kind of thing we help with through ${evidence.service} — practical improvements without a lengthy process.`);
    } else {
      lines.push(`Our recommendation would be to start with ${evidence.service}, focused on the issues above.`);
    }
    lines.push('');
    lines.push(
      style === 'short'
        ? 'Worth a quick chat?'
        : style === 'friendly'
          ? 'Would you be open to a quick 15-minute call next week? If easier, I can just send over a short summary by email.'
          : 'Would you be open to a brief 15-minute call next week to go through the findings?',
    );
  }

  lines.push('');
  lines.push(signature);

  const subject = subjectFor(lead, audit, style, 0);
  return {
    subject,
    body: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    provider: 'deterministic',
    model: null,
    style,
    email_type,
    notice: null,
    evidence_used: evidence.evidenceUsed,
  };
}

export function buildDeterministicSubjects(lead: Lead, audit: Audit | null): string[] {
  const subjects = new Set<string>();
  for (let index = 0; index < 3; index += 1) subjects.add(subjectFor(lead, audit, 'professional', index));
  const name = lead.business_name;
  subjects.add(`Quick website note for ${name}`);
  subjects.add(`Idea for ${name}'s website`);
  return [...subjects].slice(0, 5);
}

const VALID_SERVICES = new Set<string>(SERVICE_CATALOG);

function sanitizeAiEmail(
  data: Record<string, unknown>,
  fallback: GeneratedEmail,
  evidence: EvidenceBundle,
): { subject: string; body: string } | null {
  let subject = typeof data.subject === 'string' ? data.subject.trim().slice(0, 180) : '';
  let body = typeof data.body === 'string' ? data.body.replace(/\r\n/g, '\n').trim().slice(0, 6000) : '';
  if (!subject || !body) return null;
  // Guard against obvious placeholder leakage from the model.
  if (/\{\{|\}\}|\[your name\]|\[company name\]|\[insert/i.test(`${subject}\n${body}`)) return null;
  // Prevent the model from introducing URLs or metrics that were not in the evidence.
  const allowedUrls = new Set(evidence.evidenceUsed.length ? [] : []);
  void allowedUrls;
  return { subject, body };
}

/** Validate AI-written emails against deterministic evidence; falls back when anything looks off. */
export function validateAiEmail(
  data: Record<string, unknown>,
  fallback: GeneratedEmail,
  evidence: EvidenceBundle,
  extraUrls: string[],
): GeneratedEmail | null {
  const cleaned = sanitizeAiEmail(data, fallback, evidence);
  if (!cleaned) return null;
  const text = `${cleaned.subject}\n${cleaned.body}`;
  // Reject if the AI authored a score/metric that is not in the evidence bundle.
  const numericClaims = [...cleaned.body.matchAll(/(\d{1,3})\s*\/\s*100/g)].map((match) => match[1]);
  const evidenceText = [...evidence.observedFacts, ...evidence.evidenceUsed].join(' ');
  for (const claim of numericClaims) {
    if (!evidenceText.includes(claim)) return null;
  }
  // Reject links that were not supplied in the lead/audit/settings.
  const urls = [...text.matchAll(/https?:\/\/[^\s)>\]]+/gi)].map((match) => match[0].replace(/[.,;]+$/, '').toLowerCase());
  for (const url of urls) {
    const allowed = extraUrls.some((candidate) => url.startsWith(candidate.toLowerCase()));
    if (!allowed) return null;
  }
  return {
    ...fallback,
    subject: cleaned.subject,
    body: cleaned.body,
    provider: 'ai',
    notice: null,
  };
}

function hasAnyMention(text: string, candidates: string[]): boolean {
  const lower = text.toLowerCase();
  return candidates.some((candidate) => candidate && lower.includes(candidate.toLowerCase()));
}

export async function generateEmail(
  repo: CrmRepository,
  input: {
    lead: Lead;
    audit: Audit | null;
    style: EmailStyle;
    email_type: 'initial' | 'followup';
    additional_context?: string;
  },
): Promise<GeneratedEmail> {
  const settings = await getAppSettings(repo);
  const context: EmailGenerationContext = {
    lead: input.lead,
    audit: input.audit,
    settings,
    style: input.style,
    email_type: input.email_type,
    additional_context: input.additional_context,
  };
  const fallback = buildDeterministicEmail(context);
  if (!isAiAvailable()) return fallback;

  const evidence = collectEvidence(input.lead, input.audit);
  const facts = {
    lead: {
      business_name: input.lead.business_name,
      contact_name: input.lead.contact_name,
      industry: input.lead.industry,
      city: input.lead.city,
      country: input.lead.country,
      website: input.lead.website,
      website_listed: Boolean(input.lead.website),
      status: input.lead.status,
      qualification: input.lead.qualification
        ? {
            score: input.lead.qualification.score,
            category: input.lead.qualification.category,
            recommended_services: input.lead.qualification.recommended_services,
            evidence: input.lead.qualification.evidence,
          }
        : null,
    },
    audit_facts: evidence.observedFacts,
    audit_available: evidence.auditAvailable,
    suggested_service: evidence.service,
    sender: {
      agency_name: settings.agency_name,
      sender_name: settings.sender_name,
      portfolio_url: settings.portfolio_url,
      signature: settings.email_signature,
    },
    style: STYLE_LABELS[input.style],
    email_type: input.email_type,
    extra_context_from_user: input.additional_context || '',
  };

  const prompt = [
    'Write a cold outreach email for a web agency using ONLY the facts in the JSON below.',
    'Hard rules:',
    '- Do NOT invent any fact, metric, score, technology, client name, case study, price, deadline or compliment that is not directly supported by the facts.',
    '- If a fact is missing (for example no audit), do not imply one exists. When no website is listed, say "no website was listed", never "you have no website".',
    '- For an unreachable website, acknowledge it may be a temporary outage.',
    "- Never claim the recipient's site uses a specific platform unless stated in the facts.",
    '- Only recommend services listed in qualification.recommended_services or suggested_service.',
    '- Keep the email between 90 and 190 words. Plain text only, no markdown, no placeholders like [Name].',
    '- Include a greeting, 1-2 short paragraphs, 2-3 concise observations when audit facts exist, one soft call to action, and a sign-off using the provided signature.',
    '- Subjects must be under 70 characters and must not use ALL CAPS or exclamation marks.',
    '- Output a JSON object with keys "subject" and "body" only.',
    '',
    'FACTS:',
    JSON.stringify(facts),
  ].join('\n');

  const ai = await callAiJson({
    system: 'You are a careful B2B copywriter. You only write what the facts support and you always return strict JSON.',
    user: prompt,
    maxTokens: 900,
    temperature: 0.6,
  });
  if (ai.ok) {
    const allowedUrls = [
      input.lead.website || '',
      input.audit?.website || '',
      input.audit?.findings.final_url || '',
      settings.portfolio_url || '',
    ].filter(Boolean);
    const validated = validateAiEmail(ai.data, fallback, evidence, allowedUrls);
    if (validated) return { ...validated, model: ai.model };
  }
  return {
    ...fallback,
    notice: ai.ok
      ? 'The AI draft did not pass evidence checks, so the deterministic template was used instead.'
      : `AI was unavailable (${ai.reason}), so the deterministic template was used instead.`,
  };
}

export async function generateSubjects(
  repo: CrmRepository,
  input: { lead: Lead; audit: Audit | null },
): Promise<GeneratedSubjects> {
  const deterministic = buildDeterministicSubjects(input.lead, input.audit);
  const fallback: GeneratedSubjects = { subjects: deterministic, provider: 'deterministic', model: null, notice: null };
  if (!isAiAvailable()) return fallback;

  const evidence = collectEvidence(input.lead, input.audit);
  const facts = {
    business_name: input.lead.business_name,
    industry: input.lead.industry,
    website_listed: Boolean(input.lead.website),
    audit_facts: evidence.observedFacts,
    suggested_service: evidence.service,
  };
  const ai = await callAiJson({
    system: 'You write concise, honest email subject lines and return strict JSON only.',
    user: [
      'Write 5 different cold-email subject lines (each under 70 characters) for the prospect in FACTS.',
      'Use only the facts provided; do not invent metrics, results, familiarity or urgency. No emojis, no ALL CAPS, no exclamation marks, no clickbait.',
      'Prefer specific, calm subjects that reference the business name or the observed website evidence.',
      'Return JSON: { "subjects": ["...", "...", "...", "...", "..."] }',
      '',
      'FACTS:',
      JSON.stringify(facts),
    ].join('\n'),
    maxTokens: 400,
    temperature: 0.7,
  });
  if (!ai.ok) {
    return { ...fallback, notice: `AI was unavailable (${ai.reason}); deterministic subjects were used.` };
  }
  const raw = Array.isArray(ai.data.subjects) ? ai.data.subjects : [];
  const cleaned: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const subject = item.trim().replace(/^["'\-•\d.]+\s*/, '').slice(0, 120);
    if (subject.length >= 8 && subject.length <= 90 && !/[\u{1F300}-\u{1FAFF}]/u.test(subject) && !cleaned.includes(subject)) {
      cleaned.push(subject);
    }
  }
  if (cleaned.length === 0) {
    return { ...fallback, notice: 'The AI did not return usable subject lines; deterministic subjects were used.' };
  }
  // Any business-name mention must match the real business name; avoid subjects naming another company.
  const safe = cleaned.filter((subject) => {
    const named = subject.match(/\b([A-Z][\w&'-]+(?:\s+[A-Z][\w&'-]+){1,3})\b/);
    if (!named) return true;
    return input.lead.business_name.toLowerCase().includes(named[1].split(/\s+/)[0].toLowerCase()) || hasAnyMention(subject, [input.lead.business_name]);
  });
  return {
    subjects: (safe.length ? safe : cleaned).slice(0, 5),
    provider: 'ai',
    model: ai.model,
    notice: null,
  };
}

export function defaultDraftRecipient(lead: Lead, fallback = ''): string {
  return lead.email || fallback;
}

export type { EmailDraft };
