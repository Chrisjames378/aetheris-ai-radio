export type ImprovementDimension = 'quality' | 'reliability' | 'latency' | 'cost' | 'safety';
export type ImprovementStatus = 'candidate' | 'testing' | 'approved' | 'rejected' | 'rolled_back';
export type ImprovementDirection = 'higher_is_better' | 'lower_is_better';

export interface ModelImprovementCandidate {
  id: string;
  modelRoute: string;
  dimension: ImprovementDimension;
  direction: ImprovementDirection;
  hypothesis: string;
  baselineScore: number;
  candidateScore: number;
  sampleCount: number;
  minimumSampleCount: number;
  safetyChecksPassed: boolean;
  regressionChecksPassed: boolean;
  createdAt: number;
  status: ImprovementStatus;
}

export interface ImprovementDecision {
  eligibleForHumanReview: boolean;
  reason: string;
  delta: number;
  requiresApproval: true;
  mayAutoDeploy: false;
}

export function evaluateImprovementCandidate(candidate: ModelImprovementCandidate): ImprovementDecision {
  const values = [candidate.baselineScore, candidate.candidateScore];
  if (!candidate.id.trim() || !candidate.modelRoute.trim() || !candidate.hypothesis.trim()) {
    return { eligibleForHumanReview: false, reason: 'Candidate identity, route and hypothesis are required.', delta: 0, requiresApproval: true, mayAutoDeploy: false };
  }
  if (!['quality', 'reliability', 'latency', 'cost', 'safety'].includes(candidate.dimension) ||
      !Number.isFinite(candidate.createdAt) || candidate.createdAt < 0 ||
      typeof candidate.safetyChecksPassed !== 'boolean' || typeof candidate.regressionChecksPassed !== 'boolean') {
    return { eligibleForHumanReview: false, reason: 'Dimension, timestamp and evaluation flags must be valid.', delta: 0, requiresApproval: true, mayAutoDeploy: false };
  }
  if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 1) ||
      !Number.isInteger(candidate.sampleCount) || !Number.isInteger(candidate.minimumSampleCount) ||
      candidate.sampleCount < 0 || candidate.minimumSampleCount < 1) {
    return { eligibleForHumanReview: false, reason: 'Scores must be 0–1 and sample thresholds must be valid integers.', delta: 0, requiresApproval: true, mayAutoDeploy: false };
  }
  if (candidate.direction !== 'higher_is_better' && candidate.direction !== 'lower_is_better') {
    return { eligibleForHumanReview: false, reason: 'Improvement direction must be explicit.', delta: 0, requiresApproval: true, mayAutoDeploy: false };
  }
  const rawDelta = candidate.direction === 'lower_is_better'
    ? candidate.baselineScore - candidate.candidateScore
    : candidate.candidateScore - candidate.baselineScore;
  const delta = Number(rawDelta.toFixed(4));
  if (candidate.status !== 'candidate' && candidate.status !== 'testing') {
    return { eligibleForHumanReview: false, reason: 'Only candidate or testing records can be evaluated.', delta, requiresApproval: true, mayAutoDeploy: false };
  }
  if (candidate.sampleCount < candidate.minimumSampleCount) {
    return { eligibleForHumanReview: false, reason: 'Insufficient evaluation samples.', delta, requiresApproval: true, mayAutoDeploy: false };
  }
  if (!candidate.safetyChecksPassed || !candidate.regressionChecksPassed) {
    return { eligibleForHumanReview: false, reason: 'Safety and regression checks must both pass.', delta, requiresApproval: true, mayAutoDeploy: false };
  }
  if (delta <= 0) {
    return { eligibleForHumanReview: false, reason: 'Candidate does not improve on its baseline.', delta, requiresApproval: true, mayAutoDeploy: false };
  }
  return { eligibleForHumanReview: true, reason: 'Evidence supports human review; deployment and model changes remain approval-gated.', delta, requiresApproval: true, mayAutoDeploy: false };
}
