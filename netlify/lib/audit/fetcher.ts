import { Agent, fetch as undiciFetch } from 'undici';
import type { LookupFunction } from 'node:net';
import type { RedirectHop } from '../../../shared/types';
import { AppError } from '../errors';
import {
  assertPublicHttpUrl,
  assertSafeRedirect,
  type ResolveFn,
  type ResolvedAddress,
} from './url-guard';

export const USER_AGENT = 'DigitalWaveProbe/1.0 (+website audit; contact: DigitalWave)';
export const MAX_REDIRECTS = 5;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 8000;

export class SiteFetchError extends Error {
  readonly code: string;

  constructor(message: string, code = 'FETCH_FAILED') {
    super(message);
    this.name = 'SiteFetchError';
    this.code = code;
  }
}

export interface FetchedPage {
  requestedUrl: string;
  finalUrl: string;
  status: number;
  statusText: string;
  contentType: string | null;
  body: string;
  bodyBytes: number;
  bodyTruncated: boolean;
  responseTimeMs: number;
  redirectChain: RedirectHop[];
}

export interface FetchPageOptions {
  resolve?: ResolveFn;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  fetchImpl?: typeof undiciFetch;
}

/** Create a DNS lookup that only ever returns the pre-validated public addresses (guards against DNS rebinding). */
function createPinnedLookup(addresses: ResolvedAddress[]): LookupFunction {
  return ((_hostname: string, options: { family?: number | string; all?: boolean }, callback: (...args: unknown[]) => void) => {
    const requestedFamily = Number(options?.family) || 0;
    let candidates = requestedFamily ? addresses.filter((entry) => entry.family === requestedFamily) : addresses;
    if (candidates.length === 0) candidates = addresses;
    if (options?.all) {
      callback(null, candidates.map((entry) => ({ address: entry.address, family: entry.family })));
    } else {
      callback(null, candidates[0].address, candidates[0].family);
    }
  }) as unknown as LookupFunction;
}

function createAgent(addresses: ResolvedAddress[], connectTimeoutMs: number): Agent {
  return new Agent({
    connect: {
      lookup: createPinnedLookup(addresses),
      timeout: connectTimeoutMs,
    },
    headersTimeout: connectTimeoutMs,
    bodyTimeout: connectTimeoutMs,
  });
}

function describeNetworkError(error: unknown): SiteFetchError {
  const name = (error as { name?: string })?.name || '';
  const code = (error as { code?: string; cause?: { code?: string } })?.code || (error as { cause?: { code?: string } })?.cause?.code || '';
  if (name === 'AbortError' || name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') {
    return new SiteFetchError('The website took too long to respond.', 'TIMEOUT');
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new SiteFetchError('The website hostname could not be resolved.', 'DNS_FAILED');
  }
  if (code === 'ECONNREFUSED') {
    return new SiteFetchError('The website refused the connection.', 'CONNECTION_REFUSED');
  }
  if (code === 'ECONNRESET') {
    return new SiteFetchError('The connection was reset by the website.', 'CONNECTION_RESET');
  }
  if (/certificate|tls|ssl/i.test(code) || /certificate|tls|ssl/i.test((error as Error)?.message || '')) {
    return new SiteFetchError('The website presented an invalid or untrusted TLS certificate.', 'TLS_ERROR');
  }
  return new SiteFetchError('The website could not be reached.', 'FETCH_FAILED');
}

/**
 * Fetch a public web page with SSRF protections:
 * - http/https only, public hostnames only, validated before every hop
 * - DNS answers pinned to the validated IPs for the actual socket connection
 * - manual redirect handling with re-validation at each hop, loop detection and hop limit
 * - response body size limit, strict timeouts and a non-browser user agent
 */
