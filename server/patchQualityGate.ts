import type { DecisionEvaluationInsights } from '../src/types/radio.ts';

export interface PatchQualityGateInput {
  consensusScore: number;
  consensusThreshold: number;
  decisionEvaluation?: DecisionEvaluationInsights;
  evaluationMatchesFinalPatch: boolean;
}

/**
 * Returns a human-readable rejection reason when a draft is not safe to publish.
 * The independent critic is required: heuristic consensus alone is not treated
 * as evidence of acoustic quality.
 */
export function getPatchQualityGateFailure(input: PatchQualityGateInput): string | null {
  const { consensusScore, consensusThreshold, decisionEvaluation } = input;
  if (!input.evaluationMatchesFinalPatch) {
    return 'The final patch was not successfully evaluated after refinement.';
  }
  if (!decisionEvaluation) {
    return 'No independent patch quality assessment was available.';
  }

  const scoreChecks: Array<[string, number | undefined, number]> = [
    ['genre fit', decisionEvaluation.genreFitScore, 0.76],
    ['headroom safety', decisionEvaluation.headroomSafeProb, 0.74],
    ['spatial clarity', decisionEvaluation.spatialClarityProb, 0.72],
    ['melodic cohesion', decisionEvaluation.melodicCohesionScore, 0.72],
    ['dynamic contrast', decisionEvaluation.dynamicContrastProb, 0.72],
    ['DJ mix readiness', decisionEvaluation.djMixReadinessScore, 0.72],
    ['critic confidence', decisionEvaluation.confidence, 0.5],
  ];

  for (const [label, score, minimum] of scoreChecks) {
    if (typeof score !== 'number' || !Number.isFinite(score)) {
      return `The independent assessment did not provide a valid ${label} score.`;
    }
    if (score < minimum) {
      return `The ${label} score (${score.toFixed(2)}) is below the minimum ${minimum.toFixed(2)}.`;
    }
  }

  if (!Number.isFinite(consensusScore) || consensusScore < consensusThreshold) {
    return `Consensus (${Number.isFinite(consensusScore) ? consensusScore.toFixed(2) : 'invalid'}) is below the required ${consensusThreshold.toFixed(2)}.`;
  }

  return null;
}
