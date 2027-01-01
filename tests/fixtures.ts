import type { Audit, Lead, PageSpeedResult } from '../shared/types';
import type { HtmlObservations } from '../netlify/lib/audit/analyzers';
import { buildAuditReport, type BuildAuditInput, type FetchedPageSummary } from '../netlify/lib/audit/scoring';

export const SAMPLE_NOW = '2026-03-10T10:00:00.000Z';

export function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    lead_id: 'lead_test_1',
    business_name: 'Bright Smile Dental',
    contact_name: 'Dr. Jane Lee',
    email: 'jane@brightsmile.test',
    phone: '+1 512 555 0100',
    website: 'https://brightsmile.test',
    country: 'United States',
    city: 'Austin',
    industry: 'Dental Clinics',
    source: 'Manual',
    place_id: null,
    audit_score: null,
    opportunity_category: null,
    priority: null,
    status: 'New',
    notes: '',
    created_at: SAMPLE_NOW,
    updated_at: SAMPLE_NOW,
    last_contacted_at: null,
    next_followup_at: null,
    opt_out: false,
    assigned_owner: 'admin@digitalwave.test',
    qualification: null,
    ...overrides,
  };
}

export function unavailablePagespeed(overrides: Partial<PageSpeedResult> = {}): PageSpeedResult {
  return {
    configured: false,
    available: false,
    strategy: 'mobile',
    error: null,
    fetched_at: null,
    final_url: null,
    scores: { performance: null, accessibility: null, best_practices: null, seo: null },
    metrics: [],
    ...overrides,
  };
}

export function measuredPagespeed(scores: { performance: number; accessibility: number; best_practices: number; seo: number }): PageSpeedResult {
  return unavailablePagespeed({
    configured: true,
    available: true,
    fetched_at: SAMPLE_NOW,
    final_url: 'https://brightsmile.test/',
    scores: { ...scores },
    metrics: [
      {
        id: 'largest-contentful-paint',
        label: 'Largest Contentful Paint',
        display_value: '2.4 s',
        numeric_value: 2.4,
        rating: 'good',
      },
    ],
  });
}

/** Observations for a well-built page that should pass every deterministic check. */
export function goodObservations(overrides: Partial<HtmlObservations> = {}): HtmlObservations {
  return {
    title: 'Bright Smile Dental — Family Dentist in Austin',
    title_length: 46,
    meta_description: 'Gentle family dentistry in Austin. Book cleanings, whitening and implants with a friendly local team.',
    meta_description_length: 106,
    viewport: true,
    viewport_content: 'width=device-width, initial-scale=1',
    h1_present: true,
    h1_count: 1,
    h1_text: 'Family dentistry in Austin',
    heading_outline: [
      { level: 1, text: 'Family dentistry in Austin' },
      { level: 2, text: 'Services' },
      { level: 3, text: 'Cleanings' },
      { level: 2, text: 'Contact' },
    ],
    heading_hierarchy_ok: true,
    images_total: 4,
    images_missing_alt: 0,
    image_alt_coverage: 100,
    canonical_url: 'https://brightsmile.test/',
    robots_meta: 'index, follow',
    social: { og_title: true, og_description: true, og_image: true, twitter_card: true, present_count: 4, total: 4 },
    mobile: { viewport: true, responsive_images: 4, media_queries_in_inline_css: 3, legacy_plugins: false },
    nav: { nav_elements: 2, internal_links: 12, external_links: 2, has_header: true, has_footer: true },
    contact: { emails: ['hello@brightsmile.test'], phones: ['+15125550100'], has_contact_link: true, has_contact_form: true },
    ecommerce: {
      signals: ['product schema', 'price mentions', 'cart link'],
      platforms: ['WooCommerce'],
      has_product_schema: true,
      has_cart_link: true,
      has_checkout_link: true,
      has_price_mentions: true,
      has_payment_provider: true,
    },
    accessibility: { lang: 'en', forms_total: 4, forms_unlabeled: 0, empty_links: 0, skip_link: true },
    design: { tables: 0, legacy_tags: 0, marquee_tags: 0, font_tags: 0, doctype_html5: true },
    ...overrides,
  };
}

/** Observations for an outdated site that should fail most checks. */
export function poorObservations(overrides: Partial<HtmlObservations> = {}): HtmlObservations {
  return {
    title: null,
    title_length: null,
    meta_description: null,
    meta_description_length: null,
    viewport: false,
    viewport_content: null,
    h1_present: false,
    h1_count: 0,
    h1_text: null,
    heading_outline: [{ level: 3, text: 'Welcome' }, { level: 5, text: 'About us' }],
    heading_hierarchy_ok: false,
    images_total: 6,
    images_missing_alt: 6,
    image_alt_coverage: 0,
    canonical_url: null,
    robots_meta: 'noindex',
    social: { og_title: false, og_description: false, og_image: false, twitter_card: false, present_count: 0, total: 4 },
    mobile: { viewport: false, responsive_images: 0, media_queries_in_inline_css: 0, legacy_plugins: true },
    nav: { nav_elements: 0, internal_links: 0, external_links: 0, has_header: false, has_footer: false },
    contact: { emails: [], phones: [], has_contact_link: false, has_contact_form: false },
    ecommerce: {
      signals: [],
      platforms: [],
      has_product_schema: false,
      has_cart_link: false,
      has_checkout_link: false,
      has_price_mentions: false,
      has_payment_provider: false,
    },
    accessibility: { lang: null, forms_total: 5, forms_unlabeled: 5, empty_links: 3, skip_link: false },
    design: { tables: 4, legacy_tags: 9, marquee_tags: 1, font_tags: 6, doctype_html5: false },
    ...overrides,
  };
}

export function goodPage(overrides: Partial<FetchedPageSummary> = {}): FetchedPageSummary {
  return {
    finalUrl: 'https://brightsmile.test/',
    status: 200,
    statusText: 'OK',
    contentType: 'text/html; charset=utf-8',
    bodyBytes: 48_000,
    bodyTruncated: false,
    responseTimeMs: 620,
    redirectChain: [{ from: 'http://brightsmile.test/', to: 'https://brightsmile.test/', status: 301 }],
    ...overrides,
  };
}

export function auditInput(overrides: Partial<BuildAuditInput> = {}): BuildAuditInput {
  return {
    requested_url: 'https://brightsmile.test',
    fetched_at: SAMPLE_NOW,
    page: goodPage(),
    fetch_error: null,
    https_enabled: true,
    https_evidence: 'HTTPS request for https://brightsmile.test succeeded with a valid response.',
    observations: goodObservations(),
    pagespeed: unavailablePagespeed(),
    ...overrides,
  };
}

export function buildSampleAudit(overrides: Partial<BuildAuditInput> = {}, leadId: string | null = null): Audit {
  const input = auditInput(overrides);
  const report = buildAuditReport(input);
  return {
    audit_id: 'audit_test_1',
    lead_id: leadId,
    website: input.requested_url,
    http_status: report.findings.http_status,
    https_enabled: report.findings.https_enabled,
    page_title: report.findings.title,
    meta_description: report.findings.meta_description,
    viewport: report.findings.viewport,
    h1_present: report.findings.h1_present,
    image_alt_coverage: report.findings.image_alt_coverage,
    performance_score: report.findings.pagespeed.scores.performance,
    accessibility_score: report.findings.pagespeed.scores.accessibility,
    seo_score: report.findings.pagespeed.scores.seo,
    overall_score: report.findings.overall_score,
    findings: report.findings,
    recommendations: report.recommendations,
    created_at: SAMPLE_NOW,
  };
}
