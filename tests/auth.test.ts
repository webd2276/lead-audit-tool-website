import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import {
  CSRF_COOKIE,
  SESSION_COOKIE,
  assertCsrf,
  buildClearSessionCookieHeaders,
  buildSessionCookieHeaders,
  buildSessionInfo,
  createSession,
  loginRateLimiter,
  loginWithPassword,
  parseCookies,
  requireSession,
  resetLoginRateLimiterForTests,
  serializeCookie,
  verifySessionToken,
} from '../netlify/lib/auth';
import { getAdminConfig, getSessionSecret } from '../netlify/lib/config';
import { encryptSecret, decryptSecret, timingSafeEqualStrings } from '../netlify/lib/crypto';
import { hashPassword, isSupportedPasswordHash, validatePasswordStrength, verifyPassword } from '../netlify/lib/password';
import {
  TEST_ADMIN_EMAIL,
  TEST_ADMIN_PASSWORD,
  TEST_SESSION_SECRET,
  apiRequest,
  configureAdminEnv,
  expectAppError,
} from './helpers';

const SESSION_ISSUER = 'digitalwave-prospect-ai';
const SESSION_AUDIENCE = 'dw-prospect-session';

async function signExpiredSession(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ role: 'admin', csrf: 'csrf-expired-token' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(TEST_ADMIN_EMAIL)
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setJti('expired-jti')
    .setIssuedAt(now - 7200)
    .setExpirationTime(now - 3600)
    .sign(new TextEncoder().encode(TEST_SESSION_SECRET));
}

