import { ZodError, type ZodTypeAny, type z } from 'zod';
import type { ApiResponse } from '../../shared/types';
import { assertCsrf, requireSession, type SessionPayload } from './auth';
import { AppError, badRequest, payloadTooLarge, tooManyRequests } from './errors';
import { logger } from './logger';
import { FixedWindowLimiter } from './rate-limit';

const baseLimiter = new FixedWindowLimiter();

// ── Envelope helpers ────────────────────────────────────────────────────────────
/** Build response headers while preserving multiple Set-Cookie values (plain object spread would drop them). */
function responseHeaders(extraHeaders?: HeadersInit): Headers {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (!extraHeaders) return headers;
  const source = new Headers(extraHeaders);
  const cookies = typeof source.getSetCookie === 'function' ? source.getSetCookie() : [];
  source.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') return;
    headers.set(key, value);
  });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return headers;
}

export function ok<T>(data: T, status = 200, extraHeaders?: HeadersInit): Response {
  const body: ApiResponse<T> = { success: true, data, error: null };
  return new Response(JSON.stringify(body), { status, headers: responseHeaders(extraHeaders) });
}

export function fail(
  code: string,
  message: string,
  status: number,
  details?: unknown,
  extraHeaders?: HeadersInit,
): Response {
  const body: ApiResponse<never> = {
    success: false,
    data: null,
    error: { code, message, ...(details !== undefined ? { details } : {}) },
  };
  return new Response(JSON.stringify(body), { status, headers: responseHeaders(extraHeaders) });
}

export function redirectResponse(location: string, status = 302, cookies: string[] = []): Response {
  const headers = new Headers({
    Location: location,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  for (const cookie of cookies) headers.append('Set-Cookie', cookie);
  return new Response(null, { status, headers });
}

function formatZodIssues(error: ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.join('.') || '(root)',
    message: issue.message,
  }));
}

/** Convert any thrown value into a safe API error response. Never leaks stack traces or secrets. */
export function errorToResponse(error: unknown): Response {
  if (error instanceof ZodError) {
    return fail('VALIDATION_ERROR', 'Some fields are invalid. Review the highlighted input and try again.', 400, formatZodIssues(error));
  }
  if (error instanceof AppError) {
    if (error.status >= 500) {
      logger.error('API request failed', { code: error.code, status: error.status, message: error.message });
    }
    return fail(error.code, error.expose ? error.message : 'Request could not be completed', error.status, error.details);
  }
  if (error instanceof SyntaxError) {
    return fail('INVALID_JSON', 'Request body must be valid JSON.', 400);
  }
  logger.error('Unhandled API error', { error });
  return fail('INTERNAL_ERROR', 'Something went wrong on the server. Please try again.', 500);
}

function ensureNoStore(response: Response): Response {
  if (response.headers.has('Cache-Control')) response.headers.set('Cache-Control', 'no-store');
  else response.headers.set('Cache-Control', 'no-store');
  response.headers.set('X-Content-Type-Options', 'nosniff');
  return response;
}

// ── Rate limiting ───────────────────────────────────────────────────────────────
export function enforceRateLimit(scope: string, identifier: string, limit: number, windowMs: number): void {
  const result = baseLimiter.consume(`${scope}:${identifier}`, limit, windowMs);
  if (!result.allowed) {
    throw tooManyRequests('Too many requests. Please wait a moment and try again.', 'RATE_LIMITED', {
      retry_after_seconds: result.retryAfterSeconds,
    });
  }
}

export function resetApiRateLimitsForTests(): void {
  baseLimiter.reset();
}

// ── Body parsing ────────────────────────────────────────────────────────────────
export interface ReadJsonOptions {
  maxBytes?: number;
}

export async function readJson<TSchema extends ZodTypeAny>(
  req: Request,
  schema: TSchema,
  options: ReadJsonOptions = {},
): Promise<z.infer<TSchema>> {
  const contentType = (req.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Requests with a body must use Content-Type: application/json.');
  }
  const maxBytes = options.maxBytes ?? 1024 * 1024;
  const declaredLength = Number(req.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw payloadTooLarge('Request body is too large.');
  }
  const text = await req.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw payloadTooLarge('Request body is too large.');
  }
  if (!text.trim()) throw badRequest('Request body is required.', 'EMPTY_BODY');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw badRequest('Request body must be valid JSON.', 'INVALID_JSON');
  }
  return schema.parse(parsed);
}

export function queryObject(url: URL): Record<string, string> {
  const result: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    if (!(key in result)) result[key] = value;
  });
  return result;
}

export function requireMethod(req: Request, allowed: string[]): string {
  const method = req.method.toUpperCase();
  if (!allowed.includes(method)) {
    throw new AppError(405, 'METHOD_NOT_ALLOWED', `Method ${method} is not allowed. Use ${allowed.join(', ')}.`);
  }
  return method;
}

// ── Handler wrappers ────────────────────────────────────────────────────────────
export interface AuthedContext {
  req: Request;
  session: SessionPayload;
  url: URL;
}

export interface PublicContext {
  req: Request;
  url: URL;
}

type AuthedHandler = (context: AuthedContext) => Promise<Response> | Response;
type PublicHandler = (context: PublicContext) => Promise<Response> | Response;

export interface WithAuthOptions {
  /** Skip CSRF check for mutating methods (rare; avoid). */
  skipCsrf?: boolean;
  /** Optional per-route rate limit in addition to the global authenticated limit. */
  rateLimit?: { scope: string; limit: number; windowMs: number };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function withAuth(handler: AuthedHandler, options: WithAuthOptions = {}) {
  return async (req: Request, _context?: unknown): Promise<Response> => {
    try {
      const session = await requireSession(req);
      const method = req.method.toUpperCase();
      if (!SAFE_METHODS.has(method) && !options.skipCsrf) assertCsrf(req, session);
      enforceRateLimit('api', session.email, 900, 60_000);
      if (options.rateLimit) {
        enforceRateLimit(options.rateLimit.scope, session.email, options.rateLimit.limit, options.rateLimit.windowMs);
      }
      const response = await handler({ req, session, url: new URL(req.url) });
      return ensureNoStore(response);
    } catch (error) {
      return errorToResponse(error);
    }
  };
}

export function withPublic(handler: PublicHandler) {
  return async (req: Request, _context?: unknown): Promise<Response> => {
    try {
      const response = await handler({ req, url: new URL(req.url) });
      return ensureNoStore(response);
    } catch (error) {
      return errorToResponse(error);
    }
  };
}

/** Wrap non-API responses (redirects) while still converting thrown errors to JSON. */
export function withPublicRaw(handler: PublicHandler) {
  return async (req: Request, _context?: unknown): Promise<Response> => {
    try {
      return ensureNoStore(await handler({ req, url: new URL(req.url) }));
    } catch (error) {
      return errorToResponse(error);
    }
  };
}
