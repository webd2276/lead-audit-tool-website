import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';
import type { SessionInfo } from '../../shared/types';
import {
  getAdminConfig,
  getProductName,
  getSessionSecret,
  getSessionTtlSeconds,
  isSecureRequest,
} from './config';
import { randomToken, timingSafeEqualStrings } from './crypto';
import { AppError, configError, forbidden, unauthorized } from './errors';
import { logger } from './logger';
import { verifyPassword } from './password';
import { LoginRateLimiter } from './rate-limit';

export const SESSION_COOKIE = 'dw_session';
export const CSRF_COOKIE = 'dw_csrf';
export const OAUTH_STATE_COOKIE = 'dw_oauth_state';

const SESSION_ISSUER = 'digitalwave-prospect-ai';
const SESSION_AUDIENCE = 'dw-prospect-session';

export interface SessionPayload {
  email: string;
  role: 'admin';
  csrf: string;
  jti: string;
  exp: number;
  expiresAt: string;
}

export interface CreatedSession {
  token: string;
  csrf: string;
  expiresAt: string;
  maxAge: number;
}

// ── Cookies ─────────────────────────────────────────────────────────────────────
export interface CookieOptions {
  maxAge?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Lax' | 'Strict' | 'None';
  path?: string;
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const parts = [`${name}=${value}`, `Path=${options.path ?? '/'}`, `SameSite=${options.sameSite ?? 'Lax'}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.get('cookie') || '';
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const rawValue = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(rawValue);
    } catch {
      result[name] = rawValue;
    }
  }
  return result;
}

// ── Session tokens ──────────────────────────────────────────────────────────────
export async function createSession(email: string, csrf: string = randomToken(24)): Promise<CreatedSession> {
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch (error) {
    throw configError((error as Error).message, 'AUTH_NOT_CONFIGURED');
  }
  const ttl = getSessionTtlSeconds();
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ role: 'admin', csrf })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(email.trim().toLowerCase())
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setJti(randomToken(16))
    .setIssuedAt(now)
    .setExpirationTime(now + ttl)
    .sign(new TextEncoder().encode(secret));
  return { token, csrf, expiresAt: new Date((now + ttl) * 1000).toISOString(), maxAge: ttl };
}

export async function verifySessionToken(token: string): Promise<SessionPayload> {
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch (error) {
    throw configError((error as Error).message, 'AUTH_NOT_CONFIGURED');
  }
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
      issuer: SESSION_ISSUER,
      audience: SESSION_AUDIENCE,
    });
    const email = typeof payload.sub === 'string' ? payload.sub.toLowerCase() : '';
    const csrf = typeof payload.csrf === 'string' ? payload.csrf : '';
    const jti = typeof payload.jti === 'string' ? payload.jti : '';
    const exp = typeof payload.exp === 'number' ? payload.exp : 0;
    if (!email || !csrf || !jti || payload.role !== 'admin' || !exp) {
      throw unauthorized('Session token is invalid', 'INVALID_SESSION');
    }
    return { email, role: 'admin', csrf, jti, exp, expiresAt: new Date(exp * 1000).toISOString() };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof joseErrors.JWTExpired) {
      throw unauthorized('Your session has expired. Sign in again.', 'SESSION_EXPIRED');
    }
    throw unauthorized('Session token is invalid or expired. Sign in again.', 'INVALID_SESSION');
  }
}

export function buildSessionCookieHeaders(req: Request, session: CreatedSession): string[] {
  const secure = isSecureRequest(req);
  return [
    serializeCookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      secure,
      sameSite: 'Lax',
      maxAge: session.maxAge,
    }),
    serializeCookie(CSRF_COOKIE, session.csrf, {
      httpOnly: false,
      secure,
      sameSite: 'Lax',
      maxAge: session.maxAge,
    }),
  ];
}

export function buildClearSessionCookieHeaders(req: Request): string[] {
  const secure = isSecureRequest(req);
  return [
    serializeCookie(SESSION_COOKIE, '', { httpOnly: true, secure, sameSite: 'Lax', maxAge: 0 }),
    serializeCookie(CSRF_COOKIE, '', { httpOnly: false, secure, sameSite: 'Lax', maxAge: 0 }),
  ];
}

export function buildOAuthStateCookie(req: Request, nonce: string, maxAge = 600): string {
  return serializeCookie(OAUTH_STATE_COOKIE, nonce, {
    httpOnly: true,
    secure: isSecureRequest(req),
    sameSite: 'Lax',
    maxAge,
  });
}

export function buildClearOAuthStateCookie(req: Request): string {
  return serializeCookie(OAUTH_STATE_COOKIE, '', {
    httpOnly: true,
    secure: isSecureRequest(req),
    sameSite: 'Lax',
    maxAge: 0,
  });
}

// ── Request authentication / CSRF ───────────────────────────────────────────────
export async function requireSession(req: Request): Promise<SessionPayload> {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) throw unauthorized('Authentication required. Sign in to continue.');
  return verifySessionToken(token);
}

export function assertCsrf(req: Request, session: SessionPayload): void {
  const headerToken = req.headers.get('x-csrf-token') || '';
  const cookieToken = parseCookies(req)[CSRF_COOKIE] || '';
  if (!headerToken || !timingSafeEqualStrings(headerToken, session.csrf)) {
    throw forbidden('Security token is missing or invalid. Refresh the page and try again.', 'CSRF_FAILED');
  }
  if (cookieToken && !timingSafeEqualStrings(cookieToken, session.csrf)) {
    throw forbidden('Security token mismatch. Refresh the page and try again.', 'CSRF_FAILED');
  }
}

export function getClientIp(req: Request): string {
  const direct = req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-real-ip');
  if (direct) return direct.trim();
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return 'unknown';
}

// ── Login ───────────────────────────────────────────────────────────────────────
export const loginRateLimiter = new LoginRateLimiter();

export function resetLoginRateLimiterForTests(): void {
  loginRateLimiter.reset();
}

export async function loginWithPassword(emailInput: string, password: string, ip: string): Promise<CreatedSession> {
  const admin = getAdminConfig();
  if (!admin.configured || !admin.email || !admin.passwordHash) {
    const detail = admin.issue || `Missing configuration: ${admin.missing.join(', ')}`;
    throw configError(
      `Admin login is not configured. ${detail} Run "npm run admin:hash -- \\"your-password\\"" and set the environment variables.`,
      'ADMIN_NOT_CONFIGURED',
      { missing: admin.missing },
    );
  }

  const email = emailInput.trim().toLowerCase();
  const ipKey = `ip:${ip}`;
  const accountKey = `email:${email}`;
  const ipCheck = loginRateLimiter.check(ipKey);
  const accountCheck = loginRateLimiter.check(accountKey);
  if (!ipCheck.allowed || !accountCheck.allowed) {
    const retryAfter = Math.max(ipCheck.retryAfterSeconds, accountCheck.retryAfterSeconds, 1);
    throw new AppError(
      429,
      'LOGIN_RATE_LIMITED',
      `Too many failed sign-in attempts. Try again in ${Math.max(1, Math.ceil(retryAfter / 60))} minute(s).`,
      { retry_after_seconds: retryAfter },
    );
  }

  // Always run the scrypt verification so unknown emails and wrong passwords take comparable time.
  const passwordValid = await verifyPassword(password, admin.passwordHash);
  if (!(passwordValid && email === admin.email)) {
    loginRateLimiter.recordFailure(ipKey);
    loginRateLimiter.recordFailure(accountKey);
    logger.warn('Failed sign-in attempt', { ip });
    throw unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS');
  }

  loginRateLimiter.reset(accountKey);
  loginRateLimiter.reset(ipKey);
  const session = await createSession(admin.email);
  logger.info('Admin signed in', { email: admin.email });
  return session;
}

export function buildSessionInfo(session: { email: string; csrf: string; expiresAt: string }): SessionInfo {
  return {
    user: { email: session.email, role: 'admin' },
    expires_at: session.expiresAt,
    csrf_token: session.csrf,
    app_name: getProductName(),
  };
}
