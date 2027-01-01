import { describe, expect, it, vi } from 'vitest';
import {
  HostResolutionError,
  assertPublicHttpUrl,
  assertSafeRedirect,
  isPublicIp,
  parseAuditUrl,
  type ResolvedAddress,
} from '../netlify/lib/audit/url-guard';
import { expectAppError } from './helpers';

const publicResolver = (addresses: ResolvedAddress[] = [{ address: '93.184.216.34', family: 4 }]) =>
  vi.fn(async () => addresses);

describe('parseAuditUrl', () => {
  it('accepts http and https URLs, adds https to bare hostnames and strips fragments', () => {
    expect(parseAuditUrl('https://example.com/path?x=1#section').toString()).toBe('https://example.com/path?x=1');
    expect(parseAuditUrl('http://example.com:8080/').toString()).toBe('http://example.com:8080/');
    expect(parseAuditUrl('example.com').toString()).toBe('https://example.com/');
    expect(parseAuditUrl('  www.example.co.uk/about  ').toString()).toBe('https://www.example.co.uk/about');
  });

  it('rejects empty, malformed and overlong URLs', async () => {
    for (const value of ['', '   ', 'not a url', 'http://', `https://example.com/${'a'.repeat(500)}`]) {
      await expectAppError(() => parseAuditUrl(value), { code: 'INVALID_URL', status: 400 });
    }
  });

  it('rejects non-http(s) schemes including javascript, file, ftp and data', async () => {
    for (const value of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'ftp://example.com/file',
      'data:text/html,<script>alert(1)</script>',
      'gopher://example.com/',
      'view-source:https://example.com',
    ]) {
      await expectAppError(() => parseAuditUrl(value), { code: 'URL_NOT_ALLOWED', status: 400 });
    }
  });

  it('rejects embedded credentials', async () => {
    for (const value of ['https://user:pass@example.com', 'https://user@example.com', 'http://admin@example.com/']) {
      await expectAppError(() => parseAuditUrl(value), { code: 'URL_NOT_ALLOWED', status: 400 });
    }
  });

  it('rejects non-standard ports', async () => {
    for (const value of ['https://example.com:22', 'http://example.com:6379', 'http://example.com:3000']) {
      await expectAppError(() => parseAuditUrl(value), { code: 'URL_NOT_ALLOWED', status: 400 });
    }
    expect(parseAuditUrl('https://example.com:443').port).toBe('');
    expect(parseAuditUrl('http://example.com:8080').port).toBe('8080');
  });

  it('rejects local, private and internal hostnames', async () => {
    for (const value of [
      'http://localhost',
      'http://LOCALHOST:8080/admin',
      'http://app.localhost',
      'http://printer.local',
      'http://db.internal',
      'http://metadata.google.internal',
      'http://router.home.arpa',
      'http://intranet',
    ]) {
      await expectAppError(() => parseAuditUrl(value), { code: 'URL_NOT_ALLOWED', status: 400 });
    }
  });
});

describe('isPublicIp', () => {
  it('accepts public IPv4 and IPv6 addresses', () => {
    for (const address of ['93.184.216.34', '8.8.8.8', '1.1.1.1', '2606:2800:220:1:248:1893:25c8:1946', '2001:4860:4860::8888']) {
      expect(isPublicIp(address), address).toBe(true);
    }
  });

  it('rejects loopback, private, link-local, carrier-grade NAT, multicast, documentation, reserved and IPv4-mapped private ranges', () => {
    for (const address of [
      '127.0.0.1',
      '127.10.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '192.0.2.10',
      '198.18.0.1',
      '::1',
      '::',
      'fe80::1',
      'fc00::1',
      'fd12:3456::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.5',
      '::ffff:169.254.169.254',
      'not-an-ip',
      '',
    ]) {
      expect(isPublicIp(address), address).toBe(false);
    }
  });
});

describe('assertPublicHttpUrl', () => {
  it('accepts a public literal IP without any DNS lookup', async () => {
    const resolver = vi.fn(async () => [{ address: '10.0.0.1', family: 4 }]);
    const target = await assertPublicHttpUrl('https://93.184.216.34/', resolver);
    expect(target.addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
    expect(resolver).not.toHaveBeenCalled();
  });

  it('rejects private or reserved literal IP addresses', async () => {
    for (const url of [
      'http://127.0.0.1/',
      'http://10.1.2.3/',
      'http://172.16.5.4/',
      'http://192.168.0.10/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://[fe80::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://0.0.0.0/',
    ]) {
      await expectAppError(assertPublicHttpUrl(url, publicResolver()), { code: 'URL_NOT_ALLOWED', status: 400 });
    }
  });

  it('resolves public hostnames and deduplicates returned addresses', async () => {
    const resolver = vi.fn(async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
    ]);
    const target = await assertPublicHttpUrl('https://example.com', resolver);
    expect(resolver).toHaveBeenCalledWith('example.com');
    expect(target.addresses).toHaveLength(2);
  });

  it('blocks a public hostname when ANY resolved address is private (DNS rebinding / dual-homed)', async () => {
    const resolver = publicResolver([
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]);
    const error = await expectAppError(assertPublicHttpUrl('https://mixed.example.com', resolver), { code: 'URL_NOT_ALLOWED', status: 400 });
    expect(error.message).toMatch(/private, loopback or reserved/);
  });

  it('surfaces empty DNS answers as a host resolution error', async () => {
    await expect(assertPublicHttpUrl('https://nowhere.example.com', publicResolver([]))).rejects.toBeInstanceOf(HostResolutionError);
  });

  it('normalises hostnames before calling the resolver', async () => {
    const resolver = publicResolver();
    await assertPublicHttpUrl('https://EXAMPLE.com./', resolver);
    expect(resolver).toHaveBeenCalledWith('example.com');
  });
});

describe('assertSafeRedirect', () => {
  const current = new URL('https://example.com/start');

  it('resolves relative and same-site redirects against the current URL', async () => {
    const resolver = publicResolver();
    const relative = await assertSafeRedirect(current, '/next-page', resolver);
    expect(relative.url.toString()).toBe('https://example.com/next-page');
    const absolute = await assertSafeRedirect(current, 'https://cdn.example.com/landing', resolver);
    expect(absolute.url.toString()).toBe('https://cdn.example.com/landing');
  });

  it('blocks redirects to private addresses, internal hostnames, non-HTTP schemes and credentialed URLs', async () => {
    for (const location of [
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.5/',
      'http://localhost:8080/',
      'http://metadata.google.internal/computeMetadata/v1/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://user:pass@example.org/',
      'http://example.com:6379/',
    ]) {
      await expectAppError(assertSafeRedirect(current, location, publicResolver()), { code: 'URL_NOT_ALLOWED', status: 400 });
    }
  });

  it('blocks a redirect target whose DNS resolves to a private address', async () => {
    const resolver = vi.fn(async () => [{ address: '10.0.0.8', family: 4 }]);
    await expectAppError(assertSafeRedirect(current, 'https://internal-looking.example.org', resolver), {
      code: 'URL_NOT_ALLOWED',
      status: 400,
    });
  });

  it('rejects malformed redirect locations', async () => {
    await expectAppError(assertSafeRedirect(current, 'http://[::1', publicResolver()), { code: 'URL_NOT_ALLOWED', status: 400 });
  });
});
