import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateBroadcastRetryDelay,
  createBroadcastReliabilityState,
  evaluateBroadcastReadiness,
  isBroadcastHeartbeatStale,
  reduceBroadcastReliability,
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