describe('password hashing', () => {
  it('hashes with scrypt and verifies only the correct password', async () => {
    const hash = await hashPassword('Correct-Horse-99!');
    expect(hash.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(hash).not.toContain('Correct-Horse-99!');
    expect(isSupportedPasswordHash(hash)).toBe(true);
    expect(await verifyPassword('Correct-Horse-99!', hash)).toBe(true);
    expect(await verifyPassword('correct-horse-99!', hash)).toBe(false);
    expect(await verifyPassword('', hash)).toBe(false);
  });

  it('produces a different salt for every hash of the same password', async () => {
    const first = await hashPassword('Same-Password-123!');
    const second = await hashPassword('Same-Password-123!');
    expect(first).not.toBe(second);
    expect(await verifyPassword('Same-Password-123!', first)).toBe(true);
    expect(await verifyPassword('Same-Password-123!', second)).toBe(true);
  });

  it('rejects malformed or unsupported stored hashes instead of throwing', async () => {
    expect(isSupportedPasswordHash('plaintext-password')).toBe(false);
    expect(isSupportedPasswordHash('scrypt$notanumber$8$1$c2FsdA$aGFzaA')).toBe(false);
    expect(await verifyPassword('anything', 'scrypt$1$2$3$bad')).toBe(false);
  });

  it('enforces the admin provisioning password policy', () => {
    expect(validatePasswordStrength('short')).toMatch(/at least 12/);
    expect(validatePasswordStrength('alllowercaseonly')).toMatch(/three of/);
    expect(validatePasswordStrength('LongEnough1!Pass')).toBeNull();
  });
});

describe('session tokens and cookies', () => {
  beforeAll(async () => {
    await configureAdminEnv();
  });

  beforeEach(() => {
    process.env.AUTH_SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.ADMIN_EMAIL = TEST_ADMIN_EMAIL;
  });

  it('creates and verifies a signed session with CSRF and expiry claims', async () => {
    const session = await createSession(TEST_ADMIN_EMAIL.toUpperCase());
    expect(session.token.split('.')).toHaveLength(3);
    expect(session.csrf.length).toBeGreaterThanOrEqual(24);
    const payload = await verifySessionToken(session.token);
    expect(payload.email).toBe(TEST_ADMIN_EMAIL);
    expect(payload.role).toBe('admin');
    expect(payload.csrf).toBe(session.csrf);
    expect(payload.expiresAt).toBe(session.expiresAt);
    expect(payload.jti.length).toBeGreaterThan(8);
    expect(new Date(session.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('rejects tampered tokens, tokens signed with another secret, and expired tokens', async () => {
    const session = await createSession(TEST_ADMIN_EMAIL);
    const [header, body, signature] = session.token.split('.');
    const tampered = `${header}.${body}.${signature.slice(0, -4)}AAAA`;
    await expectAppError(verifySessionToken(tampered), { code: 'INVALID_SESSION', status: 401 });

    const forged = await new SignJWT({ role: 'admin', csrf: 'x' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(TEST_ADMIN_EMAIL)
      .setIssuer(SESSION_ISSUER)
      .setAudience(SESSION_AUDIENCE)
      .setJti('forged')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('a-completely-different-secret-value-0123456789'));
    await expectAppError(verifySessionToken(forged), { code: 'INVALID_SESSION', status: 401 });

    await expectAppError(verifySessionToken(await signExpiredSession()), { code: 'SESSION_EXPIRED', status: 401 });
    await expectAppError(verifySessionToken('not-a-jwt'), { code: 'INVALID_SESSION', status: 401 });
  });

  it('fails closed when the session secret is missing or too short', async () => {
    process.env.AUTH_SESSION_SECRET = 'too-short';
    expect(() => getSessionSecret()).toThrow(/minimum 32/i);
    await expectAppError(createSession(TEST_ADMIN_EMAIL), { code: 'AUTH_NOT_CONFIGURED', status: 503 });
    await expectAppError(verifySessionToken('a.b.c'), { code: 'AUTH_NOT_CONFIGURED', status: 503 });
  });

  it('serialises cookies with the expected security flags', () => {
    const cookie = serializeCookie(SESSION_COOKIE, 'abc', { httpOnly: true, secure: true, sameSite: 'Lax', maxAge: 3600 });
    expect(cookie).toContain('dw_session=abc');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=3600');
    const cleared = serializeCookie(SESSION_COOKIE, '', { httpOnly: true, maxAge: 0 });
    expect(cleared).toContain('Max-Age=0');
    expect(cleared).not.toContain('Secure');
  });

  it('marks the session cookie HttpOnly and Secure on HTTPS, and never exposes the session to scripts', async () => {
    const session = await createSession(TEST_ADMIN_EMAIL);
    const httpsRequest = apiRequest('/api/auth/session');
    const cookies = buildSessionCookieHeaders(httpsRequest, session);
    expect(cookies).toHaveLength(2);
    const sessionCookie = cookies.find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`))!;
    const csrfCookie = cookies.find((cookie) => cookie.startsWith(`${CSRF_COOKIE}=`))!;
    expect(sessionCookie).toContain('HttpOnly');
    expect(sessionCookie).toContain('Secure');
    expect(sessionCookie).toContain('SameSite=Lax');
    expect(sessionCookie).toContain(`Max-Age=${session.maxAge}`);
    // The CSRF cookie must be readable by the frontend to echo it in the X-CSRF-Token header.
    expect(csrfCookie).not.toContain('HttpOnly');
    expect(csrfCookie).toContain('Secure');
    expect(csrfCookie).toContain(`dw_csrf=${session.csrf}`);

    // Local HTTP development (non-hosted, http:// APP_URL) must not set Secure or browsers drop the cookie.
    const previousUrl = process.env.APP_URL;
    process.env.APP_URL = 'http://localhost:8888';
    const localCookies = buildSessionCookieHeaders(new Request('http://localhost:8888/api/auth/login'), session);
    expect(localCookies.find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`))!).not.toContain('Secure');
    process.env.APP_URL = previousUrl;

    const cleared = buildClearSessionCookieHeaders(httpsRequest);
    expect(cleared.every((cookie) => cookie.includes('Max-Age=0'))).toBe(true);
    expect(cleared.find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`))!).toContain('HttpOnly');
  });

  it('parses cookies safely and ignores malformed escape sequences', () => {
    const parsed = parseCookies(new Request('https://x.test', { headers: { Cookie: 'dw_session=abc.def.ghi; dw_csrf=tok%2Bvalue; broken=%E0%A4%A; =nameless' } }));
    expect(parsed.dw_session).toBe('abc.def.ghi');
    expect(parsed.dw_csrf).toBe('tok+value');
    expect(parsed.broken).toBe('%E0%A4%A');
    expect(Object.keys(parsed)).not.toContain('');
  });
});

describe('CSRF protection', () => {
  beforeAll(async () => {
    await configureAdminEnv();
  });

  it('accepts a matching header token and a missing or matching CSRF cookie', async () => {
    const session = await createSession(TEST_ADMIN_EMAIL);
    const payload = await verifySessionToken(session.token);
    expect(() => assertCsrf(apiRequest('/api/leads', { method: 'POST', csrf: session.csrf }), payload)).not.toThrow();
    expect(() =>
      assertCsrf(apiRequest('/api/leads', { method: 'POST', csrf: session.csrf, cookie: `dw_csrf=${session.csrf}` }), payload),
    ).not.toThrow();
  });

  it('rejects missing, mismatched, or cookie-tampered CSRF tokens with 403 CSRF_FAILED', async () => {
    const session = await createSession(TEST_ADMIN_EMAIL);
    const payload = await verifySessionToken(session.token);
    await expectAppError(() => assertCsrf(apiRequest('/api/leads', { method: 'POST' }), payload), { code: 'CSRF_FAILED', status: 403 });
    await expectAppError(() => assertCsrf(apiRequest('/api/leads', { method: 'POST', csrf: 'wrong-token' }), payload), { code: 'CSRF_FAILED', status: 403 });
    await expectAppError(
      () => assertCsrf(apiRequest('/api/leads', { method: 'POST', csrf: session.csrf, cookie: 'dw_csrf=different' }), payload),
      { code: 'CSRF_FAILED', status: 403 },
    );
  });

  it('requires a valid session cookie before CSRF is evaluated', async () => {
    await expectAppError(requireSession(apiRequest('/api/leads')), { code: 'UNAUTHENTICATED', status: 401 });
    const session = await createSession(TEST_ADMIN_EMAIL);
    const verified = await requireSession(apiRequest('/api/leads', { cookie: `dw_session=${session.token}` }));
    expect(verified.email).toBe(TEST_ADMIN_EMAIL);
    expect(verified.csrf).toBe(session.csrf);
  });
});

describe('login, rate limiting and admin configuration', () => {
  beforeAll(async () => {
    await configureAdminEnv();
  });

  beforeEach(() => {
    resetLoginRateLimiterForTests();
    process.env.AUTH_SESSION_SECRET = TEST_SESSION_SECRET;
    process.env.ADMIN_EMAIL = TEST_ADMIN_EMAIL;
  });

  it('signs in with the configured admin credentials', async () => {
    const session = await loginWithPassword(TEST_ADMIN_EMAIL.toUpperCase(), TEST_ADMIN_PASSWORD, '203.0.113.10');
    const payload = await verifySessionToken(session.token);
    expect(payload.email).toBe(TEST_ADMIN_EMAIL);
    expect(loginRateLimiter.check('ip:203.0.113.10').remaining).toBe(5);
  });

  it('rejects wrong passwords and unknown emails with the same generic error', async () => {
    const wrongPassword = await expectAppError(loginWithPassword(TEST_ADMIN_EMAIL, 'wrong-password', '203.0.113.11'), {
      code: 'INVALID_CREDENTIALS',
      status: 401,
    });
    const unknownEmail = await expectAppError(loginWithPassword('someone@else.test', TEST_ADMIN_PASSWORD, '203.0.113.12'), {
      code: 'INVALID_CREDENTIALS',
      status: 401,
    });
    expect(wrongPassword.message).toBe(unknownEmail.message);
  });

  it('locks out an IP after five failed attempts even if the next password is correct', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expectAppError(loginWithPassword(TEST_ADMIN_EMAIL, `wrong-${attempt}`, '203.0.113.20'), { code: 'INVALID_CREDENTIALS' });
    }
    const locked = await expectAppError(loginWithPassword(TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD, '203.0.113.20'), {
      code: 'LOGIN_RATE_LIMITED',
      status: 429,
    });
    expect(locked.message).toMatch(/Too many failed sign-in attempts/);
    // The IP limiter is locked independently from other IPs.
    expect(loginRateLimiter.check('ip:203.0.113.20').allowed).toBe(false);
    expect(loginRateLimiter.check('ip:203.0.113.21').allowed).toBe(true);
    // Failed attempts also lock the account key so another IP cannot keep guessing the password.
    await expectAppError(loginWithPassword(TEST_ADMIN_EMAIL, TEST_ADMIN_PASSWORD, '203.0.113.21'), {
      code: 'LOGIN_RATE_LIMITED',
      status: 429,
    });
  });

  it('reports missing admin configuration instead of allowing any default password', async () => {
    delete process.env.ADMIN_PASSWORD_HASH;
    expect(getAdminConfig().configured).toBe(false);
    await expectAppError(loginWithPassword(TEST_ADMIN_EMAIL, 'anything', '203.0.113.30'), { code: 'ADMIN_NOT_CONFIGURED', status: 503 });
    process.env.ADMIN_PASSWORD_HASH = await hashPassword(TEST_ADMIN_PASSWORD);
    expect(getAdminConfig().configured).toBe(true);
  });

  it('builds the public session info shape without leaking secrets', async () => {
    const session = await createSession(TEST_ADMIN_EMAIL);
    const info = buildSessionInfo({ email: TEST_ADMIN_EMAIL, csrf: session.csrf, expiresAt: session.expiresAt });
    expect(info).toEqual({
      user: { email: TEST_ADMIN_EMAIL, role: 'admin' },
      expires_at: session.expiresAt,
      csrf_token: session.csrf,
      app_name: 'DigitalWave Prospect AI',
    });
    expect(JSON.stringify(info)).not.toContain(TEST_SESSION_SECRET);
  });
});

describe('token encryption primitives', () => {
  beforeAll(() => {
    process.env.TOKEN_ENCRYPTION_KEY = 'test-encryption-key-0123456789abcdef0123456789abcdef';
  });

  it('encrypts with AES-256-GCM using a random IV and decrypts back', () => {
    const plaintext = JSON.stringify({ refresh_token: 'secret-refresh-token', email: 'agency@example.test' });
    const first = encryptSecret(plaintext);
    const second = encryptSecret(plaintext);
    expect(first).not.toBe(second);
    expect(first.startsWith('v1.')).toBe(true);
    expect(first).not.toContain('secret-refresh-token');
    expect(first.split('.')).toHaveLength(4);
    expect(decryptSecret(first)).toBe(plaintext);
    expect(decryptSecret(second)).toBe(plaintext);
  });

  it('rejects tampered ciphertext and missing keys', () => {
    const encrypted = encryptSecret('sensitive');
    const parts = encrypted.split('.');
    const tamperedTag = Buffer.from(parts[2], 'base64url');
    tamperedTag[0] ^= 0xff;
    expect(() => decryptSecret(['v1', parts[1], tamperedTag.toString('base64url'), parts[3]].join('.'))).toThrow();
    expect(() => decryptSecret('not-encrypted')).toThrow(/Unsupported/);
    const previous = process.env.TOKEN_ENCRYPTION_KEY;
    process.env.TOKEN_ENCRYPTION_KEY = 'short';
    expect(() => encryptSecret('x')).toThrow(/TOKEN_ENCRYPTION_KEY/);
    expect(() => decryptSecret(encrypted)).toThrow(/TOKEN_ENCRYPTION_KEY/);
    process.env.TOKEN_ENCRYPTION_KEY = previous;
  });

  it('compares tokens in constant time without throwing on length mismatch', () => {
    expect(timingSafeEqualStrings('abc', 'abc')).toBe(true);
    expect(timingSafeEqualStrings('abc', 'abd')).toBe(false);
    expect(timingSafeEqualStrings('abc', 'abcdef')).toBe(false);
  });
});
