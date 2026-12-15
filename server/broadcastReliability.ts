export type BroadcastLifecycle =
  | 'idle'
  | 'starting'
  | 'live'
  | 'degraded'
  | 'recovering'
  | 'stopped';

export type BroadcastEvent =
  | { type: 'START_REQUESTED' }
  | { type: 'READINESS_CONFIRMED' }
  | { type: 'HEARTBEAT'; at: number }
  | { type: 'HEARTBEAT_MISSED'; at: number }
  | { type: 'SOURCE_FAILED'; at: number; reason: string }
  | { type: 'RECOVERY_STARTED'; at: number }
  | { type: 'RECOVERY_SUCCEEDED'; at: number }
  | { type: 'RECOVERY_FAILED'; at: number; reason: string }
  | { type: 'STOP_REQUESTED' };

export interface BroadcastReliabilityState {
  lifecycle: BroadcastLifecycle;
  lastHeartbeatAt: number | null;
  consecutiveFailures: number;
  recoveryAttempts: number;
  nextRetryAt: number | null;
  lastError: string | null;
  updatedAt: number;
}

export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RECOVERY_ATTEMPTS = 5;
export const DEFAULT_RETRY_BASE_MS = 1_000;
export const DEFAULT_RETRY_MAX_MS = 30_000;

export function createBroadcastReliabilityState(now = Date.now()): BroadcastReliabilityState {
  if (!Number.isFinite(now) || now < 0) throw new Error('Invalid broadcast clock value.');
  return {
    lifecycle: 'idle',
    lastHeartbeatAt: null,
    consecutiveFailures: 0,
    recoveryAttempts: 0,
    nextRetryAt: null,
    lastError: null,
    updatedAt: now,
  };
}

export function calculateBroadcastRetryDelay(
  attempt: number,
  baseMs = DEFAULT_RETRY_BASE_MS,
  maxMs = DEFAULT_RETRY_MAX_MS,
): number {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 32) {
    throw new Error('Recovery attempt must be an integer between 1 and 32.');
  }
  if (!Number.isFinite(baseMs) || !Number.isFinite(maxMs) || baseMs < 1 || maxMs < baseMs) {
    throw new Error('Invalid recovery delay bounds.');
  }
  return Math.min(maxMs, baseMs * 2 ** Math.min(attempt - 1, 30));
}

function validTime(at: number): boolean {
  return Number.isFinite(at) && at >= 0;
}

export function reduceBroadcastReliability(
  state: BroadcastReliabilityState,
  event: BroadcastEvent,
  options: { maxRecoveryAttempts?: number; retryBaseMs?: number; retryMaxMs?: number } = {},
): BroadcastReliabilityState {
  const maxAttempts = options.maxRecoveryAttempts ?? DEFAULT_MAX_RECOVERY_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
    throw new Error('Maximum recovery attempts must be between 1 and 20.');
  }
  const at = 'at' in event ? event.at : state.updatedAt;
  if (!validTime(at) || at < state.updatedAt) throw new Error('Broadcast events must use monotonic, non-negative timestamps.');
  const next = { ...state, updatedAt: at };

  switch (event.type) {
    case 'START_REQUESTED':
      if (state.lifecycle === 'live' || state.lifecycle === 'starting' || state.lifecycle === 'recovering') return state;
      return { ...next, lifecycle: 'starting', consecutiveFailures: 0, recoveryAttempts: 0, nextRetryAt: null, lastError: null };
    case 'READINESS_CONFIRMED':
      if (state.lifecycle !== 'starting' && state.lifecycle !== 'recovering') return state;
      return { ...next, lifecycle: 'live', lastHeartbeatAt: at, consecutiveFailures: 0, recoveryAttempts: 0, nextRetryAt: null, lastError: null };
    case 'HEARTBEAT':
      if (state.lifecycle !== 'live' && state.lifecycle !== 'degraded') return state;
      return { ...next, lifecycle: 'live', lastHeartbeatAt: at, consecutiveFailures: 0, nextRetryAt: null, lastError: null };
    case 'HEARTBEAT_MISSED':
      if (state.lifecycle !== 'live') return state;
      return { ...next, lifecycle: 'degraded', consecutiveFailures: state.consecutiveFailures + 1, lastError: 'Broadcast heartbeat missed.' };
    case 'SOURCE_FAILED':
      if (state.lifecycle === 'stopped' || state.lifecycle === 'idle') return state;
      return { ...next, lifecycle: 'degraded', consecutiveFailures: state.consecutiveFailures + 1, lastError: event.reason.slice(0, 240), nextRetryAt: null };
    case 'RECOVERY_STARTED': {
      if (state.lifecycle !== 'degraded' && state.lifecycle !== 'recovering') return state;
      if (state.recoveryAttempts >= maxAttempts) return { ...next, lifecycle: 'stopped', nextRetryAt: null, lastError: state.lastError ?? 'Recovery attempt limit reached.' };
      const attempt = state.recoveryAttempts + 1;
      const delay = calculateBroadcastRetryDelay(attempt, options.retryBaseMs, options.retryMaxMs);
      return { ...next, lifecycle: 'recovering', recoveryAttempts: attempt, nextRetryAt: at + delay };
    }
    case 'RECOVERY_SUCCEEDED':
      if (state.lifecycle !== 'recovering') return state;
      return { ...next, lifecycle: 'live', lastHeartbeatAt: at, consecutiveFailures: 0, recoveryAttempts: 0, nextRetryAt: null, lastError: null };
    case 'RECOVERY_FAILED':
      if (state.lifecycle !== 'recovering') return state;
      return {
        ...next,
        lifecycle: state.recoveryAttempts >= maxAttempts ? 'stopped' : 'degraded',
        consecutiveFailures: state.consecutiveFailures + 1,
        nextRetryAt: null,
        lastError: event.reason.slice(0, 240),
      };
    case 'STOP_REQUESTED':
      return { ...next, lifecycle: 'stopped', nextRetryAt: null };
  }
}

