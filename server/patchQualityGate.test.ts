import assert from 'node:assert/strict';
import test from 'node:test';
import type { DecisionEvaluationInsights } from '../src/types/radio.ts';
import { getPatchQualityGateFailure } from './patchQualityGate.ts';

const passingEvaluation: DecisionEvaluationInsights = {
  modelUsed: 'test-critic',
  genreFitScore: 0.82,
  headroomSafeProb: 0.81,
  spatialClarityProb: 0.8,
  melodicCohesionScore: 0.8,
  dynamicContrastProb: 0.79,
  djMixReadinessScore: 0.8,
  recommendedFocus: 'spatial_width',
  confidence: 0.85,
};

const baseInput = {
  consensusScore: 0.82,
  consensusThreshold: 0.78,
  evaluationMatchesFinalPatch: true,
};

function assertRejected(reason: string | null, matcher: RegExp) {
  assert.ok(reason);
  assert.match(reason, matcher);
}

test('accepts a patch with a current, complete, passing critic assessment and consensus', () => {
  assert.equal(
    getPatchQualityGateFailure({ ...baseInput, decisionEvaluation: passingEvaluation }),
    null
  );
});

test('rejects a cycle when the independent evaluator is unavailable', () => {
  assertRejected(
    getPatchQualityGateFailure({ ...baseInput, decisionEvaluation: undefined }),
    /not successfully evaluated|No independent patch quality assessment/
  );
});

test('rejects a failed refinement when the assessment does not match the final patch', () => {
  assertRejected(
    getPatchQualityGateFailure({
      ...baseInput,
      decisionEvaluation: passingEvaluation,
      evaluationMatchesFinalPatch: false,
    }),
    /not successfully evaluated after refinement/
  );
});

test('rejects a refined patch whose post-refinement scores remain below threshold', () => {
  const lowScoreEvaluation = { ...passingEvaluation, djMixReadinessScore: 0.61 };
  assertRejected(
    getPatchQualityGateFailure({
      ...baseInput,
      decisionEvaluation: lowScoreEvaluation,
      evaluationMatchesFinalPatch: true,
    }),
    /DJ mix readiness score .* below the minimum/
  );
});

test('rejects a patch when consensus remains below its required threshold', () => {
  assertRejected(
    getPatchQualityGateFailure({
      ...baseInput,
      consensusScore: 0.7,
      decisionEvaluation: passingEvaluation,
    }),
    /Consensus .* below the required/
  );
});
