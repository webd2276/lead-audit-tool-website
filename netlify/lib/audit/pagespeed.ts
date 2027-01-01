import type { PageSpeedMetric, PageSpeedResult } from '../../../shared/types';
import { isPageSpeedConfigured } from '../config';

const PAGESPEED_ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
const PAGESPEED_TIMEOUT_MS = 8500;

const METRIC_DEFINITIONS: { id: string; label: string; good: number; poor: number }[] = [
  { id: 'first-contentful-paint', label: 'First Contentful Paint', good: 1800, poor: 3000 },
  { id: 'largest-contentful-paint', label: 'Largest Contentful Paint', good: 2500, poor: 4000 },
  { id: 'total-blocking-time', label: 'Total Blocking Time', good: 200, poor: 600 },
  { id: 'cumulative-layout-shift', label: 'Cumulative Layout Shift', good: 0.1, poor: 0.25 },
  { id: 'speed-index', label: 'Speed Index', good: 3400, poor: 5800 },
];

export function emptyPageSpeedResult(configured: boolean, error: string | null = null): PageSpeedResult {
  return {
    configured,
    available: false,
    strategy: 'mobile',
    error,
    fetched_at: null,
    final_url: null,
    scores: { performance: null, accessibility: null, best_practices: null, seo: null },
    metrics: [],
  };
}

function scoreToNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

function ratingFor(metric: { good: number; poor: number }, numericValue: number | null | undefined): PageSpeedMetric['rating'] {
  if (typeof numericValue !== 'number' || !Number.isFinite(numericValue)) return 'unknown';
  if (numericValue <= metric.good) return 'good';
  if (numericValue <= metric.poor) return 'needs-improvement';
  return 'poor';
}

/** Call the PageSpeed Insights API (mobile strategy). Never fabricates values when the API is unavailable. */
export async function fetchPageSpeed(url: string, apiKey?: string, fetchImpl: typeof fetch = fetch): Promise<PageSpeedResult> {
  const key = (apiKey ?? process.env.PAGESPEED_API_KEY ?? '').trim();
  const configured = Boolean(key) || isPageSpeedConfigured();
  if (!configured) return emptyPageSpeedResult(false, null);

  const params = new URLSearchParams();
  params.set('url', url);
  params.set('strategy', 'mobile');
  for (const category of ['performance', 'accessibility', 'best-practices', 'seo']) params.append('category', category);
  params.set('key', key);
  const requestUrl = `${PAGESPEED_ENDPOINT}?${params.toString()}`;

  let response: Response;
  try {
    response = await fetchImpl(requestUrl, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(PAGESPEED_TIMEOUT_MS),
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    return emptyPageSpeedResult(
      true,
      name === 'TimeoutError' || name === 'AbortError'
        ? 'PageSpeed Insights did not respond within the time limit; measured metrics are unavailable for this run.'
        : 'PageSpeed Insights could not be reached; measured metrics are unavailable for this run.',
    );
  }

  if (!response.ok) {
    const message =
      response.status === 429
        ? 'PageSpeed Insights rate limit reached; measured metrics are unavailable for this run.'
        : response.status === 400
          ? 'PageSpeed Insights could not analyze this URL; measured metrics are unavailable for this run.'
          : `PageSpeed Insights returned HTTP ${response.status}; measured metrics are unavailable for this run.`;
    return emptyPageSpeedResult(true, message);
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    return emptyPageSpeedResult(true, 'PageSpeed Insights returned an unreadable response.');
  }

  try {
    const lighthouse = (payload.lighthouseResult ?? {}) as {
      finalUrl?: string;
      fetchTime?: string;
      categories?: Record<string, { score?: number | null }>;
      audits?: Record<string, { numericValue?: number; displayValue?: string }>;
    };
    const categories = lighthouse.categories ?? {};
    const audits = lighthouse.audits ?? {};
    const performance = scoreToNumber(categories.performance?.score);
    const accessibility = scoreToNumber(categories.accessibility?.score);
    const bestPractices = scoreToNumber(categories['best-practices']?.score);
    const seo = scoreToNumber(categories.seo?.score);
    const hasAnyScore = [performance, accessibility, bestPractices, seo].some((score) => score !== null);

    const metrics: PageSpeedMetric[] = METRIC_DEFINITIONS.flatMap((definition) => {
      const audit = audits[definition.id];
      if (!audit || typeof audit !== 'object') return [];
      const numeric = typeof audit.numericValue === 'number' && Number.isFinite(audit.numericValue) ? audit.numericValue : null;
      const display = typeof audit.displayValue === 'string' && audit.displayValue.trim() ? audit.displayValue.trim() : null;
      if (numeric === null && !display) return [];
      return [
        {
          id: definition.id,
          label: definition.label,
          display_value: display ?? String(numeric),
          numeric_value: numeric,
          rating: ratingFor(definition, numeric),
        },
      ];
    });

    if (!hasAnyScore) {
      return emptyPageSpeedResult(true, 'PageSpeed Insights returned no category scores for this URL.');
    }

    return {
      configured: true,
      available: true,
      strategy: 'mobile',
      error: null,
      fetched_at: typeof lighthouse.fetchTime === 'string' ? lighthouse.fetchTime : null,
      final_url: typeof lighthouse.finalUrl === 'string' ? lighthouse.finalUrl : null,
      scores: {
        performance,
        accessibility,
        best_practices: bestPractices,
        seo,
      },
      metrics,
    };
  } catch {
    return emptyPageSpeedResult(true, 'PageSpeed Insights returned an unexpected response shape.');
  }
}