export function isBroadcastHeartbeatStale(
  lastHeartbeatAt: number | null,
  now: number,
  timeoutMs = DEFAULT_HEARTBEAT_TIMEOUT_MS,
): boolean {
  if (!Number.isFinite(now) || now < 0 || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('Invalid heartbeat clock or timeout.');
  }
  if (lastHeartbeatAt === null) return true;
  if (!validTime(lastHeartbeatAt) || lastHeartbeatAt > now) throw new Error('Heartbeat timestamp is invalid or in the future.');
  return now - lastHeartbeatAt > timeoutMs;
}

export interface BroadcastReadiness {
  encoderReady: boolean;
  scheduleReady: boolean;
  audioSourceReady: boolean;
  outputWritable: boolean;
}

export function evaluateBroadcastReadiness(checks: BroadcastReadiness): {
  ready: boolean;
  blockers: (keyof BroadcastReadiness)[];
} {
  const blockers = (Object.keys(checks) as (keyof BroadcastReadiness)[])
    .filter((key) => checks[key] !== true);
  return { ready: blockers.length === 0, blockers };
}


export interface StationRenderHealth {
  totalFailures: number;
  consecutiveFailures: number;
  lastFailureAt: number | null;
  lastLoggedAt: number | null;
  lastError: string | null;
}

export function recordStationRenderOutcome(
  current: StationRenderHealth | null,
  outcome: { type: 'success' } | { type: 'failure'; at: number; reason: string },
  logIntervalMs = 30_000,
): { health: StationRenderHealth; shouldLog: boolean } {
  const previous = current ?? {
    totalFailures: 0,
    consecutiveFailures: 0,
    lastFailureAt: null,
    lastLoggedAt: null,
    lastError: null,
  };
  if (outcome.type === 'success') {
    return {
      health: previous.consecutiveFailures === 0
        ? previous
        : { ...previous, consecutiveFailures: 0, lastError: null },
      shouldLog: false,
    };
  }
  if (!validTime(outcome.at) || !Number.isFinite(logIntervalMs) || logIntervalMs < 0) {
    throw new Error('Invalid station render health timestamp or log interval.');
  }
  const shouldLog = previous.lastLoggedAt === null || outcome.at - previous.lastLoggedAt >= logIntervalMs;
  return {
    health: {
      totalFailures: previous.totalFailures + 1,
      consecutiveFailures: previous.consecutiveFailures + 1,
      lastFailureAt: outcome.at,
      lastLoggedAt: shouldLog ? outcome.at : previous.lastLoggedAt,
      lastError: outcome.reason.slice(0, 200),
    },
    shouldLog,
  };
}


/** True only while output belongs to the currently assigned, open encoder process. */
export function isCurrentEncoderProcess<T extends object>(
  activeProcess: T | null | undefined,
  sourceProcess: T,
  closed = false,
): boolean {
  return !closed && activeProcess === sourceProcess;
}


export type EncoderRecoveryDecision = 'retry' | 'exhausted' | 'no-listeners';

/** Decide whether a failed encoder should be restarted for active listeners. */
export function decideEncoderRecovery(
  listenerCount: number,
  attempts: number,
  maxAttempts = 5,
): EncoderRecoveryDecision {
  if (!Number.isInteger(listenerCount) || listenerCount < 0) {
    throw new Error('Encoder listener count must be a non-negative integer.');
  }
  if (!Number.isInteger(attempts) || attempts < 0) {
    throw new Error('Encoder recovery attempts must be a non-negative integer.');
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 20) {
    throw new Error('Encoder maximum recovery attempts must be between 1 and 20.');
  }
  if (listenerCount === 0) return 'no-listeners';
  return attempts >= maxAttempts ? 'exhausted' : 'retry';
}


