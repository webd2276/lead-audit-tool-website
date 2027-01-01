export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/** Simple in-memory fixed-window limiter. Suitable for per-instance limits; see README for multi-instance notes. */
export class FixedWindowLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private lastCleanup = Date.now();

  consume(key: string, limit: number, windowMs: number, now = Date.now()): RateLimitResult {
    this.cleanup(now);
    const existing = this.hits.get(key);
    if (!existing || existing.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, remaining: Math.max(0, limit - 1), retryAfterSeconds: 0 };
    }
    if (existing.count >= limit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
      };
    }
    existing.count += 1;
    return { allowed: true, remaining: Math.max(0, limit - existing.count), retryAfterSeconds: 0 };
  }

  reset(key?: string) {
    if (key) this.hits.delete(key);
    else this.hits.clear();
  }

  private cleanup(now: number) {
    if (now - this.lastCleanup < 60_000) return;
    this.lastCleanup = now;
    for (const [key, entry] of this.hits) {
      if (entry.resetAt <= now) this.hits.delete(key);
    }
  }
}

interface LoginAttempt {
  failures: number[];
  lockedUntil: number;
}

/** Failed-login limiter: 5 failures inside 15 minutes lock the key for 15 minutes. */
export class LoginRateLimiter {
  private readonly attempts = new Map<string, LoginAttempt>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly lockMs: number;

  constructor(options: { maxFailures?: number; windowMs?: number; lockMs?: number } = {}) {
    this.maxFailures = options.maxFailures ?? 5;
    this.windowMs = options.windowMs ?? 15 * 60_000;
    this.lockMs = options.lockMs ?? 15 * 60_000;
  }

  check(key: string, now = Date.now()): RateLimitResult {
    const attempt = this.attempts.get(key);
    if (!attempt) return { allowed: true, remaining: this.maxFailures, retryAfterSeconds: 0 };
    if (attempt.lockedUntil > now) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((attempt.lockedUntil - now) / 1000)),
      };
    }
    attempt.failures = attempt.failures.filter((timestamp) => timestamp > now - this.windowMs);
    if (attempt.failures.length === 0) this.attempts.delete(key);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxFailures - attempt.failures.length),
      retryAfterSeconds: 0,
    };
  }

  recordFailure(key: string, now = Date.now()): RateLimitResult {
    const attempt = this.attempts.get(key) ?? { failures: [], lockedUntil: 0 };
    attempt.failures = attempt.failures.filter((timestamp) => timestamp > now - this.windowMs);
    attempt.failures.push(now);
    if (attempt.failures.length >= this.maxFailures) {
      attempt.lockedUntil = now + this.lockMs;
      attempt.failures = [];
    }
    this.attempts.set(key, attempt);
    return this.check(key, now);
  }

  reset(key?: string) {
    if (key) this.attempts.delete(key);
    else this.attempts.clear();
  }
}
