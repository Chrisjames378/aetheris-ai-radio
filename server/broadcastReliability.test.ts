import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateBroadcastRetryDelay,
  decideEncoderRecovery,
  shouldRecoverStationRender,
  createBroadcastReliabilityState,
  evaluateBroadcastReadiness,
  isBroadcastHeartbeatStale,
  isCurrentEncoderProcess,
  hasEncoderBeenStable,
  shouldHandleEncoderFailure,
  isStationAudioSilent,
  createStationSilenceMonitorState,
  updateStationSilenceMonitor,
  reduceBroadcastReliability,
  recordStationRenderOutcome,
  shouldRecoverSilentStation,
} from './broadcastReliability.ts';

test('broadcast cannot become live until readiness is confirmed', () => {
  let state = createBroadcastReliabilityState(100);
  state = reduceBroadcastReliability(state, { type: 'START_REQUESTED' });
  assert.equal(state.lifecycle, 'starting');
  state = reduceBroadcastReliability(state, { type: 'READINESS_CONFIRMED' });
  assert.equal(state.lifecycle, 'live');
  assert.equal(state.lastHeartbeatAt, 100);
});

test('readiness reports every missing broadcast dependency', () => {
  const result = evaluateBroadcastReadiness({
    encoderReady: true, scheduleReady: false, audioSourceReady: false, outputWritable: true,
  });
  assert.equal(result.ready, false);
  assert.deepEqual(result.blockers, ['scheduleReady', 'audioSourceReady']);
});

test('heartbeat freshness uses a strict bounded timeout', () => {
  assert.equal(isBroadcastHeartbeatStale(1_000, 16_000), false);
  assert.equal(isBroadcastHeartbeatStale(1_000, 16_001), true);
  assert.equal(isBroadcastHeartbeatStale(null, 1_000), true);
});

test('retry delay doubles and is capped', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => calculateBroadcastRetryDelay(n)), [1000, 2000, 4000, 8000, 16000]);
  assert.equal(calculateBroadcastRetryDelay(8), 30_000);
  assert.throws(() => calculateBroadcastRetryDelay(0));
});

test('source failure enters degraded state and bounded recovery succeeds', () => {
  let state = createBroadcastReliabilityState(0);
  state = reduceBroadcastReliability(state, { type: 'START_REQUESTED' });
  state = reduceBroadcastReliability(state, { type: 'READINESS_CONFIRMED' });
  state = reduceBroadcastReliability(state, { type: 'SOURCE_FAILED', at: 10, reason: 'encoder exited' });
  assert.equal(state.lifecycle, 'degraded');
  state = reduceBroadcastReliability(state, { type: 'RECOVERY_STARTED', at: 10 });
  assert.equal(state.lifecycle, 'recovering');
  assert.equal(state.nextRetryAt, 1_010);
  state = reduceBroadcastReliability(state, { type: 'RECOVERY_SUCCEEDED', at: 1_011 });
  assert.equal(state.lifecycle, 'live');
  assert.equal(state.recoveryAttempts, 0);
});

test('recovery stops after configured attempts and truncates untrusted error text', () => {
  let state = createBroadcastReliabilityState(0);
  state = reduceBroadcastReliability(state, { type: 'START_REQUESTED' });
  state = reduceBroadcastReliability(state, { type: 'READINESS_CONFIRMED' });
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    state = reduceBroadcastReliability(state, { type: 'SOURCE_FAILED', at: attempt * 10, reason: 'x'.repeat(400) });
    state = reduceBroadcastReliability(state, { type: 'RECOVERY_STARTED', at: attempt * 10 }, { maxRecoveryAttempts: 2 });
    state = reduceBroadcastReliability(state, { type: 'RECOVERY_FAILED', at: attempt * 10 + 1, reason: 'failed' }, { maxRecoveryAttempts: 2 });
  }
  assert.equal(state.lifecycle, 'stopped');
  assert.equal(state.recoveryAttempts, 2);
  assert.equal(state.lastError, 'failed');
});

