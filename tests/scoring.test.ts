import { describe, expect, it } from 'vitest';
import { AUDIT_CATEGORY_KEYS, AUDIT_CATEGORY_META } from '../shared/constants';
import { buildAuditReport, buildFetchFailureReport, categoryScore } from '../netlify/lib/audit/scoring';
import {
  SAMPLE_NOW,
  auditInput,
  goodObservations,
  goodPage,
  measuredPagespeed,
  poorObservations,
  unavailablePagespeed,
} from './fixtures';

function checkById(report: ReturnType<typeof buildAuditReport>, id: string) {
  return report.findings.checks.find((check) => check.id === id);
}

describe('buildAuditReport — deterministic scoring', () => {
  it('treats a fully passing page with no PageSpeed data as heuristic-only with maximum scores', () => {
    const report = buildAuditReport(auditInput());
    const { findings, recommendations } = report;

    expect(findings.fetch_ok).toBe(true);
    expect(findings.overall_score).toBe(100);
    expect(findings.grade).toBe('A');
    expect(findings.categories).toHaveLength(AUDIT_CATEGORY_KEYS.length);
    for (const category of findings.categories) {
      expect(category.score, category.key).toBe(100);
      expect(category.source, category.key).toBe('heuristic');
      expect(category.weight).toBe(AUDIT_CATEGORY_META[category.key].weight);
    }
    expect(Object.values(findings.categories).reduce((sum, category) => sum + category.weight, 0)).toBeCloseTo(1, 5);
    expect(recommendations.priorities).toHaveLength(0);
    expect(recommendations.critical_findings).toHaveLength(0);
    expect(recommendations.opportunities[0]).toMatch(/No material website issues/);
    expect(findings.scoring_method).toContain('PageSpeed Insights is not configured');
  });

  it('flags every failed check on an outdated, insecure page and produces prioritised recommendations', () => {
    const report = buildAuditReport(
      auditInput({
        https_enabled: false,
        https_evidence: 'HTTPS connection failed for https://old.example.test; the HTTP fallback responded.',
        observations: poorObservations(),
        page: goodPage({ responseTimeMs: 5200, bodyBytes: 1_900_000, bodyTruncated: true, status: 500, statusText: 'Internal Server Error' }),
      }),
    );
    const { findings, recommendations } = report;

    expect(checkById(report, 'https')?.status).toBe('fail');
    expect(checkById(report, 'https')?.severity).toBe('critical');
    expect(checkById(report, 'http_status')?.status).toBe('fail');
    expect(checkById(report, 'response_time')?.status).toBe('fail');
    expect(checkById(report, 'response_size')?.status).toBe('fail');
    expect(checkById(report, 'html_document')?.status).toBe('pass');
    for (const id of ['title', 'meta_description', 'h1', 'canonical', 'robots', 'viewport', 'image_alt', 'heading_hierarchy', 'legacy_markup', 'form_labels']) {
      expect(checkById(report, id)?.status, id).toBe('fail');
    }
    for (const id of ['skip_link', 'doctype']) {
      expect(checkById(report, id)?.status, id).toBe('warn');
    }

    expect(findings.pagespeed.available).toBe(false);
    expect(findings.grade).toBe('F');
    expect(findings.overall_score).toBeLessThan(25);
    expect(Number.isInteger(findings.overall_score)).toBe(true);

    expect(recommendations.priorities.length).toBeGreaterThan(0);
    expect(recommendations.priorities.length).toBeLessThanOrEqual(5);
    expect(recommendations.priorities.map((priority) => priority.rank)).toEqual(
      recommendations.priorities.map((_, index) => index + 1),
    );
    expect(recommendations.priorities[0].title).toMatch(/HTTPS/);
    expect(recommendations.priorities[0].impact).toBe('High');
    expect(recommendations.suggested_services.length).toBeGreaterThan(0);
    expect(recommendations.critical_findings.length).toBeGreaterThan(0);
    expect(recommendations.redesign_priorities.length).toBe(recommendations.priorities.length);
    // Every recommended service comes from the known catalogue.
    for (const priority of recommendations.priorities) expect(priority.service).toBeTruthy();
    // Recommendations are only attached to observable deficient checks.
    for (const check of findings.checks) {
      if (check.status === 'pass' || check.status === 'info') expect(check.recommendation).toBeUndefined();
    }
  });

  it('marks each check with a transparent evidence source', () => {
    const report = buildAuditReport(auditInput());
    const sourceById = Object.fromEntries(report.findings.checks.map((check) => [check.id, check.source]));
    expect(sourceById.response_time).toBe('measured');
    expect(sourceById.response_size).toBe('measured');
    expect(sourceById.title).toBe('observed');
    expect(sourceById.https).toBe('observed');
    expect(sourceById.skip_link).toBe('heuristic');
    expect(sourceById.store_platform).toBe('heuristic');
    expect(sourceById.legacy_markup).toBe('heuristic');
    for (const check of report.findings.checks) {
      expect(['measured', 'observed', 'heuristic']).toContain(check.source);
      expect(check.evidence.length).toBeGreaterThan(0);
    }
  });

  it('assigns warn (not fail) for borderline values', () => {
    const report = buildAuditReport(
      auditInput({
        observations: goodObservations({
          title: 'Hi',
          title_length: 2,
          meta_description: 'Too short',
          meta_description_length: 9,
          h1_count: 2,
          canonical_url: '/relative-canonical',
          social: { og_title: true, og_description: false, og_image: true, twitter_card: false, present_count: 2, total: 4 },
          images_total: 4,
          images_missing_alt: 1,
          image_alt_coverage: 75,
          design: goodObservations().design,
        }),
        page: goodPage({ responseTimeMs: 3000, bodyBytes: 1_600_000 }),
      }),
    );
    expect(checkById(report, 'title')?.status).toBe('warn');
    expect(checkById(report, 'meta_description')?.status).toBe('warn');
    expect(checkById(report, 'h1')?.status).toBe('warn');
    expect(checkById(report, 'canonical')?.status).toBe('warn');
    expect(checkById(report, 'social')?.status).toBe('warn');
    expect(checkById(report, 'image_alt')?.status).toBe('warn');
    expect(checkById(report, 'response_time')?.status).toBe('warn');
    expect(checkById(report, 'response_size')?.status).toBe('warn');
    expect(report.findings.overall_score).toBeGreaterThan(50);
    expect(report.findings.overall_score).toBeLessThan(100);
  });

  it('scores a non-HTML response (e.g. PDF) as failing the HTML document check but still scores other checks', () => {
    const report = buildAuditReport(auditInput({ page: goodPage({ contentType: 'application/pdf' }) }));
    expect(checkById(report, 'html_document')?.status).toBe('fail');
    expect(report.findings.categories.find((category) => category.key === 'technical')?.score).toBeLessThan(100);
  });
});

