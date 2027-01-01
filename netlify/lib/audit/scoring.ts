import {
  AUDIT_CATEGORY_KEYS,
  AUDIT_CATEGORY_META,
  type AuditCategoryKey,
  type ServiceName,
} from '../../../shared/constants';
import type {
  AuditCategoryScore,
  AuditCheck,
  AuditFindings,
  AuditPriority,
  AuditRecommendations,
  CheckSeverity,
  CheckStatus,
  EvidenceSource,
  PageSpeedResult,
} from '../../../shared/types';
import type { HtmlObservations } from './analyzers';

export interface FetchedPageSummary {
  finalUrl: string;
  status: number;
  statusText: string;
  contentType: string | null;
  bodyBytes: number;
  bodyTruncated: boolean;
  responseTimeMs: number;
  redirectChain: { from: string; to: string; status: number }[];
}

export interface BuildAuditInput {
  requested_url: string;
  fetched_at: string;
  page: FetchedPageSummary | null;
  fetch_error: string | null;
  https_enabled: boolean | null;
  https_evidence: string;
  observations: HtmlObservations | null;
  pagespeed: PageSpeedResult;
}

export interface AuditReport {
  findings: AuditFindings;
  recommendations: AuditRecommendations;
}

interface CheckSpec extends AuditCheck {
  service?: ServiceName;
}

const CHECK_WEIGHTS: Record<string, number> = {
  html_document: 0.12,
  https: 0.28,
  http_status: 0.22,
  response_time: 0.22,
  response_size: 0.16,
  title: 0.22,
  meta_description: 0.16,
  h1: 0.22,
  canonical: 0.1,
  robots: 0.08,
  social: 0.12,
  viewport: 0.4,
  responsive_images: 0.25,
  media_queries: 0.1,
  legacy_plugins: 0.25,
  lang: 0.15,
  image_alt: 0.3,
  form_labels: 0.2,
  empty_links: 0.1,
  heading_hierarchy: 0.2,
  skip_link: 0.05,
  ecommerce_signals: 0.4,
  cart_checkout: 0.3,
  store_platform: 0.2,
  payment_products: 0.1,
  contact_visibility: 0.35,
  navigation: 0.3,
  legacy_markup: 0.25,
  doctype: 0.1,
};

const EFFORT_BY_CHECK: Record<string, AuditPriority['effort']> = {
  https: 'Medium',
  http_status: 'Medium',
  response_time: 'Medium',
  response_size: 'Medium',
  html_document: 'Medium',
  title: 'Low',
  meta_description: 'Low',
  h1: 'Low',
  canonical: 'Low',
  robots: 'Low',
  social: 'Low',
  viewport: 'Low',
  responsive_images: 'Medium',
  media_queries: 'Medium',
  legacy_plugins: 'Medium',
  lang: 'Low',
  image_alt: 'Medium',
  form_labels: 'Medium',
  empty_links: 'Low',
  heading_hierarchy: 'Low',
  skip_link: 'Low',
  ecommerce_signals: 'High',
  cart_checkout: 'High',
  store_platform: 'High',
  payment_products: 'Medium',
  contact_visibility: 'Low',
  navigation: 'Medium',
  legacy_markup: 'High',
  doctype: 'Low',
};

const PRIORITY_TITLES: Record<string, string> = {
  https: 'Enable HTTPS across the site',
  http_status: 'Fix error responses on the audited page',
  response_time: 'Improve server response time',
  response_size: 'Reduce HTML page weight',
  html_document: 'Serve a crawlable HTML document',
  title: 'Write a focused page title',
  meta_description: 'Add a compelling meta description',
  h1: 'Use one clear H1 heading',
  canonical: 'Add a canonical URL',
  robots: 'Remove the noindex directive',
  social: 'Add social sharing metadata',
  viewport: 'Add a responsive viewport tag',
  responsive_images: 'Serve responsive images',
  media_queries: 'Strengthen responsive layout rules',
  legacy_plugins: 'Replace plugin-dependent content',
  lang: 'Declare the page language',
  image_alt: 'Improve image alt coverage',
  form_labels: 'Label every form field',
  empty_links: 'Name every link accessibly',
  heading_hierarchy: 'Fix the heading hierarchy',
  skip_link: 'Add a skip-to-content link',
  ecommerce_signals: 'Clarify the online shopping path',
  cart_checkout: 'Add clear cart and checkout paths',
  store_platform: 'Move selling onto a commerce platform',
  payment_products: 'Show pricing and trusted payment options',
  contact_visibility: 'Make contact details easy to find',
  navigation: 'Improve site navigation',
  legacy_markup: 'Replace legacy presentational markup',
  doctype: 'Add a valid HTML5 doctype',
};

const PRIORITY_OVERRIDES: Record<string, string> = {
  https: 'Enable HTTPS across the site',
  http_status: 'Fix error responses on the audited page',
  title: 'Rewrite the page title',
  meta_description: 'Add a meta description',
  h1: 'Fix the H1 heading',
  viewport: 'Make the site mobile-responsive',
  image_alt: 'Improve image alt coverage',
  form_labels: 'Label every form field',
  legacy_markup: 'Modernise legacy markup',
  legacy_plugins: 'Replace plugin-dependent content',
  store_platform: 'Add a modern commerce platform',
  ecommerce_signals: 'Build a clearer online shopping path',
  cart_checkout: 'Add persistent cart and checkout links',
};