test('stale and out-of-order timestamps are rejected', () => {
  const state = createBroadcastReliabilityState(100);
  assert.throws(() => reduceBroadcastReliability(state, { type: 'HEARTBEAT', at: 99 }));
  assert.throws(() => isBroadcastHeartbeatStale(101, 100));
});


test('station render faults are isolated, counted and log-rate-limited', () => {
  const first = recordStationRenderOutcome(null, {
    type: 'failure', at: 1_000, reason: 'synth render failed',
  });
  assert.equal(first.shouldLog, true);
  assert.equal(first.health.totalFailures, 1);
  assert.equal(first.health.consecutiveFailures, 1);
  const second = recordStationRenderOutcome(first.health, {
    type: 'failure', at: 2_000, reason: 'synth render failed again',
  });
  assert.equal(second.shouldLog, false);
  assert.equal(second.health.totalFailures, 2);
  assert.equal(second.health.consecutiveFailures, 2);
  assert.equal(second.health.lastLoggedAt, 1_000);
  const third = recordStationRenderOutcome(second.health, {
    type: 'failure', at: 31_000, reason: 'x'.repeat(300),
  });
  assert.equal(third.shouldLog, true);
  assert.equal(third.health.lastLoggedAt, 31_000);
  assert.equal(third.health.lastError?.length, 200);
});

test('station render success clears consecutive failures without erasing history', () => {
  const failed = recordStationRenderOutcome(null, {
    type: 'failure', at: 1_000, reason: 'temporary failure',
  }).health;
  const recovered = recordStationRenderOutcome(failed, { type: 'success' });
  assert.equal(recovered.health.totalFailures, 1);
  assert.equal(recovered.health.consecutiveFailures, 0);
  assert.equal(recovered.health.lastFailureAt, 1_000);
  assert.equal(recovered.health.lastError, null);
  assert.equal(recovered.shouldLog, false);
});

test('station render health rejects invalid timestamps and log intervals', () => {
  assert.throws(() => recordStationRenderOutcome(null, {
    type: 'failure', at: -1, reason: 'bad time',
  }));
  assert.throws(() => recordStationRenderOutcome(null, {
    type: 'failure', at: 1, reason: 'bad interval',
  }, -1));
});


test('encoder output is accepted only from the active, open process', () => {
  const active = {};
  const replaced = {};
  assert.equal(isCurrentEncoderProcess(active, active), true);
  assert.equal(isCurrentEncoderProcess(replaced, active), false);
  assert.equal(isCurrentEncoderProcess(active, active, true), false);
  assert.equal(isCurrentEncoderProcess(null, active), false);
});


test('encoder recovery policy retries only for listeners and stops at its limit', () => {
  assert.equal(decideEncoderRecovery(0, 0), 'no-listeners');
  assert.equal(decideEncoderRecovery(1, 0), 'retry');
  assert.equal(decideEncoderRecovery(4, 4), 'retry');
  assert.equal(decideEncoderRecovery(1, 5), 'exhausted');
  assert.equal(decideEncoderRecovery(0, 99), 'no-listeners');
  assert.throws(() => decideEncoderRecovery(-1, 0));
  assert.throws(() => decideEncoderRecovery(1, -1));
});


test('station render recovery is thresholded and bounded per failure streak', () => {
  assert.equal(shouldRecoverStationRender(0, 0), false);
  assert.equal(shouldRecoverStationRender(2, 0), false);
  assert.equal(shouldRecoverStationRender(3, 0), true);
  assert.equal(shouldRecoverStationRender(9, 0), true);
  assert.equal(shouldRecoverStationRender(3, 1), false);
  assert.equal(shouldRecoverStationRender(3, 0, 4, 2), false);
  assert.equal(shouldRecoverStationRender(4, 1, 4, 2), true);
  assert.throws(() => shouldRecoverStationRender(-1, 0));
});