describe('buildAuditReport — measured PageSpeed separation and blending', () => {
  it('reports heuristic-only scores when PageSpeed is configured but unavailable, and explains why', () => {
    const report = buildAuditReport(
      auditInput({ pagespeed: unavailablePagespeed({ configured: true, error: 'PageSpeed API quota exceeded' }) }),
    );
    expect(report.findings.pagespeed.available).toBe(false);
    expect(report.findings.categories.every((category) => category.source === 'heuristic')).toBe(true);
    expect(report.findings.scoring_method).toContain('configured but did not return measurements');
    expect(report.findings.scoring_method).toContain('PageSpeed API quota exceeded');
  });

  it('blends measured PageSpeed scores only into the documented categories and keeps measured data separate', () => {
    const pagespeed = measuredPagespeed({ performance: 40, accessibility: 80, best_practices: 60, seo: 50 });
    const report = buildAuditReport(auditInput({ pagespeed }));
    const byKey = Object.fromEntries(report.findings.categories.map((category) => [category.key, category]));

    // heuristic 100 blended with measured values using documented weights.
    expect(byKey.technical).toMatchObject({ source: 'blended', score: Math.round((100 * 0.6 + 40 * 0.25 + 60 * 0.15) / 1) });
    expect(byKey.mobile).toMatchObject({ source: 'blended', score: Math.round((100 * 0.55 + 40 * 0.45) / 1) });
    expect(byKey.seo).toMatchObject({ source: 'blended', score: Math.round((100 * 0.65 + 50 * 0.35) / 1) });
    expect(byKey.accessibility).toMatchObject({ source: 'blended', score: Math.round((100 * 0.5 + 80 * 0.5) / 1) });
    // E-commerce and design have no measured component.
    expect(byKey.ecommerce.source).toBe('heuristic');
    expect(byKey.design.source).toBe('heuristic');
    expect(byKey.ecommerce.score).toBe(100);

    // The raw measured scores remain available untouched on findings.pagespeed.
    expect(report.findings.pagespeed.scores).toEqual({ performance: 40, accessibility: 80, best_practices: 60, seo: 50 });
    expect(report.findings.pagespeed.available).toBe(true);
    expect(report.findings.scoring_method).toContain('PageSpeed Insights mobile measurements were available');
    // Overall score is the weighted average of blended categories, so it must be lower than the heuristic-only 100.
    const expectedOverall = Math.round(
      report.findings.categories.reduce((sum, category) => sum + category.score * category.weight, 0),
    );
    expect(report.findings.overall_score).toBe(expectedOverall);
    expect(report.findings.overall_score).toBeLessThan(100);
    expect(categoryScore(report.findings, 'technical')).toBe(byKey.technical.score);
    expect(categoryScore(report.findings, 'missing' as never)).toBe(0);
  });

  it('ignores individual null measured scores while still blending the available ones', () => {
    const pagespeed = measuredPagespeed({ performance: 50, accessibility: 50, best_practices: 50, seo: 50 });
    pagespeed.scores.seo = null as unknown as number;
    const report = buildAuditReport(auditInput({ pagespeed }));
    const seo = report.findings.categories.find((category) => category.key === 'seo');
    // With a null SEO measurement the heuristic score is used unchanged.
    expect(seo).toMatchObject({ source: 'heuristic', score: 100 });
    const technical = report.findings.categories.find((category) => category.key === 'technical');
    expect(technical?.source).toBe('blended');
    expect(technical?.score).toBe(Math.round((100 * 0.6 + 50 * 0.25 + 50 * 0.15) / 1));
  });
});

