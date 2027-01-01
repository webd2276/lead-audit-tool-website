import dns from 'node:dns/promises';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { badRequest } from '../errors';

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface ResolvedTarget {
  url: URL;
  addresses: ResolvedAddress[];
}

export type ResolveFn = (hostname: string) => Promise<ResolvedAddress[]>;

export class HostResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HostResolutionError';
  }
}

const ALLOWED_PORTS = new Set(['80', '443', '8080', '8443']);
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.corp', '.intranet', '.localdomain'];
const DNS_TIMEOUT_MS = 4000;

function isPublicIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 0) return false;
  try {
    const parsed = ipaddr.parse(address);
    if (parsed.kind() === 'ipv6') {
      const v6 = parsed as ipaddr.IPv6;
      if (v6.isIPv4MappedAddress()) {
        return (v6.toIPv4Address().range() as string) === 'unicast';
      }
    }
    const range = parsed.range() as string;
    return range === 'unicast';
  } catch {
    return false;
  }
}

export { isPublicIp };

function bareHostname(url: URL): string {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/** Parse and shape-check a user-entered audit URL. Does not perform DNS resolution. */
export function parseAuditUrl(raw: string): URL {
  const text = (raw || '').trim();
  if (!text) throw badRequest('Enter a website URL to audit.', 'INVALID_URL');
  if (text.length > 500) throw badRequest('Website URL is too long (maximum 500 characters).', 'INVALID_URL');

  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text);
  if (hasScheme && !/^https?:\/\//i.test(text)) {
    throw badRequest('Only http:// and https:// URLs can be audited.', 'URL_NOT_ALLOWED');
  }
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    throw badRequest('Enter a valid website URL, for example https://example.com.', 'INVALID_URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw badRequest('Only http:// and https:// URLs can be audited.', 'URL_NOT_ALLOWED');
  }
  if (url.username || url.password) {
    throw badRequest('Website URLs containing usernames or passwords are not allowed.', 'URL_NOT_ALLOWED');
  }
  const host = bareHostname(url);
  if (!host) throw badRequest('Website URL must include a hostname.', 'INVALID_URL');
  if (url.port && !ALLOWED_PORTS.has(url.port)) {
    throw badRequest('Only standard web ports (80, 443, 8080, 8443) are allowed for website audits.', 'URL_NOT_ALLOWED');
  }
  if (net.isIP(host) === 0) {
    if (
      host === 'localhost' ||
      !host.includes('.') ||
      BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
    ) {
      throw badRequest('Local, private and internal hostnames cannot be audited.', 'URL_NOT_ALLOWED');
    }
  }
  url.hash = '';
  return url;
}

const defaultResolve: ResolveFn = async (hostname) => {
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      dns.lookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HostResolutionError('DNS lookup timed out')), DNS_TIMEOUT_MS);
      }),
    ]);
    return result.map((entry) => ({ address: entry.address, family: entry.family }));
  } catch (error) {
    if (error instanceof HostResolutionError) throw error;
    throw new HostResolutionError('The hostname could not be resolved.');
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Validate that a URL is http(s), targets a public host and is safe to fetch.
 * Throws AppError(400, URL_NOT_ALLOWED) for SSRF attempts and HostResolutionError for DNS failures.
 */
export async function assertPublicHttpUrl(
  input: string | URL,
  resolve: ResolveFn = defaultResolve,
): Promise<ResolvedTarget> {
  const url = typeof input === 'string' ? parseAuditUrl(input) : parseAuditUrl(input.toString());
  const host = bareHostname(url);
  const literalFamily = net.isIP(host);

  if (literalFamily !== 0) {
    if (!isPublicIp(host)) {
      throw badRequest('Private, loopback, link-local and reserved IP addresses cannot be audited.', 'URL_NOT_ALLOWED');
    }
    return { url, addresses: [{ address: host, family: literalFamily }] };
  }

  const resolved = await resolve(host);
  if (!resolved || resolved.length === 0) {
    throw new HostResolutionError('The hostname did not resolve to any address.');
  }
  const deduped = new Map<string, ResolvedAddress>();
  for (const entry of resolved) {
    if (!isPublicIp(entry.address)) {
      throw badRequest(
        'This hostname resolves to a private, loopback or reserved network address and cannot be audited.',
        'URL_NOT_ALLOWED',
      );
    }
    deduped.set(entry.address, entry);
  }
  return { url, addresses: [...deduped.values()] };
}

/** Resolve and validate a redirect target relative to the current URL. */
export async function assertSafeRedirect(current: URL, location: string, resolve: ResolveFn = defaultResolve): Promise<ResolvedTarget> {
  let next: URL;
  try {
    next = new URL(location, current);
  } catch {
    throw badRequest('The website returned an invalid redirect URL.', 'URL_NOT_ALLOWED');
  }
  return assertPublicHttpUrl(next, resolve);
}