test('encoder retry budget resets only after sustained healthy runtime', () => {
  assert.equal(hasEncoderBeenStable(1_000, 10_999), false);
  assert.equal(hasEncoderBeenStable(1_000, 11_000), true);
  assert.equal(hasEncoderBeenStable(1_000, 31_000, 30_000), true);
  assert.throws(() => hasEncoderBeenStable(2_000, 1_000));
  assert.throws(() => hasEncoderBeenStable(1_000, 2_000, 0));
});


test('encoder failure is handled once and only by the active open process', () => {
  assert.equal(shouldHandleEncoderFailure(true, false, false), true);
  assert.equal(shouldHandleEncoderFailure(false, false, false), false);
  assert.equal(shouldHandleEncoderFailure(true, true, false), false);
  assert.equal(shouldHandleEncoderFailure(true, false, true), false);
});


test('encoder stability boundary is exact and rejects invalid clocks', () => {
  assert.equal(hasEncoderBeenStable(0, 9_999), false);
  assert.equal(hasEncoderBeenStable(0, 10_000), true);
  assert.equal(hasEncoderBeenStable(500, 10_499), false);
  assert.equal(hasEncoderBeenStable(500, 10_500), true);
  assert.throws(() => hasEncoderBeenStable(Number.NaN, 10_000));
  assert.throws(() => hasEncoderBeenStable(1_000, Number.POSITIVE_INFINITY));
  assert.throws(() => hasEncoderBeenStable(1_000, 2_000, Number.NaN));
});

test('station recovery policy enforces zero, one and multiple attempt limits', () => {
  assert.equal(shouldRecoverStationRender(3, 0, 3, 1), true);
  assert.equal(shouldRecoverStationRender(3, 1, 3, 1), false);
  assert.equal(shouldRecoverStationRender(3, 0, 3, 0), false);
  assert.equal(shouldRecoverStationRender(3, 1, 3, 2), true);
  assert.equal(shouldRecoverStationRender(2, 0, 3, 2), false);
  assert.throws(() => shouldRecoverStationRender(3, 0, 0, 1));
  assert.throws(() => shouldRecoverStationRender(3, 0, 3, -1));
});

test('encoder recovery exhaustion is deterministic at the configured boundary', () => {
  assert.equal(decideEncoderRecovery(2, 2, 3), 'retry');
  assert.equal(decideEncoderRecovery(2, 3, 3), 'exhausted');
  assert.equal(decideEncoderRecovery(2, 20, 3), 'exhausted');
  assert.throws(() => decideEncoderRecovery(1, 0, 0));
  assert.throws(() => decideEncoderRecovery(1, 0, 21));
});

test('encoder failure ownership prevents duplicate and post-close recovery', () => {
  const currentOpen = { current: true, handled: false, closed: false };
  assert.equal(shouldHandleEncoderFailure(currentOpen.current, currentOpen.handled, currentOpen.closed), true);
  currentOpen.handled = true;
  assert.equal(shouldHandleEncoderFailure(currentOpen.current, currentOpen.handled, currentOpen.closed), false);
  currentOpen.handled = false;
  currentOpen.closed = true;
  assert.equal(shouldHandleEncoderFailure(currentOpen.current, currentOpen.handled, currentOpen.closed), false);
  assert.equal(shouldHandleEncoderFailure(false, false, false), false);
});


test('station silence telemetry distinguishes the silence floor from rendered audio', () => {
  assert.equal(isStationAudioSilent(-60), true);
  assert.equal(isStationAudioSilent(-59.9), true);
  assert.equal(isStationAudioSilent(-59.8), false);
  assert.equal(isStationAudioSilent(-18), false);
  assert.equal(isStationAudioSilent(-70, -65), true);
  assert.equal(isStationAudioSilent(-64, -65), false);
  assert.throws(() => isStationAudioSilent(Number.NaN));
  assert.throws(() => isStationAudioSilent(-20, 1));
});


