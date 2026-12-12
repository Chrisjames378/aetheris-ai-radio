import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateProducerGate } from '../src/lib/producerQualityGates.ts';
import { validateAudioAssetManifest } from '../src/lib/audioAssetManifest.ts';
import { planQueueTransition } from '../src/lib/djQueuePlanner.ts';
import { reduceContinuity, shouldAttemptReconnect, type ContinuitySnapshot } from '../src/lib/broadcastContinuity.ts';
import { assessMobileAudioReadiness } from '../src/lib/mobileAudioReadiness.ts';

test('producer gate requires explicit verified evidence', () => {
  const incomplete = evaluateProducerGate('mix', [{ id: 'balance-check', note: 'Balanced', verifiedByUser: true }]);
  assert.equal(incomplete.passed, false);
  assert.deepEqual(incomplete.missing, ['mono-compatibility', 'peak-check']);
  const complete = evaluateProducerGate('mix', ['balance-check', 'mono-compatibility', 'peak-check'].map(id => ({ id, note: 'checked', verifiedByUser: true })));
  assert.equal(complete.passed, true);
});
test('asset manifest rejects unsafe names, malformed hashes and orphan stems', () => {
  const errors = validateAudioAssetManifest({ id:'a', projectId:'p', kind:'stem', fileName:'../escape.wav', mimeType:'audio/wav', byteLength:10, sha256:'bad', createdAt:1, provider:'Lyria', model:'Lyria 3.5', rightsStatus:'unknown' });
  assert.equal(errors.length, 3);
});
test('DJ transition caps overlap to 12 seconds and a quarter of each track', () => {
  const plan = planQueueTransition({ id:'a', durationMs:20000, bpm:120, energy:0.4 }, { id:'b', durationMs:8000, bpm:124, energy:0.7 }, 30000);
  assert.equal(plan.overlapMs, 2000);
  assert.equal(plan.bpmDelta, 4);
  assert.equal(plan.energyDelta, 0.3);
});
test('continuity policy retries within bound and resets after recovery', () => {
  let state: ContinuitySnapshot = { state:'playing', consecutiveFailures:0 };
  state = reduceContinuity(state, 'stream-error', 'encoder stalled');
  assert.equal(shouldAttemptReconnect(state, 2), true);
  state = reduceContinuity(state, 'retry-succeeded');
  assert.equal(state.consecutiveFailures, 0);
  state = reduceContinuity(state, 'operator-stop');
  assert.equal(shouldAttemptReconnect(state), false);
});
test('mobile readiness distinguishes blockers from recoverable warnings', () => {
  const report = assessMobileAudioReadiness({ audioContextAvailable:false, mediaElementAvailable:true, secureContext:true, documentVisible:false, networkOnline:true, autoplayBlocked:true });
  assert.equal(report.ready, true);
  assert.equal(report.blockers.length, 0);
  assert.equal(report.warnings.length, 3);
  assert.equal(assessMobileAudioReadiness({ audioContextAvailable:true, mediaElementAvailable:false, secureContext:true, documentVisible:true, networkOnline:false }).ready, false);
});
