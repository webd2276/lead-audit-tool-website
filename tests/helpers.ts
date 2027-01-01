import { expect } from 'vitest';
import { hashPassword } from '../netlify/lib/password';
import type { ApiResponse } from '../shared/types';

export const TEST_ADMIN_EMAIL = 'admin@digitalwave.test';
export const TEST_ADMIN_PASSWORD = 'Test-Password-123!';
export const TEST_SESSION_SECRET = 'test-session-secret-0123456789abcdef0123456789abcdef';
export const TEST_ENCRYPTION_KEY = 'test-encryption-key-0123456789abcdef0123456789abcdef';
export const TEST_APP_URL = 'https://app.digitalwave.test';

/** Environment variables that must be present for most backend tests. Does not touch the admin hash. */
export function applyBaseEnv(): void {
  process.env.AUTH_SESSION_SECRET = TEST_SESSION_SECRET;
  process.env.TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  process.env.ADMIN_EMAIL = TEST_ADMIN_EMAIL;
  process.env.APP_URL = TEST_APP_URL;
  process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_REDIRECT_URI = 'https://app.digitalwave.test/api/gmail/callback';
  process.env.AI_PROVIDER = 'none';
  delete process.env.NETLIFY;
  delete process.env.AWS_LAMBDA_FUNCTION_NAME;
  delete process.env.AWS_EXECUTION_ENV;
  delete process.env.DATABASE_PROVIDER;
  delete process.env.AGENCY_PORTFOLIO_URL;
  delete process.env.AGENCY_NAME;
}

let cachedHash: string | null = null;

/** Hash the standard test admin password once per worker (scrypt is intentionally slow). */
export async function getTestPasswordHash(): Promise<string> {
  if (!cachedHash) cachedHash = await hashPassword(TEST_ADMIN_PASSWORD);
  return cachedHash;
}

export async function configureAdminEnv(): Promise<string> {
  applyBaseEnv();
  const hash = await getTestPasswordHash();
  process.env.ADMIN_PASSWORD_HASH = hash;
  return hash;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  cookie?: string;
  csrf?: string;
  headers?: Record<string, string>;
}

/** Build an absolute API Request. Defaults to an HTTPS origin so cookie Secure flags can be asserted. */
export function apiRequest(path: string, options: RequestOptions = {}): Request {
  const headers = new Headers(options.headers);
  if (options.body !== undefined) headers.set('Content-Type', 'application/json');
  if (options.cookie) headers.set('Cookie', options.cookie);
  if (options.csrf) headers.set('X-CSRF-Token', options.csrf);
  return new Request(`https://app.digitalwave.test${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

export interface Envelope<T = unknown> {
  success: boolean;
  data: T | null;
  error: { code: string; message: string; details?: unknown } | null;
}

export async function readEnvelope<T = unknown>(response: Response): Promise<Envelope<T>> {
  const payload = (await response.json()) as Envelope<T>;
  expect(payload).toHaveProperty('success');
  expect(payload).toHaveProperty('data');
  expect(payload).toHaveProperty('error');
  return payload;
}

/** Convert Set-Cookie headers from a login response into a Cookie header value. */
export function cookieHeaderFromResponse(response: Response): string {
  const setCookies = response.headers.getSetCookie();
  const pairs = setCookies.map((cookie) => cookie.split(';')[0]).filter((pair) => pair.includes('='));
  return pairs.join('; ');
}

export function getSetCookie(response: Response, name: string): string | undefined {
  return response.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`));
}

/** Read the csrf token value from the non-HttpOnly cookie. */
export function csrfFromResponse(response: Response): string {
  const cookie = getSetCookie(response, 'dw_csrf');
  if (!cookie) return '';
  const value = cookie.split(';')[0].slice('dw_csrf='.length);
  return decodeURIComponent(value);
}

/** Expect a promise to reject with a thrown value exposing status/code (AppError-compatible). */
export async function expectAppError(
  promise: Promise<unknown> | (() => unknown),
  expected: { code?: string; status?: number } = {},
): Promise<{ code?: string; status?: number; message: string }> {
  let caught: unknown;
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (error) {
    caught = error;
  }
  expect(caught, 'expected the call to throw').toBeInstanceOf(Error);
  const error = caught as { code?: string; status?: number; message: string };
  if (expected.code !== undefined) expect(error.code).toBe(expected.code);
  if (expected.status !== undefined) expect(error.status).toBe(expected.status);
  return error;
}

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
