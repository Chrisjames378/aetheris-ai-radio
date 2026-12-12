export type ContinuityState = 'playing' | 'degraded' | 'recovering' | 'fallback' | 'stopped';
export type ContinuityEvent = 'stream-stalled' | 'stream-error' | 'retry-started' | 'retry-succeeded' | 'retry-exhausted' | 'operator-stop';
export interface ContinuitySnapshot { state: ContinuityState; consecutiveFailures: number; lastError?: string; }
export function reduceContinuity(snapshot: ContinuitySnapshot, event: ContinuityEvent, error?: string): ContinuitySnapshot {
  if (event === 'operator-stop') return { ...snapshot, state: 'stopped' };
  if (snapshot.state === 'stopped') return snapshot;
  switch (event) {
    case 'stream-stalled':
    case 'stream-error':
      return { state: 'degraded', consecutiveFailures: snapshot.consecutiveFailures + 1, ...(error ? { lastError: error.slice(0, 240) } : {}) };
    case 'retry-started':
      return { ...snapshot, state: 'recovering' };
    case 'retry-succeeded':
      return { state: 'playing', consecutiveFailures: 0 };
    case 'retry-exhausted':
      return { ...snapshot, state: 'fallback' };
  }
}
export function shouldAttemptReconnect(snapshot: ContinuitySnapshot, maxAttempts = 5): boolean {
  return Number.isInteger(maxAttempts) && maxAttempts > 0 && snapshot.state !== 'stopped' && snapshot.state !== 'fallback' && snapshot.consecutiveFailures < maxAttempts;
}