function scoreFromChecks(checks: CheckSpec[], category: AuditCategoryKey): { score: number; counted: number; passed: number } {
  const relevant = checks.filter((check) => check.category === category && check.status !== 'info');
  if (relevant.length === 0) return { score: 0, counted: 0, passed: 0 };
  let weighted = 0;
  let total = 0;
  let passed = 0;
  for (const check of relevant) {
    const weight = CHECK_WEIGHTS[check.id] ?? 1;
    const value = check.status === 'pass' ? 1 : check.status === 'warn' ? 0.5 : 0;
    if (check.status === 'pass') passed += 1;
    weighted += weight * value;
    total += weight;
  }
  return { score: total > 0 ? Math.round((weighted / total) * 100) : 0, counted: relevant.length, passed };
}

function blendWithMeasured(
  heuristic: number,
  heuristicWeight: number,
  measured: { value: number | null; weight: number }[],
): { score: number; source: 'heuristic' | 'blended' } {
  const available = measured.filter((entry): entry is { value: number; weight: number } => entry.value !== null);
  if (available.length === 0) return { score: heuristic, source: 'heuristic' };
  const totalWeight = heuristicWeight + available.reduce((sum, entry) => sum + entry.weight, 0);
  const total = heuristic * heuristicWeight + available.reduce((sum, entry) => sum + entry.value * entry.weight, 0);
  return { score: Math.round(total / totalWeight), source: 'blended' };
}

function gradeFor(score: number): string {
  if (score >= 85) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  if (score >= 40) return 'D';
  return 'F';
}

function formatList(items: string[]): string {
  if (items.length === 0) return 'none detected';
  return items.join(', ');
}

function buildScoringMethod(pagespeed: PageSpeedResult): string {
  const measuredNote = pagespeed.available
    ? 'PageSpeed Insights mobile measurements were available and blended into technical, mobile, SEO and accessibility scores.'
    : pagespeed.configured
      ? `PageSpeed Insights was configured but did not return measurements for this run (${pagespeed.error || 'unavailable'}).`
      : 'PageSpeed Insights is not configured, so only deterministic page observations were scored.';
  return [
    'Overall score = weighted average of six categories: Technical health 25%, SEO basics 20%, Mobile experience 15%, Accessibility 15%, E-commerce readiness 10%, Design & conversion 15%.',
    'Each category starts as a weighted average of pass (100), warn (50) and fail (0) checks. When measured PageSpeed Insights data exists it is blended as follows: technical 60% observations / 25% performance / 15% best practices; mobile 55% observations / 45% mobile performance; SEO 65% observations / 35% measured SEO; accessibility 50% observations / 50% measured accessibility.',
    'Evidence sources: "observed" = present or absent in the fetched HTTP response/HTML; "measured" = returned by an external measurement API or measured response timing; "heuristic" = rule-of-thumb inference that may have false positives (for example, external CSS was not downloaded).',
    'E-commerce readiness uses public HTML signals only; brochure-style sites with no online-selling intent will naturally score low in that category. Qualification considers the prospect industry before treating it as an e-commerce opportunity.',
    measuredNote,
  ].join(' ');
}