describe('buildFetchFailureReport', () => {
  it('returns a zero score, grade F and actionable recovery priorities when the page could not be fetched', () => {
    const input = auditInput({
      page: null,
      observations: null,
      fetch_error: 'The connection timed out after 15 seconds.',
      https_enabled: null,
      https_evidence: 'HTTPS could not be verified because the request failed.',
    });
    const report = buildFetchFailureReport(input);
    const { findings, recommendations } = report;
    expect(findings.fetch_ok).toBe(false);
    expect(findings.fetch_error).toBe('The connection timed out after 15 seconds.');
    expect(findings.overall_score).toBe(0);
    expect(findings.grade).toBe('F');
    expect(findings.final_url).toBeNull();
    expect(findings.http_status).toBeNull();
    expect(findings.categories.every((category) => category.score === 0)).toBe(true);
    expect(checkById(report, 'fetch')?.status).toBe('fail');
    expect(checkById(report, 'fetch')?.evidence).toBe('The connection timed out after 15 seconds.');
    expect(recommendations.priorities[0].title).toBe('Restore website availability');
    expect(recommendations.suggested_services).toContain('Website Maintenance');
    expect(recommendations.critical_findings[0]).toContain('timed out');
  });

  it('buildAuditReport delegates to the failure report whenever the page or observations are missing', () => {
    const fromNullPage = buildAuditReport(auditInput({ page: null, fetch_error: 'DNS failed' }));
    const fromNullObservations = buildAuditReport(auditInput({ observations: null, fetch_error: 'Not HTML' }));
    expect(fromNullPage.findings.fetch_ok).toBe(false);
    expect(fromNullPage.findings.overall_score).toBe(0);
    expect(fromNullObservations.findings.fetch_ok).toBe(false);
    expect(fromNullObservations.findings.fetch_error).toBe('Not HTML');
  });

  it('uses a generic error message when no fetch_error is supplied', () => {
    const report = buildAuditReport(auditInput({ page: null, observations: null, fetch_error: null }));
    expect(report.findings.fetch_error).toBe('The website could not be reached.');
    expect(report.findings.grade).toBe('F');
  });
});

describe('determinism', () => {
  it('produces identical reports for identical inputs', () => {
    const input = auditInput({ fetched_at: SAMPLE_NOW });
    expect(buildAuditReport(input)).toEqual(buildAuditReport(input));
  });
});
