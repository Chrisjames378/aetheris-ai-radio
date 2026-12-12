import assert from 'node:assert/strict';
import test from 'node:test';
import { ADDITIONAL_STATION_PROFILES, getAdditionalStationProfile } from '../src/lib/stationProfiles.ts';
import { evaluateImprovementCandidate, type ModelImprovementCandidate } from '../src/lib/modelImprovementGovernance.ts';

test('four additional station profiles are distinct and have bounded audio parameters', () => {
  assert.deepEqual(ADDITIONAL_STATION_PROFILES.map((station) => station.id), ['drum_and_bass', 'dubstep', 'chillstep', 'chill']);
  for (const station of ADDITIONAL_STATION_PROFILES) {
    assert.ok(station.genreSpec.bpmRange[0] >= 30);
    assert.ok(station.genreSpec.bpmRange[1] <= 300);
    assert.ok(station.defaultEnergy >= 0 && station.defaultEnergy <= 1);
    assert.ok(station.subgenres.length >= 3);
  }
  assert.equal(getAdditionalStationProfile('chill')?.name, 'Chill / Ambient');
  assert.equal(getAdditionalStationProfile('unknown'), undefined);
});

const candidate: ModelImprovementCandidate = {
  id: 'candidate-1', modelRoute: 'composition', dimension: 'quality', direction: 'higher_is_better',
  hypothesis: 'Improve arrangement coherence', baselineScore: 0.72, candidateScore: 0.81,
  sampleCount: 100, minimumSampleCount: 50, safetyChecksPassed: true,
  regressionChecksPassed: true, createdAt: 1, status: 'candidate',
};

test('model improvement can only become eligible for human review', () => {
  const decision = evaluateImprovementCandidate(candidate);
  assert.equal(decision.eligibleForHumanReview, true);
  assert.equal(decision.requiresApproval, true);
  assert.equal(decision.mayAutoDeploy, false);
});

test('model improvement rejects insufficient samples, regressions and unsafe candidates', () => {
  assert.equal(evaluateImprovementCandidate({ ...candidate, sampleCount: 2 }).eligibleForHumanReview, false);
  assert.equal(evaluateImprovementCandidate({ ...candidate, regressionChecksPassed: false }).eligibleForHumanReview, false);
  assert.equal(evaluateImprovementCandidate({ ...candidate, safetyChecksPassed: false }).eligibleForHumanReview, false);
  assert.equal(evaluateImprovementCandidate({ ...candidate, candidateScore: 0.6 }).eligibleForHumanReview, false);
  assert.equal(evaluateImprovementCandidate({ ...candidate, dimension: 'latency', direction: 'lower_is_better', baselineScore: 0.8, candidateScore: 0.6 }).eligibleForHumanReview, true);
});
