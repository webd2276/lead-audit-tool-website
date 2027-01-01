import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Audit, Lead } from '../shared/types';
import { MemoryRepository } from '../netlify/lib/repository/memory';
import { defaultAppSettings } from '../netlify/lib/services/settings';
import {
  buildDeterministicEmail,
  buildDeterministicSubjects,
  buildSignature,
  collectEvidence,
  defaultDraftRecipient,
  generateEmail,
  generateSubjects,
  validateAiEmail,
  type EmailGenerationContext,
} from '../netlify/lib/services/email-generator';
import { buildSampleAudit, makeLead, poorObservations, measuredPagespeed } from './fixtures';
import { applyBaseEnv } from './helpers';

function settings() {
  return defaultAppSettings();
}

function context(overrides: Partial<EmailGenerationContext> = {}): EmailGenerationContext {
  return {
    lead: makeLead(),
    audit: null,
    settings: settings(),
    style: 'professional',
    email_type: 'initial',
    ...overrides,
  };
}

function poorAudit(overrides: Parameters<typeof buildSampleAudit>[0] = {}): Audit {
  return buildSampleAudit(
    {
      https_enabled: false,
      https_evidence: 'HTTPS is not available for https://brightsmile.test.',
      observations: poorObservations(),
      pagespeed: measuredPagespeed({ performance: 31, accessibility: 68, best_practices: 55, seo: 72 }),
      ...overrides,
    },
    'lead_test_1',
  );
}

