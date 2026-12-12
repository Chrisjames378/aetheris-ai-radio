export const MAX_STREAM_RECONNECT_ATTEMPTS = 5;
const BASE_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 16_000;

/** Returns null after the automatic retry budget is exhausted. Attempts are 1-based. */
export function getStreamReconnectDelayMs(attempt: number): number | null {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_STREAM_RECONNECT_ATTEMPTS) {
    return null;
  }
  return Math.min(MAX_RECONNECT_DELAY_MS, BASE_RECONNECT_DELAY_MS * 2 ** (attempt - 1));
}

/** Counts audio blocks discarded after the renderer exceeds its bounded catch-up window. */
export function getDroppedRenderBlockCount(
  nowMs: number,
  nextTickMs: number,
  blockMs: number,
  maxLatenessBlocks = 4
): number {
  if (!Number.isFinite(nowMs) || !Number.isFinite(nextTickMs) || !Number.isFinite(blockMs) || blockMs <= 0) return 0;
  const latenessMs = nowMs - nextTickMs;
  if (latenessMs <= blockMs * maxLatenessBlocks) return 0;
  return Math.max(1, Math.floor(latenessMs / blockMs) + 1);
}
