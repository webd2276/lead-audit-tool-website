export class UpstreamHttpError extends Error {
  readonly status: number;
  readonly upstreamCode?: string;

  constructor(status: number, message: string, upstreamCode?: string) {
    super(message);
    this.name = 'UpstreamHttpError';
    this.status = status;
    this.upstreamCode = upstreamCode;
  }
}

export interface RetryOptions {
  /** Number of retries AFTER the first attempt. Default 3. */
  retries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Deterministic jitter source for tests; defaults to Math.random. */
  random?: () => number;
}

const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

export function isRetryableError(error: unknown): boolean {
  if (error instanceof UpstreamHttpError) {
    return [408, 425, 429, 500, 502, 503, 504].includes(error.status);
  }
  const candidate = error as { status?: unknown; code?: unknown; name?: unknown; message?: unknown; cause?: { code?: unknown } };
  if (candidate?.name === 'AppError') return false;
  if (typeof candidate?.status === 'number' && [408, 425, 429, 500, 502, 503, 504].includes(candidate.status)) {
    return true;
  }
  if (typeof candidate?.code === 'string' && RETRYABLE_NETWORK_CODES.has(candidate.code)) return true;
  const causeCode = candidate?.cause?.code;
  if (typeof causeCode === 'string' && RETRYABLE_NETWORK_CODES.has(causeCode)) return true;
  if (candidate?.name === 'TypeError' && typeof candidate?.message === 'string' && /fetch failed|network/i.test(candidate.message)) {
    return true;
  }
  if (candidate?.name === 'AbortError' || candidate?.name === 'TimeoutError') return true;
  return false;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Retry an async operation with exponential backoff and jitter for transient failures only. */
export async function withRetry<T>(operation: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const retries = options.retries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 300;
  const maxDelayMs = options.maxDelayMs ?? 8000;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (attempt === retries || !isRetryableError(error)) break;
      const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      const jitter = Math.floor(random() * Math.max(1, backoff * 0.25));
      await sleep(backoff + jitter);
    }
  }
  throw lastError;
}

const delay = defaultSleep;
export { delay };