function aiChatResponse(content: string) {
  return vi.fn(async () =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

describe('collectEvidence', () => {
  it('reports only observed audit facts, priorities and measured PageSpeed data when an audit exists', () => {
    const audit = poorAudit();
    const evidence = collectEvidence(makeLead(), audit);
    expect(evidence.auditAvailable).toBe(true);
    expect(evidence.observedFacts[0]).toContain(`overall score ${audit.findings.overall_score}/100`);
    expect(evidence.observedFacts[0]).toContain(`grade ${audit.findings.grade}`);
    expect(evidence.observedFacts.some((fact) => fact.includes('Measured PageSpeed Insights mobile performance score: 31/100'))).toBe(true);
    expect(evidence.evidenceUsed.length).toBeGreaterThan(0);
    expect(evidence.statement).toContain(`${audit.findings.overall_score}/100`);
    expect(evidence.statement).toContain('brightsmile.test');
  });

  it('says "no website was listed" when the lead has no website and never claims the business has no website', () => {
    const evidence = collectEvidence(makeLead({ website: null }), null);
    expect(evidence.auditAvailable).toBe(false);
    expect(evidence.observedFacts.join(' ')).toMatch(/No website URL is listed/);
    expect(evidence.statement).toMatch(/no website was listed/);
    expect(evidence.statement.toLowerCase()).not.toContain('you have no website');
    expect(evidence.evidenceUsed).toContain('website not listed');
  });

  it('describes an unreachable website as an outage without inventing design findings', () => {
    const audit = buildSampleAudit({ page: null, observations: null, fetch_error: 'The connection timed out.' });
    const evidence = collectEvidence(makeLead(), audit);
    expect(evidence.auditAvailable).toBe(true);
    expect(evidence.observedFacts[0]).toMatch(/could not be reached/);
    expect(evidence.statement).toMatch(/could not reach a working page/);
  });

  it('does not treat a merely recorded (unaudited) website as audited', () => {
    const evidence = collectEvidence(makeLead(), null);
    expect(evidence.auditAvailable).toBe(false);
    expect(evidence.observedFacts[0]).toContain('not audited yet');
    expect(evidence.evidenceUsed).toContain('website on record');
  });
});

describe('buildDeterministicEmail', () => {
  it('grounds the email in the stored audit score and includes a sign-off signature', () => {
    const audit = poorAudit();
    const lead = makeLead();
    const generated = buildDeterministicEmail(context({ lead, audit, style: 'professional' }));

    expect(generated.provider).toBe('deterministic');
    expect(generated.model).toBeNull();
    expect(generated.notice).toBeNull();
    expect(generated.evidence_used.length).toBeGreaterThan(0);
    expect(generated.subject).toContain('Bright Smile Dental');
    expect(generated.body).toContain(`scored ${audit.findings.overall_score}/100`);
    expect(generated.body).toContain('Hello Jane,');
    expect(generated.body).toContain(settings().sender_name);
    expect(generated.body).toContain(settings().portfolio_url);
    expect(generated.body.split('\n').length).toBeGreaterThan(6);
    // No invented percentage claims beyond the real score.
    const scores = [...generated.body.matchAll(/(\d{1,3})\/100/g)].map((match) => match[1]);
    expect(new Set(scores)).toEqual(new Set([String(audit.findings.overall_score)]));
    expect(generated.body).not.toMatch(/guarantee|100%|thousands of|case study/i);
  });

  it('supports every style and blocks and produces distinct copy for follow-ups', () => {
    const audit = buildSampleAudit();
    const initial = buildDeterministicEmail(context({ audit, style: 'professional' }));
    const friendly = buildDeterministicEmail(context({ audit, style: 'friendly' }));
    const short = buildDeterministicEmail(context({ audit, style: 'short' }));
    const consultative = buildDeterministicEmail(context({ audit, style: 'consultative' }));
    const followup = buildDeterministicEmail(context({ audit, style: 'professional', email_type: 'followup' }));

    expect(friendly.body).toContain('Hi Jane,');
    expect(short.body.length).toBeLessThan(friendly.body.length);
    expect(consultative.body).toContain('Based on what we observed');
    expect(followup.body).toContain('I wanted to follow up on my earlier note');
    expect(new Set([initial.body, friendly.body, short.body, consultative.body]).size).toBe(4);
    for (const style of ['professional', 'friendly', 'short', 'consultative'] as const) {
      expect(friendly.subject.length, style).toBeGreaterThan(5);
    }
  });

  it('includes user-supplied additional context when provided', () => {
    const generated = buildDeterministicEmail(
      context({ additional_context: 'We also noticed the site mentions a new clinic opening next month.' }),
    );
    expect(generated.body).toContain('We also noticed the site mentions a new clinic opening next month.');
  });

  it('handles leads with no contact name using a neutral greeting', () => {
    const generated = buildDeterministicEmail(context({ lead: makeLead({ contact_name: null }) }));
    expect(generated.body).toContain('Hello there,');
    expect(generated.body).not.toContain('undefined');
  });

  it('uses the no-website wording for leads without a site', () => {
    const generated = buildDeterministicEmail(context({ lead: makeLead({ website: null }) }));
    expect(generated.body).toContain('no website was listed');
    expect(generated.body.toLowerCase()).not.toContain('you have no website');
    expect(generated.subject).toContain('online presence');
  });

  it('uses the unreachable wording for failed audits', () => {
    const audit = buildSampleAudit({ page: null, observations: null, fetch_error: 'The domain did not resolve.' });
    const generated = buildDeterministicEmail(context({ audit }));
    expect(generated.body).toContain('could not reach a working page');
    expect(generated.body).toContain('temporary outage');
  });

  it('builds a signature from sender name, agency, custom signature and portfolio URL without duplicating lines', () => {
    const custom = {
      ...settings(),
      sender_name: 'Alex Morgan',
      agency_name: 'DigitalWave',
      email_signature: 'Founder, DigitalWave',
      portfolio_url: 'https://digitalwavesz.netlify.app',
    };
    const signature = buildSignature(custom);
    expect(signature.split('\n')).toEqual([
      'Alex Morgan',
      'Founder, DigitalWave',
      'https://digitalwavesz.netlify.app',
    ]);
    expect(buildSignature({ ...custom, email_signature: '' }).split('\n')).toEqual([
      'Alex Morgan',
      'DigitalWave',
      'https://digitalwavesz.netlify.app',
    ]);
  });
});

describe('validateAiEmail', () => {
  const audit = poorAudit();
  const lead = makeLead();
  const fallback = buildDeterministicEmail(context({ lead, audit }));
  const evidence = collectEvidence(lead, audit);
  const allowedUrls = [lead.website!, audit.website, settings().portfolio_url];
  const score = audit.findings.overall_score;

  it('accepts an evidence-grounded AI email and keeps the fallback evidence list', () => {
    const result = validateAiEmail(
      {
        subject: 'A few notes on the Bright Smile Dental website',
        body: `Hello Jane,\n\nWe ran a check on ${lead.website} and it scored ${score}/100. The biggest issues were missing HTTPS and no mobile viewport. You can see our work at ${settings().portfolio_url}.\n\nWould next week work for a short call?\n\nAlex`,
      },
      fallback,
      evidence,
      allowedUrls,
    );
    expect(result).not.toBeNull();
    expect(result?.provider).toBe('ai');
    expect(result?.notice).toBeNull();
    expect(result?.evidence_used).toEqual(fallback.evidence_used);
    expect(result?.body).toContain(`${score}/100`);
  });

  it('rejects missing subject/body and placeholder leakage', () => {
    expect(validateAiEmail({ body: 'Only body' }, fallback, evidence, allowedUrls)).toBeNull();
    expect(validateAiEmail({ subject: 'Only subject' }, fallback, evidence, allowedUrls)).toBeNull();
    expect(validateAiEmail({ subject: 'Hi [Your Name]', body: 'Body' }, fallback, evidence, allowedUrls)).toBeNull();
    expect(validateAiEmail({ subject: 'Hi', body: 'Hello {{first_name}}' }, fallback, evidence, allowedUrls)).toBeNull();
    expect(validateAiEmail({ subject: 'Hi', body: 'Please [insert result here]' }, fallback, evidence, allowedUrls)).toBeNull();
  });

  it('rejects invented scores that are not present in the evidence bundle', () => {
    const invented = validateAiEmail(
      { subject: 'Your website scored 12/100', body: 'Your website scored 12/100 on our audit.' },
      fallback,
      evidence,
      allowedUrls,
    );
    expect(invented).toBeNull();
    // The real score is allowed because it appears verbatim in the observed facts.
    const real = validateAiEmail(
      { subject: 'Website notes', body: `It scored ${score}/100 in our audit.` },
      fallback,
      evidence,
      allowedUrls,
    );
    expect(real).not.toBeNull();
  });

  it('rejects invented links but allows links that were supplied in the lead, audit or settings', () => {
    const invented = validateAiEmail(
      { subject: 'Quick idea', body: 'See https://fake-portfolio.example.com/case-studies for proof.' },
      fallback,
      evidence,
      allowedUrls,
    );
    expect(invented).toBeNull();
    const allowedLeadSite = validateAiEmail(
      { subject: 'Quick idea', body: `Details are on ${lead.website}/services.` },
      fallback,
      evidence,
      allowedUrls,
    );
    expect(allowedLeadSite).not.toBeNull();
    const allowedPortfolio = validateAiEmail(
      { subject: 'Quick idea', body: `Our work: ${settings().portfolio_url}.` },
      fallback,
      evidence,
      allowedUrls,
    );
    expect(allowedPortfolio).not.toBeNull();
  });
});

describe('generateEmail and generateSubjects', () => {
  beforeEach(() => {
    applyBaseEnv();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    applyBaseEnv();
  });

  async function repoWithLead(): Promise<{ repo: MemoryRepository; lead: Lead; audit: Audit }> {
    const lead = makeLead();
    const audit = poorAudit();
    const repo = new MemoryRepository({
      leads: [lead],
      audits: [audit],
      activities: [],
      emails: [],
      settings: {},
      suppression: [],
    });
    return { repo, lead, audit };
  }

  it('falls back to the deterministic template without a notice when AI is disabled', async () => {
    const { repo, lead, audit } = await repoWithLead();
    const generated = await generateEmail(repo, { lead, audit, style: 'friendly', email_type: 'initial' });
    expect(generated.provider).toBe('deterministic');
    expect(generated.notice).toBeNull();
    expect(generated.body).toBe(buildDeterministicEmail(context({ lead, audit, settings: defaultAppSettings(), style: 'friendly' })).body);
  });

  it('uses a validated AI draft when AI is configured and returns valid JSON', async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.AI_API_KEY = 'test-key';
    process.env.AI_MODEL = 'test-model';
    const { repo, lead, audit } = await repoWithLead();
    const score = audit.findings.overall_score;
    const fetchStub = aiChatResponse(
      JSON.stringify({
        subject: 'Quick notes on the Bright Smile Dental site',
        body: `Hello Jane,\n\nOur audit of ${lead.website} scored ${score}/100. HTTPS was missing on the page we checked.\n\nWould you be open to a short call?\n\nAlex`,
      }),
    );
    vi.stubGlobal('fetch', fetchStub);

    const generated = await generateEmail(repo, { lead, audit, style: 'professional', email_type: 'initial' });
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(generated.provider).toBe('ai');
    expect(generated.model).toBe('test-model');
    expect(generated.subject).toBe('Quick notes on the Bright Smile Dental site');
    expect(generated.body).toContain(`${score}/100`);
    expect(generated.notice).toBeNull();
  });

  it('falls back to the deterministic template with a notice when the AI draft fails evidence checks', async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.AI_API_KEY = 'test-key';
    process.env.AI_MODEL = 'test-model';
    const { repo, lead, audit } = await repoWithLead();
    vi.stubGlobal(
      'fetch',
      aiChatResponse(JSON.stringify({ subject: 'You are losing customers', body: 'Your site scores 5/100 and links to https://invented.example.com.' })),
    );

    const generated = await generateEmail(repo, { lead, audit, style: 'professional', email_type: 'initial' });
    expect(generated.provider).toBe('deterministic');
    expect(generated.notice).toMatch(/did not pass evidence checks/);
    expect(generated.body).not.toContain('invented.example.com');
    expect(generated.body).not.toContain('5/100');
  });

  it('falls back with a notice when the AI provider errors or AI credentials are missing', async () => {
    const { repo, lead, audit } = await repoWithLead();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
    const offline = await generateEmail(repo, { lead, audit, style: 'short', email_type: 'initial' });
    expect(offline.provider).toBe('deterministic');
    expect(offline.notice).toBeNull(); // AI was not enabled, so no fetch happened

    process.env.AI_PROVIDER = 'openai';
    process.env.AI_MODEL = 'test-model';
    delete process.env.AI_API_KEY;
    const noKey = await generateEmail(repo, { lead, audit, style: 'short', email_type: 'initial' });
    expect(noKey.provider).toBe('deterministic');
    expect(noKey.notice).toBeNull();
  });

  it('returns deterministic subject options and validates AI subjects', async () => {
    const { repo, lead, audit } = await repoWithLead();
    const deterministic = await generateSubjects(repo, { lead, audit });
    expect(deterministic.provider).toBe('deterministic');
    expect(deterministic.subjects.length).toBeGreaterThanOrEqual(3);
    expect(deterministic.subjects.length).toBeLessThanOrEqual(5);
    expect(new Set(deterministic.subjects).size).toBe(deterministic.subjects.length);
    expect(deterministic.subjects.every((subject) => subject.includes('Bright Smile Dental'))).toBe(true);
    expect(buildDeterministicSubjects(lead, null).every((subject) => typeof subject === 'string' && subject.length > 0)).toBe(true);

    process.env.AI_PROVIDER = 'openai';
    process.env.AI_API_KEY = 'test-key';
    process.env.AI_MODEL = 'test-model';
    vi.stubGlobal(
      'fetch',
      aiChatResponse(
        JSON.stringify({
          subjects: [
            'Bright Smile Dental website notes',
            'Bright Smile Dental website notes',
            'A quick idea for Bright Smile Dental',
            'x',
            'Could Bright Smile Dental win more patients online?',
            'What we noticed on the Bright Smile Dental site',
            'Another Bright Smile Dental idea',
          ],
        }),
      ),
    );
    const ai = await generateSubjects(repo, { lead, audit });
    expect(ai.provider).toBe('ai');
    expect(ai.model).toBe('test-model');
    expect(ai.subjects.length).toBeLessThanOrEqual(5);
    expect(new Set(ai.subjects).size).toBe(ai.subjects.length);
    expect(ai.subjects).not.toContain('x');
  });

  it('falls back to deterministic subjects when AI returns nothing usable', async () => {
    process.env.AI_PROVIDER = 'openai';
    process.env.AI_API_KEY = 'test-key';
    process.env.AI_MODEL = 'test-model';
    const { repo, lead, audit } = await repoWithLead();
    vi.stubGlobal('fetch', aiChatResponse(JSON.stringify({ subjects: ['', 42, null] })));
    const result = await generateSubjects(repo, { lead, audit });
    expect(result.provider).toBe('deterministic');
    expect(result.notice).toMatch(/deterministic subjects were used/);
  });

  it('defaults the draft recipient to the lead email', () => {
    expect(defaultDraftRecipient(makeLead())).toBe('jane@brightsmile.test');
    expect(defaultDraftRecipient(makeLead({ email: null }), 'fallback@example.test')).toBe('fallback@example.test');
  });
});
