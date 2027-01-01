import type { AuditFindings, AuditRecommendations, PageSpeedResult } from '../../../shared/types';
import { AppError } from '../errors';
import { analyzeHtml } from './analyzers';
import {
  fetchPublicPage,
  probeHttpsAvailability,
  SiteFetchError,
  type FetchPageOptions,
  type FetchedPage,
} from './fetcher';
import { fetchPageSpeed } from './pagespeed';
import { buildAuditReport, type FetchedPageSummary } from './scoring';
import { parseAuditUrl, type ResolveFn } from './url-guard';

export interface AuditRunResult {
  website: string;
  final_url: string | null;
  findings: AuditFindings;
  recommendations: AuditRecommendations;
}

export interface RunAuditOptions {
  resolve?: ResolveFn;
  fetchPage?: (url: string | URL, options?: FetchPageOptions) => Promise<FetchedPage>;
  probeHttps?: (url: URL) => Promise<boolean>;
  fetchPageSpeed?: (url: string) => Promise<PageSpeedResult>;
  now?: () => Date;
  /** Overall budget for page fetching; PageSpeed runs in parallel and has its own timeout. */
  fetchBudgetMs?: number;
}

function summarizePage(page: FetchedPage): FetchedPageSummary {
  return {
    finalUrl: page.finalUrl,
    status: page.status,
    statusText: page.statusText,
    contentType: page.contentType,
    bodyBytes: page.bodyBytes,
    bodyTruncated: page.bodyTruncated,
    responseTimeMs: page.responseTimeMs,
    redirectChain: page.redirectChain,
  };
}

function friendlyFetchError(error: unknown): string {
  if (error instanceof SiteFetchError) return error.message;
  return 'The website could not be reached.';
}

/**
 * Run a live website audit. URL safety errors (AppError) are re-thrown; ordinary network failures
 * produce a transparent "could not be fetched" report rather than an invented score.
 */
export async function runWebsiteAudit(rawUrl: string, options: RunAuditOptions = {}): Promise<AuditRunResult> {
  const startUrl = parseAuditUrl(rawUrl);
  const normalizedUrl = startUrl.toString();
  const now = options.now ?? (() => new Date());
  const fetchPage = options.fetchPage ?? fetchPublicPage;
  const probeHttps = options.probeHttps ?? ((url: URL) => probeHttpsAvailability(url, { resolve: options.resolve }));
  const pageSpeedFetcher = options.fetchPageSpeed ?? ((url: string) => fetchPageSpeed(url));
  const startedAt = Date.now();
  const fetchBudgetMs = options.fetchBudgetMs ?? 8500;

  // PageSpeed runs in parallel with the page fetch so the whole request stays within serverless limits.
  const pageSpeedPromise = pageSpeedFetcher(normalizedUrl).catch(
    (): PageSpeedResult => ({
      configured: true,
      available: false,
      strategy: 'mobile',
      error: 'PageSpeed Insights could not be reached; measured metrics are unavailable for this run.',
      fetched_at: null,
      final_url: null,
      scores: { performance: null, accessibility: null, best_practices: null, seo: null },
      metrics: [],
    }),
  );

  const initialProtocol = startUrl.protocol;
  let page: FetchedPage | null = null;
  let fetchError: string | null = null;
  let httpsEnabled = false;
  let httpsEvidence = 'No reachable endpoint was found.';

  // If the user explicitly requested HTTP, probe HTTPS concurrently.
  const httpsProbePromise: Promise<boolean | null> =
    initialProtocol === 'http:'
      ? probeHttps(startUrl).catch((error) => {
          if (error instanceof AppError) throw error;
          return false;
        })
      : Promise.resolve(null);

  try {
    page = await fetchPage(startUrl, { resolve: options.resolve, timeoutMs: fetchBudgetMs });
    if (initialProtocol === 'https:') {
      if (new URL(page.finalUrl).protocol === 'https:') {
        httpsEnabled = true;
        httpsEvidence = 'The HTTPS endpoint responded and the final page is served over HTTPS.';
      } else {
        httpsEnabled = false;
        httpsEvidence = 'The HTTPS URL responded but redirected to an insecure HTTP page, so the final page is not served over HTTPS.';
      }
    } else if (new URL(page.finalUrl).protocol === 'https:') {
      httpsEnabled = true;
      httpsEvidence = 'The site redirected HTTP traffic to HTTPS.';
    } else {
      const probed = await httpsProbePromise;
      httpsEnabled = Boolean(probed);
      httpsEvidence = probed
        ? 'The HTTP page responded and an HTTPS probe for the same host succeeded.'
        : 'The HTTP page responded, but no valid HTTPS response was detected for this host.';
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    const firstError = friendlyFetchError(error);
    if (initialProtocol === 'https:') {
      const elapsed = Date.now() - startedAt;
      const remaining = fetchBudgetMs - elapsed;
      if (remaining > 1200) {
        const httpUrl = new URL(startUrl.toString());
        httpUrl.protocol = 'http:';
        if (httpUrl.port === '443') httpUrl.port = '';
        try {
          page = await fetchPage(httpUrl, { resolve: options.resolve, timeoutMs: Math.min(remaining, 6000) });
          httpsEnabled = false;
          httpsEvidence = `The HTTPS request failed (${firstError}), but the HTTP version of the site responded.`;
        } catch (fallbackError) {
          if (fallbackError instanceof AppError) throw fallbackError;
          page = null;
          httpsEnabled = false;
          httpsEvidence = 'Neither HTTPS nor HTTP produced a usable response.';
          fetchError = `HTTPS request failed (${firstError}); HTTP fallback also failed (${friendlyFetchError(fallbackError)}). The website could not be reached.`;
        }
      } else {
        page = null;
        httpsEnabled = false;
        httpsEvidence = 'The HTTPS request did not respond in time and no time remained for an HTTP fallback.';
        fetchError = `HTTPS request failed (${firstError}) and the audit time budget was exhausted before an HTTP fallback could complete.`;
      }
    } else {
      page = null;
      httpsEnabled = false;
      httpsEvidence = 'The HTTP request failed and no secure endpoint could be confirmed.';
      fetchError = `${firstError} The website could not be reached over HTTP.`;
    }
  }

  // If an AppError surfaced via the concurrent probe, await it so SSRF blocks are never swallowed.
  if (initialProtocol === 'http:') {
    try {
      await httpsProbePromise;
    } catch (error) {
      if (error instanceof AppError) throw error;
    }
  }

  const pagespeed = await pageSpeedPromise;
  const fetchedAt = now().toISOString();

  if (page) {
    let observations = null;
    try {
      observations = analyzeHtml(page.body, new URL(page.finalUrl));
    } catch {
      observations = null;
    }
    if (observations) {
      const report = buildAuditReport({
        requested_url: normalizedUrl,
        fetched_at: fetchedAt,
        page: summarizePage(page),
        fetch_error: null,
        https_enabled: httpsEnabled,
        https_evidence: httpsEvidence,
        observations,
        pagespeed,
      });
      return { website: normalizedUrl, final_url: page.finalUrl, ...report };
    }
    fetchError = 'The website responded, but the HTML could not be parsed.';
  }

  const failureReport = buildAuditReport({
    requested_url: normalizedUrl,
    fetched_at: fetchedAt,
    page: null,
    fetch_error: fetchError || 'The website could not be reached.',
    https_enabled: httpsEnabled,
    https_evidence: httpsEvidence,
    observations: null,
    pagespeed,
  });
  return { website: normalizedUrl, final_url: null, ...failureReport };
}
