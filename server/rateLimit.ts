import type { RequestHandler } from 'express';

interface WindowEntry {
  count: number;
  resetAt: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
}

/**
 * Lightweight per-process fixed-window limiter for public AI endpoints.
 * Use a shared store (for example Redis) when running multiple app instances.
 */
export class FixedWindowRateLimiter {
  private readonly windows = new Map<string, WindowEntry>();
  private operations = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 10_000
  ) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('Rate limit must be a positive integer.');
    if (!Number.isFinite(windowMs) || windowMs < 1) throw new Error('Rate-limit window must be positive.');
  }

  consume(key: string): RateLimitDecision {
    const now = this.now();
    let entry = this.windows.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(key, entry);
    }

    const allowed = entry.count < this.limit;
    if (allowed) entry.count += 1;

    this.operations += 1;
    if (this.operations % 256 === 0 || this.windows.size > this.maxKeys) {
      for (const [storedKey, value] of this.windows) {
        if (value.resetAt <= now || this.windows.size > this.maxKeys) {
          this.windows.delete(storedKey);
        }
      }
    }

    return {
      allowed,
      limit: this.limit,
      remaining: Math.max(0, this.limit - entry.count),
      resetAt: entry.resetAt,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
}

export function createIpRateLimiter(
  limit: number,
  windowMs: number,
  message = 'Too many requests. Please wait before trying again.'
): RequestHandler {
  const limiter = new FixedWindowRateLimiter(limit, windowMs);
  return (req, res, next) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const decision = limiter.consume(key);
    res.setHeader('RateLimit-Limit', String(decision.limit));
    res.setHeader('RateLimit-Remaining', String(decision.remaining));
    res.setHeader('RateLimit-Reset', String(Math.ceil(decision.resetAt / 1000)));
    if (!decision.allowed) {
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: message,
        retryAfterSeconds: decision.retryAfterSeconds,
      });
      return;
    }
    next();
  };
}