export async function fetchPublicPage(startUrl: string | URL, options: FetchPageOptions = {}): Promise<FetchedPage> {
  const resolve = options.resolve;
  const maxBytes = options.maxBytes ?? MAX_RESPONSE_BYTES;
  const timeoutMs = options.timeoutMs ?? FETCH_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const fetchImpl = options.fetchImpl ?? undiciFetch;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const requestedUrl = startUrl.toString();
  const redirectChain: RedirectHop[] = [];
  const visited = new Set<string>();

  let current = new URL(requestedUrl);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const target = await assertPublicHttpUrl(current, resolve);
    const currentLabel = current.toString();
    if (visited.has(currentLabel)) {
      throw new SiteFetchError('The website redirected in a loop.', 'REDIRECT_LOOP');
    }
    visited.add(currentLabel);

    const remaining = deadline - Date.now();
    if (remaining <= 50) throw new SiteFetchError('The website took too long to respond.', 'TIMEOUT');

    const agent = createAgent(target.addresses, Math.min(5000, remaining));
    let response: Awaited<ReturnType<typeof undiciFetch>> | null = null;
    let networkError: unknown = null;
    try {
      response = await fetchImpl(target.url, {
        method: 'GET',
        redirect: 'manual',
        dispatcher: agent,
        signal: AbortSignal.timeout(remaining),
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
          'accept-encoding': 'identity',
          'accept-language': 'en-US,en;q=0.8',
        },
      });
    } catch (error) {
      networkError = error;
    }

    try {
      if (networkError || !response) {
        throw describeNetworkError(networkError);
      }

      const status = response.status;
      const location = response.headers.get('location');

      if ([301, 302, 303, 307, 308].includes(status) && location) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore body cancel failures on redirects
        }
        if (hop === maxRedirects) {
          throw new SiteFetchError('The website redirected too many times.', 'TOO_MANY_REDIRECTS');
        }
        const nextTarget = await assertSafeRedirect(current, location, resolve);
        redirectChain.push({ from: currentLabel, to: nextTarget.url.toString(), status });
        current = nextTarget.url;
        continue;
      }

      // Read the body with a hard byte limit.
      const chunks: Uint8Array[] = [];
      let total = 0;
      let truncated = false;
      const reader = response.body?.getReader();
      if (reader) {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            const remainingBytes = maxBytes - total;
            if (value.byteLength > remainingBytes) {
              chunks.push(value.subarray(0, Math.max(0, remainingBytes)));
              total = maxBytes;
              truncated = true;
              await reader.cancel().catch(() => undefined);
              break;
            }
            chunks.push(value);
            total += value.byteLength;
          }
        } catch (error) {
          if (!truncated) throw error;
        }
      }
      const bodyBuffer = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)));
      return {
        requestedUrl,
        finalUrl: current.toString(),
        status,
        statusText: response.statusText || '',
        contentType: response.headers.get('content-type'),
        body: bodyBuffer.toString('utf8'),
        bodyBytes: total,
        bodyTruncated: truncated,
        responseTimeMs: Math.max(0, Date.now() - startedAt),
        redirectChain,
      };
    } catch (error) {
      if (error instanceof AppError || error instanceof SiteFetchError) throw error;
      throw describeNetworkError(error);
    } finally {
      try {
        await agent.close();
      } catch {
        await agent.destroy().catch(() => undefined);
      }
    }
  }

  throw new SiteFetchError('The website redirected too many times.', 'TOO_MANY_REDIRECTS');
}

/** Probe whether an HTTPS endpoint for the same host responds (used for HTTP-only sites). */
export async function probeHttpsAvailability(
  url: URL,
  options: { resolve?: ResolveFn; timeoutMs?: number; fetchImpl?: typeof undiciFetch } = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 4000;
  const httpsUrl = new URL(url.toString());
  httpsUrl.protocol = 'https:';
  httpsUrl.hash = '';
  try {
    const target = await assertPublicHttpUrl(httpsUrl, options.resolve);
    const agent = createAgent(target.addresses, Math.min(4000, timeoutMs));
    try {
      const response = await (options.fetchImpl ?? undiciFetch)(target.url, {
        method: 'HEAD',
        redirect: 'manual',
        dispatcher: agent,
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*;q=0.5' },
      });
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      return response.status >= 200 && response.status < 500;
    } finally {
      try {
        await agent.close();
      } catch {
        await agent.destroy().catch(() => undefined);
      }
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    return false;
  }
}