/** Build the deterministic audit report for a page that was fetched (or fetched via HTTP fallback). */
export function buildAuditReport(input: BuildAuditInput): AuditReport {
  const { page, observations, pagespeed } = input;
  if (!page || !observations) return buildFetchFailureReport(input);

  const checks: CheckSpec[] = [];
  const add = (spec: CheckSpec) => checks.push(spec);
  const pageLabel = input.requested_url;

  // ── Technical health ──────────────────────────────────────────────────────────
  const contentType = (page.contentType || '').toLowerCase();
  const htmlDocument = !contentType || contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
  if (contentType) {
    add({
      id: 'html_document',
      category: 'technical',
      label: 'HTML document',
      status: htmlDocument ? 'pass' : 'fail',
      severity: htmlDocument ? 'info' : 'high',
      source: 'observed',
      evidence: htmlDocument
        ? `Response Content-Type is ${page.contentType}.`
        : `Response Content-Type is ${page.contentType}, not an HTML document.`,
      recommendation: htmlDocument
        ? undefined
        : 'Serve a crawlable HTML page at this URL so browsers and search engines can render the content.',
      service: 'WordPress Migration & Rebuild',
    });
  }

  add({
    id: 'https',
    category: 'technical',
    label: 'HTTPS available',
    status: input.https_enabled ? 'pass' : 'fail',
    severity: input.https_enabled ? 'info' : 'critical',
    source: 'observed',
    evidence: input.https_evidence,
    recommendation: input.https_enabled
      ? undefined
      : 'Install a valid TLS certificate and redirect all HTTP traffic to HTTPS.',
    service: 'Website Maintenance',
  });

  const status = page.status;
  const statusPass = status >= 200 && status < 300;
  const statusWarn = status >= 300 && status < 400;
  add({
    id: 'http_status',
    category: 'technical',
    label: 'HTTP response status',
    status: statusPass ? 'pass' : statusWarn ? 'warn' : 'fail',
    severity: statusPass ? 'info' : statusWarn ? 'medium' : 'critical',
    source: 'observed',
    evidence: `Final response returned HTTP ${status}${page.statusText ? ` ${page.statusText}` : ''} after ${page.redirectChain.length} redirect(s).`,
    recommendation: statusPass
      ? undefined
      : statusWarn
        ? 'Confirm the remaining redirect resolves to a final 200 page for users and crawlers.'
        : 'Fix the server error or broken URL so the page returns a successful HTTP response.',
    service: 'Website Maintenance',
  });

  const responseTime = page.responseTimeMs;
  add({
    id: 'response_time',
    category: 'technical',
    label: 'Server response time',
    status: responseTime <= 1500 ? 'pass' : responseTime <= 3500 ? 'warn' : 'fail',
    severity: responseTime <= 1500 ? 'info' : responseTime <= 3500 ? 'medium' : 'high',
    source: 'measured',
    evidence: `Single HTTP request completed in ${responseTime} ms from the audit runner (network-dependent observation, not a lab score).`,
    recommendation:
      responseTime <= 1500
        ? undefined
        : 'Reduce server response time with page caching, a CDN and optimised hosting; validate with PageSpeed Insights.',
    service: 'Speed Optimization',
  });

  const sizeKb = Math.round(page.bodyBytes / 1024);
  const sizeStatus: CheckStatus = page.bodyTruncated ? 'fail' : page.bodyBytes > 1_500_000 ? 'warn' : 'pass';
  add({
    id: 'response_size',
    category: 'technical',
    label: 'HTML response size',
    status: sizeStatus,
    severity: page.bodyTruncated ? 'high' : sizeStatus === 'warn' ? 'medium' : 'info',
    source: 'measured',
    evidence: page.bodyTruncated
      ? `HTML response exceeded the 2 MB analysis limit (first ${sizeKb} KB analysed).`
      : `HTML response was ${sizeKb} KB (compressed transfer size may differ).`,
    recommendation:
      sizeStatus === 'pass'
        ? undefined
        : 'Reduce inline markup, scripts and styles in the HTML document and defer non-critical assets.',
    service: 'Speed Optimization',
  });

  // ── SEO basics ────────────────────────────────────────────────────────────────
  const titleLength = observations.title_length ?? 0;
  const titleStatus: CheckStatus = !observations.title ? 'fail' : titleLength >= 10 && titleLength <= 65 ? 'pass' : 'warn';
  add({
    id: 'title',
    category: 'seo',
    label: 'Page title',
    status: titleStatus,
    severity: titleStatus === 'fail' ? 'high' : titleStatus === 'warn' ? 'low' : 'info',
    source: 'observed',
    evidence: observations.title
      ? `Title is ${titleLength} characters: “${observations.title.slice(0, 90)}”.`
      : 'No <title> element with text was found.',
    recommendation:
      titleStatus === 'pass'
        ? undefined
        : 'Write a unique 10–65 character title that names the core service and location.',
    service: 'SEO Foundations',
  });

  const metaLength = observations.meta_description_length ?? 0;
  const metaStatus: CheckStatus = !observations.meta_description
    ? 'fail'
    : metaLength >= 50 && metaLength <= 160
      ? 'pass'
      : 'warn';
  add({
    id: 'meta_description',
    category: 'seo',
    label: 'Meta description',
    status: metaStatus,
    severity: metaStatus === 'fail' ? 'medium' : metaStatus === 'warn' ? 'low' : 'info',
    source: 'observed',
    evidence: observations.meta_description
      ? `Meta description is ${metaLength} characters: “${observations.meta_description.slice(0, 110)}”.`
      : 'No meta description was found.',
    recommendation:
      metaStatus === 'pass'
        ? undefined
        : 'Add a 50–160 character meta description that explains the offer and gives a reason to click.',
    service: 'SEO Foundations',
  });

  const h1Status: CheckStatus =
    observations.h1_count === 1 && Boolean(observations.h1_text) ? 'pass' : observations.h1_count === 0 ? 'fail' : 'warn';
  add({
    id: 'h1',
    category: 'seo',
    label: 'H1 heading',
    status: h1Status,
    severity: h1Status === 'fail' ? 'high' : h1Status === 'warn' ? 'low' : 'info',
    source: 'observed',
    evidence:
      observations.h1_count === 0
        ? 'No H1 heading was found in the HTML.'
        : `${observations.h1_count} H1 heading(s) found${observations.h1_text ? `; first reads “${observations.h1_text.slice(0, 90)}”` : ''}.`,
    recommendation:
      h1Status === 'pass'
        ? undefined
        : observations.h1_count === 0
          ? 'Add one descriptive H1 heading that states what the business offers.'
          : 'Use a single H1 per page; demote additional H1s to H2.',
    service: 'SEO Foundations',
  });

  const canonicalAbsolute = Boolean(observations.canonical_url && /^https?:\/\//i.test(observations.canonical_url));
  add({
    id: 'canonical',
    category: 'seo',
    label: 'Canonical URL',
    status: canonicalAbsolute ? 'pass' : observations.canonical_url ? 'warn' : 'fail',
    severity: canonicalAbsolute ? 'info' : observations.canonical_url ? 'low' : 'medium',
    source: 'observed',
    evidence: observations.canonical_url
      ? `Canonical link found: ${observations.canonical_url.slice(0, 140)}${canonicalAbsolute ? '' : ' (relative or non-HTTP URL)'}.`
      : 'No canonical link element was found.',
    recommendation: canonicalAbsolute
      ? undefined
      : 'Add a self-referencing absolute canonical URL to consolidate duplicate versions of the page.',
    service: 'SEO Foundations',
  });

  const noindex = Boolean(observations.robots_meta && /noindex/i.test(observations.robots_meta));
  add({
    id: 'robots',
    category: 'seo',
    label: 'Indexing directive',
    status: noindex ? 'fail' : 'pass',
    severity: noindex ? 'high' : 'info',
    source: 'observed',
    evidence: observations.robots_meta
      ? `Meta robots is “${observations.robots_meta}”.${noindex ? ' This asks search engines not to index the page.' : ''}`
      : 'No meta robots noindex directive was found.',
    recommendation: noindex
      ? 'Remove the noindex directive if this page should appear in search results.'
      : undefined,
    service: 'SEO Foundations',
  });

  const socialMissing = [
    !observations.social.og_title ? 'og:title' : null,
    !observations.social.og_description ? 'og:description' : null,
    !observations.social.og_image ? 'og:image' : null,
    !observations.social.twitter_card ? 'twitter:card' : null,
  ].filter((item): item is string => Boolean(item));
  const socialPass = observations.social.present_count >= 3;
  add({
    id: 'social',
    category: 'seo',
    label: 'Social sharing metadata',
    status: socialPass ? 'pass' : observations.social.present_count > 0 ? 'warn' : 'fail',
    severity: socialPass ? 'info' : observations.social.present_count > 0 ? 'low' : 'medium',
    source: 'observed',
    evidence: `${observations.social.present_count} of ${observations.social.total} key social tags found${socialMissing.length ? `; missing ${formatList(socialMissing)}` : ''}.`,
    recommendation: socialPass ? undefined : 'Add Open Graph title, description and image tags plus a Twitter card for clean link previews.',
    service: 'Landing Page Redesign',
  });

  // ── Mobile experience ─────────────────────────────────────────────────────────
  add({
    id: 'viewport',
    category: 'mobile',
    label: 'Responsive viewport meta tag',
    status: observations.viewport ? 'pass' : 'fail',
    severity: observations.viewport ? 'info' : 'high',
    source: 'observed',
    evidence: observations.viewport
      ? `Viewport meta is “${(observations.viewport_content || '').slice(0, 120)}”.`
      : observations.viewport_content
        ? `A viewport meta tag exists (“${observations.viewport_content.slice(0, 100)}”) but does not declare width=device-width.`
        : 'No viewport meta tag was found in the HTML.',
    recommendation: observations.viewport
      ? undefined
      : 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> and test key templates on mobile.',
    service: 'Mobile Optimization',
  });

  if (observations.images_total === 0) {
    add({
      id: 'responsive_images',
      category: 'mobile',
      label: 'Responsive images',
      status: 'info',
      severity: 'info',
      source: 'observed',
      evidence: 'No <img> elements were found on the page; responsive-image markup could not be evaluated.',
    });
  } else {
    add({
      id: 'responsive_images',
      category: 'mobile',
      label: 'Responsive images',
      status: observations.mobile.responsive_images > 0 ? 'pass' : 'warn',
      severity: observations.mobile.responsive_images > 0 ? 'info' : 'medium',
      source: 'heuristic',
      evidence:
        observations.mobile.responsive_images > 0
          ? `${observations.mobile.responsive_images} responsive image source(s) (srcset or picture source) detected among ${observations.images_total} image(s).`
          : `No srcset or picture sources detected among ${observations.images_total} image(s); CSS-based scaling may still be present.`,
      recommendation:
        observations.mobile.responsive_images > 0
          ? undefined
          : 'Serve appropriately sized images with srcset/sizes so mobile visitors do not download desktop-sized files.',
      service: 'Mobile Optimization',
    });
  }

  add({
    id: 'media_queries',
    category: 'mobile',
    label: 'Inline responsive rules',
    status: observations.mobile.media_queries_in_inline_css > 0 ? 'pass' : 'warn',
    severity: observations.mobile.media_queries_in_inline_css > 0 ? 'info' : 'low',
    source: 'heuristic',
    evidence:
      observations.mobile.media_queries_in_inline_css > 0
        ? `${observations.mobile.media_queries_in_inline_css} @media rule(s) found in inline <style> blocks.`
        : 'No @media rules were found in inline <style> blocks; externally linked CSS was not downloaded, so this is a limited heuristic.',
    recommendation:
      observations.mobile.media_queries_in_inline_css > 0
        ? undefined
        : 'Confirm that layouts adapt cleanly across phone, tablet and desktop breakpoints; consider consolidating responsive styles.',
    service: 'Mobile Optimization',
  });

  add({
    id: 'legacy_plugins',
    category: 'mobile',
    label: 'Legacy embedded plugins',
    status: observations.mobile.legacy_plugins ? 'fail' : 'pass',
    severity: observations.mobile.legacy_plugins ? 'medium' : 'info',
    source: 'observed',
    evidence: observations.mobile.legacy_plugins
      ? '<object>, <embed> or <applet> elements were found; these often do not work on modern mobile browsers.'
      : 'No <object>, <embed> or <applet> elements were found.',
    recommendation: observations.mobile.legacy_plugins
      ? 'Replace plugin-dependent content with native HTML5 video, embeds or images that work on mobile.'
      : undefined,
    service: 'Mobile Optimization',
  });

  // ── Accessibility ─────────────────────────────────────────────────────────────
  add({
    id: 'lang',
    category: 'accessibility',
    label: 'Page language',
    status: observations.accessibility.lang ? 'pass' : 'fail',
    severity: observations.accessibility.lang ? 'info' : 'medium',
    source: 'observed',
    evidence: observations.accessibility.lang
      ? `The <html> element declares lang="${observations.accessibility.lang}".`
      : 'The <html> element has no lang attribute.',
    recommendation: observations.accessibility.lang ? undefined : 'Add a valid lang attribute to the <html> element (for example lang="en").',
    service: 'Accessibility Remediation',
  });

  if (observations.images_total === 0) {
    add({
      id: 'image_alt',
      category: 'accessibility',
      label: 'Image alt coverage',
      status: 'info',
      severity: 'info',
      source: 'observed',
      evidence: 'No <img> elements were found; alt-text coverage is not applicable.',
    });
  } else {
    const coverage = observations.image_alt_coverage ?? 0;
    const altStatus: CheckStatus = coverage >= 90 ? 'pass' : coverage >= 70 ? 'warn' : 'fail';
    add({
      id: 'image_alt',
      category: 'accessibility',
      label: 'Image alt coverage',
      status: altStatus,
      severity: altStatus === 'pass' ? 'info' : altStatus === 'warn' ? 'medium' : 'high',
      source: 'observed',
      evidence: `${observations.images_total - observations.images_missing_alt} of ${observations.images_total} images have an alt attribute (${coverage}% coverage); ${observations.images_missing_alt} missing alt.`,
      recommendation:
        altStatus === 'pass'
          ? undefined
          : 'Add concise, meaningful alt text to informative images and mark purely decorative images with empty alt attributes.',
      service: 'Accessibility Remediation',
    });
  }

  const labelsPass = observations.accessibility.forms_unlabeled === 0;
  add({
    id: 'form_labels',
    category: 'accessibility',
    label: 'Form field labels',
    status: labelsPass ? 'pass' : 'fail',
    severity: labelsPass ? 'info' : 'high',
    source: 'observed',
    evidence:
      observations.accessibility.forms_total === 0
        ? 'No visible form controls were found on the page.'
        : `${observations.accessibility.forms_unlabeled} of ${observations.accessibility.forms_total} form controls lack a programmatic label (label, aria-label, aria-labelledby or title).`,
    recommendation: labelsPass
      ? undefined
      : 'Associate a visible <label> or accessible name with every input, select and textarea.',
    service: 'Accessibility Remediation',
  });

  add({
    id: 'empty_links',
    category: 'accessibility',
    label: 'Link names',
    status: observations.accessibility.empty_links === 0 ? 'pass' : 'fail',
    severity: observations.accessibility.empty_links === 0 ? 'info' : 'medium',
    source: 'observed',
    evidence:
      observations.accessibility.empty_links === 0
        ? 'All sampled links have an accessible name.'
        : `${observations.accessibility.empty_links} link(s) have no text, aria-label, title or image alt text.`,
    recommendation:
      observations.accessibility.empty_links === 0
        ? undefined
        : 'Give every link descriptive text or an aria-label so screen-reader users know where it goes.',
    service: 'Accessibility Remediation',
  });

  const outlinePreview = observations.heading_outline
    .slice(0, 8)
    .map((heading) => `H${heading.level}`)
    .join(' → ');
  add({
    id: 'heading_hierarchy',
    category: 'accessibility',
    label: 'Heading hierarchy',
    status: observations.heading_hierarchy_ok ? 'pass' : 'fail',
    severity: observations.heading_hierarchy_ok ? 'info' : 'medium',
    source: 'observed',
    evidence:
      observations.heading_outline.length === 0
        ? 'No headings were found to establish document structure.'
        : `${observations.heading_hierarchy_ok ? 'Logical heading order' : 'Heading order has gaps or does not start at H1'}: ${outlinePreview || '—'}.`,
    recommendation: observations.heading_hierarchy_ok
      ? undefined
      : 'Start the page with one H1 and descend through H2, H3 and H4 without skipping levels.',
    service: 'Accessibility Remediation',
  });

  add({
    id: 'skip_link',
    category: 'accessibility',
    label: 'Skip-to-content link',
    status: observations.accessibility.skip_link ? 'pass' : 'warn',
    severity: observations.accessibility.skip_link ? 'info' : 'low',
    source: 'heuristic',
    evidence: observations.accessibility.skip_link
      ? 'A skip-to-content anchor was detected.'
      : 'No skip-to-content anchor was detected in the HTML.',
    recommendation: observations.accessibility.skip_link
      ? undefined
      : 'Add a skip-to-content link that becomes visible on keyboard focus.',
    service: 'Accessibility Remediation',
  });

  // ── E-commerce readiness ──────────────────────────────────────────────────────
  const signals = observations.ecommerce.signals;
  const ecomSignalStatus: CheckStatus = signals.length >= 3 ? 'pass' : signals.length >= 1 ? 'warn' : 'fail';
  add({
    id: 'ecommerce_signals',
    category: 'ecommerce',
    label: 'E-commerce signals',
    status: ecomSignalStatus,
    severity: ecomSignalStatus === 'fail' ? 'low' : ecomSignalStatus === 'warn' ? 'low' : 'info',
    source: 'observed',
    evidence: signals.length > 0 ? `${signals.length} public e-commerce signal(s) found: ${formatList(signals)}.` : 'No public e-commerce signals were detected in the HTML.',
    recommendation:
      ecomSignalStatus === 'pass'
        ? undefined
        : 'If online sales are part of the business model, add clear product, pricing and purchase paths; otherwise treat this as informational.',
    service: 'WooCommerce Store Development',
  });

  const cartCount = Number(observations.ecommerce.has_cart_link) + Number(observations.ecommerce.has_checkout_link);
  add({
    id: 'cart_checkout',
    category: 'ecommerce',
    label: 'Cart and checkout paths',
    status: cartCount === 2 ? 'pass' : cartCount === 1 ? 'warn' : 'fail',
    severity: cartCount === 2 ? 'info' : 'medium',
    source: 'observed',
    evidence: `Cart link ${observations.ecommerce.has_cart_link ? 'found' : 'not found'}; checkout link ${observations.ecommerce.has_checkout_link ? 'found' : 'not found'}.`,
    recommendation:
      cartCount === 2
        ? undefined
        : 'Add persistent cart and checkout links so visitors can move from browsing to purchase without friction.',
    service: 'WooCommerce Store Development',
  });

  const hasPlatform = observations.ecommerce.platforms.length > 0;
  add({
    id: 'store_platform',
    category: 'ecommerce',
    label: 'Storefront platform',
    status: hasPlatform ? 'pass' : 'warn',
    severity: hasPlatform ? 'info' : 'low',
    source: 'heuristic',
    evidence: hasPlatform
      ? `Storefront platform fingerprint detected: ${formatList(observations.ecommerce.platforms)}.`
      : 'No common storefront platform fingerprint was detected (WooCommerce, Shopify, BigCommerce, Magento, Wix Stores, Squarespace Commerce).',
    recommendation: hasPlatform
      ? undefined
      : 'If selling online, a WooCommerce storefront would provide a maintainable catalogue, payments and order management.',
    service: 'WooCommerce Store Development',
  });

  const payAndPrice = Number(observations.ecommerce.has_payment_provider) + Number(observations.ecommerce.has_price_mentions);
  add({
    id: 'payment_products',
    category: 'ecommerce',
    label: 'Pricing and payment cues',
    status: payAndPrice === 2 ? 'pass' : payAndPrice === 1 ? 'warn' : 'fail',
    severity: payAndPrice === 2 ? 'info' : 'low',
    source: 'observed',
    evidence: `Pricing language ${observations.ecommerce.has_price_mentions ? 'found' : 'not found'}; payment provider cues ${observations.ecommerce.has_payment_provider ? 'found' : 'not found'}.`,
    recommendation:
      payAndPrice === 2
        ? undefined
        : 'Show clear pricing or starting prices and visible payment options to reduce buyer hesitation.',
    service: 'WooCommerce Store Development',
  });

  // ── Design & conversion heuristics ───────────────────────────────────────────
  const contactChannels = [
    observations.contact.emails.length > 0 ? 'public email' : null,
    observations.contact.phones.length > 0 ? 'phone link' : null,
    observations.contact.has_contact_link ? 'contact link' : null,
    observations.contact.has_contact_form ? 'contact form' : null,
  ].filter((item): item is string => Boolean(item));
  const directContact = observations.contact.emails.length > 0 || observations.contact.phones.length > 0;
  const contactStatus: CheckStatus =
    (directContact || contactChannels.length >= 2) && contactChannels.length >= 2
      ? 'pass'
      : contactChannels.length >= 1
        ? 'warn'
        : 'fail';
  add({
    id: 'contact_visibility',
    category: 'design',
    label: 'Contact visibility',
    status: contactStatus,
    severity: contactStatus === 'pass' ? 'info' : contactStatus === 'warn' ? 'medium' : 'high',
    source: 'observed',
    evidence:
      contactChannels.length > 0
        ? `Contact channels detected on the page: ${formatList(contactChannels)}.`
        : 'No public email, phone link, contact link or contact form was detected in the HTML.',
    recommendation:
      contactStatus === 'pass'
        ? undefined
        : 'Make it effortless to get in touch: add a clear phone/email link and a contact form or booking link in the header and footer.',
    service: 'Landing Page Redesign',
  });

  const navStrong =
    observations.nav.nav_elements > 0 || (observations.nav.has_header && observations.nav.internal_links >= 4);
  add({
    id: 'navigation',
    category: 'design',
    label: 'Navigation structure',
    status: navStrong ? 'pass' : observations.nav.internal_links >= 1 ? 'warn' : 'fail',
    severity: navStrong ? 'info' : observations.nav.internal_links >= 1 ? 'medium' : 'high',
    source: 'observed',
    evidence: `${observations.nav.nav_elements} <nav> landmark(s); header ${observations.nav.has_header ? 'present' : 'missing'}; footer ${observations.nav.has_footer ? 'present' : 'missing'}; ${observations.nav.internal_links} internal and ${observations.nav.external_links} external links.`,
    recommendation: navStrong
      ? undefined
      : 'Use a clear header navigation with links to services, work/proof, about and contact, repeated in the footer.',
    service: 'Landing Page Redesign',
  });

  const legacyTags = observations.design.legacy_tags;
  add({
    id: 'legacy_markup',
    category: 'design',
    label: 'Legacy presentational markup',
    status: legacyTags === 0 ? 'pass' : 'fail',
    severity: legacyTags === 0 ? 'info' : 'medium',
    source: 'heuristic',
    evidence:
      legacyTags === 0
        ? 'No legacy presentational tags (<font>, <center>, <marquee>, <blink>, <frame>) were found.'
        : `${legacyTags} legacy presentational tag(s) found${observations.design.font_tags ? `, including ${observations.design.font_tags} <font> tag(s)` : ''}${observations.design.marquee_tags ? ` and ${observations.design.marquee_tags} <marquee> tag(s)` : ''}.`,
    recommendation:
      legacyTags === 0
        ? undefined
        : 'Replace deprecated presentational tags with semantic HTML and modern CSS so the site renders consistently and is easier to maintain.',
    service: 'Elementor Website Redesign',
  });

  add({
    id: 'doctype',
    category: 'design',
    label: 'HTML5 doctype',
    status: observations.design.doctype_html5 ? 'pass' : 'warn',
    severity: observations.design.doctype_html5 ? 'info' : 'low',
    source: 'observed',
    evidence: observations.design.doctype_html5
      ? 'The document begins with <!DOCTYPE html>.'
      : 'No HTML5 doctype was found at the start of the document.',
    recommendation: observations.design.doctype_html5
      ? undefined
      : 'Start the document with <!DOCTYPE html> to ensure standards-mode rendering.',
    service: 'Elementor Website Redesign',
  });

  // ── Category scores ───────────────────────────────────────────────────────────
  const ps = pagespeed.scores;
  const perfMeasured = pagespeed.available ? ps.performance : null;
  const measured = {
    technical: blendWithMeasured(scoreFromChecks(checks, 'technical').score, 0.6, [
      { value: perfMeasured, weight: 0.25 },
      { value: pagespeed.available ? ps.best_practices : null, weight: 0.15 },
    ]),
    seo: blendWithMeasured(scoreFromChecks(checks, 'seo').score, 0.65, [
      { value: pagespeed.available ? ps.seo : null, weight: 0.35 },
    ]),
    mobile: blendWithMeasured(scoreFromChecks(checks, 'mobile').score, 0.55, [{ value: perfMeasured, weight: 0.45 }]),
    accessibility: blendWithMeasured(scoreFromChecks(checks, 'accessibility').score, 0.5, [
      { value: pagespeed.available ? ps.accessibility : null, weight: 0.5 },
    ]),
    ecommerce: { score: scoreFromChecks(checks, 'ecommerce').score, source: 'heuristic' as const },
    design: { score: scoreFromChecks(checks, 'design').score, source: 'heuristic' as const },
  };

  const categories: AuditCategoryScore[] = AUDIT_CATEGORY_KEYS.map((key) => {
    const meta = AUDIT_CATEGORY_META[key];
    const heuristic = scoreFromChecks(checks, key);
    const score = measured[key].score;
    const summaryParts = [
      `${heuristic.passed} of ${heuristic.counted} scored checks passed`,
      measured[key].source === 'blended' ? 'blended with PageSpeed Insights measurements' : 'based on page observations and heuristics',
    ];
    return {
      key,
      label: meta.label,
      score,
      weight: meta.weight,
      source: measured[key].source,
      summary: summaryParts.join('; ') + '.',
    };
  });

  const overallScore = Math.round(categories.reduce((sum, category) => sum + category.score * category.weight, 0));
  const grade = gradeFor(overallScore);

  // ── Recommendations / priorities ──────────────────────────────────────────────
  const candidates = checks
    .filter((check) => (check.status === 'fail' || check.status === 'warn') && check.recommendation && check.service)
    .map((check) => {
      const impact: AuditPriority['impact'] =
        check.status === 'fail'
          ? check.severity === 'critical' || check.severity === 'high'
            ? 'High'
            : check.severity === 'medium'
              ? 'Medium'
              : 'Low'
          : check.severity === 'high' || check.severity === 'medium'
            ? 'Medium'
            : 'Low';
      const category = AUDIT_CATEGORY_META[check.category];
      const priorityScore =
        (impact === 'High' ? 30 : impact === 'Medium' ? 15 : 5) + category.weight * (100 - measured[check.category].score) * 0.4;
      return {
        check,
        impact,
        service: check.service as ServiceName,
        title: PRIORITY_OVERRIDES[check.id] || PRIORITY_TITLES[check.id] || check.label,
        why: `${check.evidence} ${check.recommendation}`.trim().slice(0, 420),
        effort: EFFORT_BY_CHECK[check.id] || 'Medium',
        priorityScore,
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore);

  const priorities: AuditPriority[] = candidates.slice(0, 5).map((candidate, index) => ({
    rank: index + 1,
    title: candidate.title,
    why: candidate.why,
    service: candidate.service,
    impact: candidate.impact,
    effort: candidate.effort,
  }));

  const criticalFindings = checks
    .filter((check) => check.status === 'fail' && (check.severity === 'critical' || check.severity === 'high'))
    .sort((a, b) => (a.severity === 'critical' ? -1 : 0) - (b.severity === 'critical' ? -1 : 0))
    .slice(0, 8)
    .map((check) => `${check.label}: ${check.evidence}`.slice(0, 420));

  const opportunities = candidates
    .map((candidate) => candidate.check.recommendation as string)
    .filter((value, index, array) => array.indexOf(value) === index)
    .slice(0, 8);
  if (opportunities.length === 0) {
    opportunities.push('No material website issues were detected by the observable checks in this audit.');
  }

  const suggestedServices = candidates
    .map((candidate) => candidate.service)
    .filter((value, index, array) => array.indexOf(value) === index)
    .slice(0, 6);

  const recommendations: AuditRecommendations = {
    critical_findings: criticalFindings,
    priorities,
    redesign_priorities: priorities.map((priority) => priority.title),
    opportunities,
    suggested_services: suggestedServices,
  };

  const findings: AuditFindings = {
    requested_url: pageLabel,
    final_url: page.finalUrl,
    fetched_at: input.fetched_at,
    fetch_ok: true,
    fetch_error: null,
    http_status: page.status,
    https_enabled: input.https_enabled,
    response_time_ms: page.responseTimeMs,
    content_type: page.contentType,
    page_size_bytes: page.bodyBytes,
    body_truncated: page.bodyTruncated,
    redirect_chain: page.redirectChain,
    title: observations.title,
    title_length: observations.title_length,
    meta_description: observations.meta_description,
    meta_description_length: observations.meta_description_length,
    viewport: observations.viewport,
    viewport_content: observations.viewport_content,
    h1_present: observations.h1_present,
    h1_count: observations.h1_count,
    h1_text: observations.h1_text,
    heading_outline: observations.heading_outline,
    heading_hierarchy_ok: observations.heading_hierarchy_ok,
    images_total: observations.images_total,
    images_missing_alt: observations.images_missing_alt,
    image_alt_coverage: observations.image_alt_coverage,
    canonical_url: observations.canonical_url,
    robots_meta: observations.robots_meta,
    social: observations.social,
    mobile: observations.mobile,
    nav: observations.nav,
    contact: observations.contact,
    ecommerce: observations.ecommerce,
    accessibility: observations.accessibility,
    design: observations.design,
    checks,
    categories,
    overall_score: overallScore,
    grade,
    pagespeed,
    scoring_method: buildScoringMethod(pagespeed),
  };

  return { findings, recommendations };
}

/** Deterministic report used when the site could not be fetched over HTTPS or HTTP. */
export function buildFetchFailureReport(input: BuildAuditInput): AuditReport {
  const errorMessage = input.fetch_error || 'The website could not be reached.';
  const checks: CheckSpec[] = [
    {
      id: 'fetch',
      category: 'technical',
      label: 'Website reachable',
      status: 'fail',
      severity: 'critical',
      source: 'observed',
      evidence: errorMessage,
      recommendation: 'Confirm the domain and DNS are correct and the site is online; an unreachable site cannot be evaluated for design or content.',
      service: 'Website Maintenance',
    },
    {
      id: 'https',
      category: 'technical',
      label: 'HTTPS available',
      status: input.https_enabled ? 'pass' : 'fail',
      severity: input.https_enabled ? 'info' : 'critical',
      source: 'observed',
      evidence: input.https_evidence,
      recommendation: input.https_enabled ? undefined : 'Install a valid TLS certificate and serve the site over HTTPS.',
      service: 'Website Maintenance',
    },
  ];

  const categories: AuditCategoryScore[] = AUDIT_CATEGORY_KEYS.map((key) => ({
    key,
    label: AUDIT_CATEGORY_META[key].label,
    score: 0,
    weight: AUDIT_CATEGORY_META[key].weight,
    source: 'heuristic',
    summary: 'Not scored — no page could be fetched.',
  }));

  const priorities: AuditPriority[] = [
    {
      rank: 1,
      title: 'Restore website availability',
      why: `${errorMessage} A live, reachable site is the prerequisite for every other improvement.`,
      service: 'Website Maintenance',
      impact: 'High',
      effort: 'Medium',
    },
    {
      rank: 2,
      title: 'Plan a modern WordPress rebuild if the site is permanently offline',
      why: 'If the current site has been abandoned or cannot be recovered, a rebuild on a maintainable WordPress/Elementor stack restores a credible online presence.',
      service: 'WordPress Migration & Rebuild',
      impact: 'Medium',
      effort: 'High',
    },
  ];

  const recommendations: AuditRecommendations = {
    critical_findings: [`Website could not be reached: ${errorMessage}`],
    priorities,
    redesign_priorities: priorities.map((priority) => priority.title),
    opportunities: [
      'Verify whether the outage is temporary before contacting the business; an unreachable site alone is not proof the business is inactive.',
      'If the site is permanently offline, propose a focused WordPress rebuild with hosting, maintenance and a clear enquiry path.',
    ],
    suggested_services: ['Website Maintenance', 'WordPress Migration & Rebuild'],
  };

  const findings: AuditFindings = {
    requested_url: input.requested_url,
    final_url: null,
    fetched_at: input.fetched_at,
    fetch_ok: false,
    fetch_error: errorMessage,
    http_status: null,
    https_enabled: input.https_enabled,
    response_time_ms: null,
    content_type: null,
    page_size_bytes: null,
    body_truncated: false,
    redirect_chain: [],
    title: null,
    title_length: null,
    meta_description: null,
    meta_description_length: null,
    viewport: null,
    viewport_content: null,
    h1_present: null,
    h1_count: null,
    h1_text: null,
    heading_outline: [],
    heading_hierarchy_ok: null,
    images_total: null,
    images_missing_alt: null,
    image_alt_coverage: null,
    canonical_url: null,
    robots_meta: null,
    social: { og_title: false, og_description: false, og_image: false, twitter_card: false, present_count: 0, total: 4 },
    mobile: { viewport: false, responsive_images: 0, media_queries_in_inline_css: 0, legacy_plugins: false },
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
    accessibility: { lang: null, forms_total: 0, forms_unlabeled: 0, empty_links: 0, skip_link: false },
    design: { tables: 0, legacy_tags: 0, marquee_tags: 0, font_tags: 0, doctype_html5: null },
    checks,
    categories,
    overall_score: 0,
    grade: 'F',
    pagespeed: input.pagespeed,
    scoring_method: `The website could not be fetched, so no page-level measurements were possible. A deterministic failure score of 0 (grade F) is recorded so the prospect can be triaged, not as a design judgement. ${buildScoringMethod(input.pagespeed)}`,
  };

  return { findings, recommendations };
}

/** Helper used by the qualification engine to read measured data safely. */
export function categoryScore(findings: AuditFindings, key: AuditCategoryKey): number {
  return findings.categories.find((category) => category.key === key)?.score ?? 0;
}