test('sustained silence requires a full quiet window and clears with audible hysteresis', () => {
  let state = createStationSilenceMonitorState();
  for (let i = 0; i < 24; i += 1) state = updateStationSilenceMonitor(state, -60);
  assert.equal(state.sustainedSilence, false);
  state = updateStationSilenceMonitor(state, -60);
  assert.equal(state.sustainedSilence, true);
  assert.equal(state.silentBlocks, 25);
  state = updateStationSilenceMonitor(state, -18);
  assert.equal(state.sustainedSilence, true);
  state = updateStationSilenceMonitor(state, -18);
  assert.equal(state.sustainedSilence, true);
  state = updateStationSilenceMonitor(state, -18);
  assert.equal(state.sustainedSilence, false);
  assert.equal(state.silentBlocks, 0);
});

test('brief quiet gaps reset when audio returns before the sustained threshold', () => {
  let state = createStationSilenceMonitorState();
  for (let i = 0; i < 20; i += 1) state = updateStationSilenceMonitor(state, -60);
  state = updateStationSilenceMonitor(state, -18);
  assert.equal(state.silentBlocks, 0);
  assert.equal(state.sustainedSilence, false);
});

test('sustained silence monitor rejects invalid thresholds and state', () => {
  const state = createStationSilenceMonitorState();
  assert.throws(() => updateStationSilenceMonitor(state, -18, { sustainedBlocks: 0 }));
  assert.throws(() => updateStationSilenceMonitor(state, -18, { clearAfterAudibleBlocks: -1 }));
  assert.throws(() => updateStationSilenceMonitor({ ...state, silentBlocks: -1 }, -18));
});


test('sustained silence recovery requires listeners and is limited to once per episode', () => {
  assert.equal(shouldRecoverSilentStation(false, 3, false), false, 'brief silence must not trigger recovery');
  assert.equal(shouldRecoverSilentStation(true, 0, false), false, 'do not rebuild when nobody is listening');
  assert.equal(shouldRecoverSilentStation(true, 2, false), true, 'recover sustained silence for active listeners');
  assert.equal(shouldRecoverSilentStation(true, 2, true), false, 'do not loop recovery during one silence episode');
  assert.throws(() => shouldRecoverSilentStation(true, -1, false));
});


test('silent-station recovery rearms only after sustained audible output and respects listener changes', () => {
  let monitor = createStationSilenceMonitorState();
  let recoveryAttempted = false;
  let recoveries = 0;

  // A disconnected station must not spend its recovery attempt.
  for (let i = 0; i < 25; i += 1) {
    monitor = updateStationSilenceMonitor(monitor, -60);
  }
  assert.equal(monitor.sustainedSilence, true);
  assert.equal(shouldRecoverSilentStation(monitor.sustainedSilence, 0, recoveryAttempted), false);
  assert.equal(recoveries, 0);

  // A listener joining during the same silent episode triggers exactly one rebuild.
  if (shouldRecoverSilentStation(monitor.sustainedSilence, 1, recoveryAttempted)) {
    recoveryAttempted = true;
    recoveries += 1;
  }
  assert.equal(recoveries, 1);
  assert.equal(shouldRecoverSilentStation(monitor.sustainedSilence, 1, recoveryAttempted), false);

  // One audible block is not enough to re-arm recovery.
  monitor = updateStationSilenceMonitor(monitor, -18);
  assert.equal(monitor.sustainedSilence, true);
  assert.equal(shouldRecoverSilentStation(monitor.sustainedSilence, 1, recoveryAttempted), false);

  // The configured audible hysteresis clears the episode; a later full silence
  // window may then trigger one new recovery attempt.
  monitor = updateStationSilenceMonitor(monitor, -18);
  monitor = updateStationSilenceMonitor(monitor, -18);
  assert.equal(monitor.sustainedSilence, false);
  recoveryAttempted = false;
  for (let i = 0; i < 25; i += 1) {
    monitor = updateStationSilenceMonitor(monitor, -60);
  }
  assert.equal(monitor.sustainedSilence, true);
  if (shouldRecoverSilentStation(monitor.sustainedSilence, 1, recoveryAttempted)) {
    recoveryAttempted = true;
    recoveries += 1;
  }
  assert.equal(recoveries, 2);
});
