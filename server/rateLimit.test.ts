import assert from 'node:assert/strict';
import test from 'node:test';
import { FixedWindowRateLimiter } from './rateLimit.ts';

test('allows requests up to the configured limit and rejects the next request', () => {
  let now = 1_000;
  const limiter = new FixedWindowRateLimiter(2, 10_000, () => now);
  assert.equal(limiter.consume('client-a').allowed, true);
  assert.equal(limiter.consume('client-a').remaining, 0);
  const rejected = limiter.consume('client-a');
  assert.equal(rejected.allowed, false);
  assert.equal(rejected.retryAfterSeconds, 10);
  now += 10_001;
  assert.equal(limiter.consume('client-a').allowed, true);
});

test('keeps independent clients in separate rate-limit buckets', () => {
  const limiter = new FixedWindowRateLimiter(1, 5_000, () => 50_000);
  assert.equal(limiter.consume('client-a').allowed, true);
  assert.equal(limiter.consume('client-b').allowed, true);
  assert.equal(limiter.consume('client-a').allowed, false);
});

test('does not consume quota for a rejected request', () => {
  const limiter = new FixedWindowRateLimiter(1, 5_000, () => 50_000);
  assert.equal(limiter.consume('client-a').remaining, 0);
  const rejected = limiter.consume('client-a');
  assert.equal(rejected.remaining, 0);
  assert.equal(limiter.consume('client-a').allowed, false);
});

test('bounds stored client keys when many unique clients arrive', () => {
  const limiter = new FixedWindowRateLimiter(1, 5_000, () => 50_000, 2);
  assert.equal(limiter.consume('client-a').allowed, true);
  assert.equal(limiter.consume('client-b').allowed, true);
  assert.equal(limiter.consume('client-c').allowed, true);
  // The limiter evicts old buckets to keep memory bounded under key churn.
  assert.equal(limiter.consume('client-c').allowed, false);
  assert.equal(limiter.consume('client-a').allowed, true);
});