/** Allow one synth-state rebuild after a short consecutive-failure streak. */
export function shouldRecoverStationRender(
  consecutiveFailures: number,
  attemptsThisStreak: number,
  threshold = 3,
  maxAttemptsPerStreak = 1,
): boolean {
  if (!Number.isInteger(consecutiveFailures) || consecutiveFailures < 0
    || !Number.isInteger(attemptsThisStreak) || attemptsThisStreak < 0
    || !Number.isInteger(threshold) || threshold < 1
    || !Number.isInteger(maxAttemptsPerStreak) || maxAttemptsPerStreak < 0) {
    throw new Error('Invalid station render recovery policy values.');
  }
  return consecutiveFailures >= threshold && attemptsThisStreak < maxAttemptsPerStreak;
}


export const DEFAULT_ENCODER_STABLE_RESET_MS = 10_000;

/** A recovered encoder earns a fresh retry budget only after sustained runtime. */
export function hasEncoderBeenStable(
  startedAt: number,
  now: number,
  stableForMs = DEFAULT_ENCODER_STABLE_RESET_MS,
): boolean {
  if (!Number.isFinite(startedAt) || startedAt < 0
    || !Number.isFinite(now) || now < startedAt
    || !Number.isFinite(stableForMs) || stableForMs < 1) {
    throw new Error('Invalid encoder stability clock or duration.');
  }
  return now - startedAt >= stableForMs;
}


/** Only the current, open encoder may claim its first failure event. */
export function shouldHandleEncoderFailure(
  isCurrent: boolean,
  alreadyHandled: boolean,
  isClosed = false,
): boolean {
  return isCurrent && !alreadyHandled && !isClosed;
}


/** Treat the renderer's -60 dB telemetry floor as silence, not healthy audio. */
export function isStationAudioSilent(rmsDb: number, silenceFloorDb = -59.9): boolean {
  if (!Number.isFinite(rmsDb) || !Number.isFinite(silenceFloorDb)
    || rmsDb < -120 || rmsDb > 0 || silenceFloorDb < -120 || silenceFloorDb > 0) {
    throw new Error('Invalid station audio level or silence floor.');
  }
  return rmsDb <= silenceFloorDb;
}


export interface StationSilenceMonitorState {
  silentBlocks: number;
  audibleBlocks: number;
  sustainedSilence: boolean;
}

export const DEFAULT_SUSTAINED_SILENCE_BLOCKS = 25; // 1 second at 40ms per render block
export const DEFAULT_AUDIBLE_CLEAR_BLOCKS = 3;

export function createStationSilenceMonitorState(): StationSilenceMonitorState {
  return { silentBlocks: 0, audibleBlocks: 0, sustainedSilence: false };
}

/** Require a continuous quiet interval before flagging a station; clear only after several audible blocks. */
export function updateStationSilenceMonitor(
  state: StationSilenceMonitorState,
  rmsDb: number,
  options: { silenceFloorDb?: number; sustainedBlocks?: number; clearAfterAudibleBlocks?: number } = {},
): StationSilenceMonitorState {
  const floor = options.silenceFloorDb ?? -59.9;
  const sustainedBlocks = options.sustainedBlocks ?? DEFAULT_SUSTAINED_SILENCE_BLOCKS;
  const clearAfter = options.clearAfterAudibleBlocks ?? DEFAULT_AUDIBLE_CLEAR_BLOCKS;
  if (!Number.isInteger(state.silentBlocks) || state.silentBlocks < 0
    || !Number.isInteger(state.audibleBlocks) || state.audibleBlocks < 0
    || typeof state.sustainedSilence !== 'boolean'
    || !Number.isInteger(sustainedBlocks) || sustainedBlocks < 1
    || !Number.isInteger(clearAfter) || clearAfter < 1) {
    throw new Error('Invalid station silence monitor state or thresholds.');
  }
  if (isStationAudioSilent(rmsDb, floor)) {
    const silentBlocks = Math.min(Number.MAX_SAFE_INTEGER, state.silentBlocks + 1);
    return {
      silentBlocks,
      audibleBlocks: 0,
      sustainedSilence: state.sustainedSilence || silentBlocks >= sustainedBlocks,
    };
  }
  const audibleBlocks = Math.min(Number.MAX_SAFE_INTEGER, state.audibleBlocks + 1);
  return {
    silentBlocks: 0,
    audibleBlocks,
    sustainedSilence: audibleBlocks >= clearAfter ? false : state.sustainedSilence,
  };
}


/** Recover a silent station only after the sustained threshold, with listeners, once per episode. */
export function shouldRecoverSilentStation(
  sustainedSilence: boolean,
  listenerCount: number,
  alreadyAttemptedThisEpisode: boolean,
): boolean {
  if (typeof sustainedSilence !== 'boolean' || typeof alreadyAttemptedThisEpisode !== 'boolean'
    || !Number.isInteger(listenerCount) || listenerCount < 0) {
    throw new Error('Invalid sustained-silence recovery inputs.');
  }
  return sustainedSilence && listenerCount > 0 && !alreadyAttemptedThisEpisode;
}
