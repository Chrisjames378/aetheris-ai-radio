/**
 * Provider-independent producer workflow state.
 *
 * This module records a production plan and its review gates. It deliberately
 * does not invoke Gemini, Lyria, TTS, billing, storage, or broadcast services.
 */

export const PRODUCER_STAGES = [
  'concept',
  'composition',
  'arrangement',
  'sound_design',
  'mix',
  'master',
  'ready',
] as const;

export type ProducerStage = (typeof PRODUCER_STAGES)[number];
export type ProducerStatus = 'active' | 'paused' | 'blocked' | 'complete';

export interface ProducerBrief {
  title: string;
  genre: string;
  mood: string;
  targetBpm?: number;
  targetKey?: string;
  durationSeconds?: number;
  vocalMode: 'instrumental' | 'vocal' | 'undecided';
  creativeDirection: string;
}

export interface ProducerDecision {
  id: string;
  stage: ProducerStage;
  note: string;
  createdAt: number;
}

export interface ProducerProject {
  id: string;
  brief: ProducerBrief;
  stage: ProducerStage;
  status: ProducerStatus;
  revision: number;
  decisions: ProducerDecision[];
  createdAt: number;
  updatedAt: number;
  blockedReason?: string;
}

export interface CreateProducerProjectInput {
  id: string;
  brief: ProducerBrief;
  createdAt: number;
}

export class ProducerWorkflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProducerWorkflowError';
  }
}

function assertNonBlank(value: string, label: string): void {
  if (!value.trim()) throw new ProducerWorkflowError(`${label} must not be blank.`);
}

function assertTimestamp(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new ProducerWorkflowError(`${label} must be a non-negative finite timestamp.`);
  }
}

function assertRevision(project: ProducerProject, expectedRevision: number): void {
  if (!Number.isInteger(expectedRevision) || expectedRevision !== project.revision) {
    throw new ProducerWorkflowError('Project changed since it was loaded; refresh before retrying.');
  }
}

function cloneProject(project: ProducerProject): ProducerProject {
  return { ...project, brief: { ...project.brief }, decisions: [...project.decisions] };
}

export function createProducerProject(input: CreateProducerProjectInput): ProducerProject {
  assertNonBlank(input.id, 'Project id');
  assertNonBlank(input.brief.title, 'Title');
  assertNonBlank(input.brief.genre, 'Genre');
  assertNonBlank(input.brief.mood, 'Mood');
  assertNonBlank(input.brief.creativeDirection, 'Creative direction');
  if (!['instrumental', 'vocal', 'undecided'].includes(input.brief.vocalMode)) {
    throw new ProducerWorkflowError('Vocal mode must be instrumental, vocal, or undecided.');
  }
  if (input.brief.targetKey !== undefined) assertNonBlank(input.brief.targetKey, 'Target key');
  assertTimestamp(input.createdAt, 'Created at');

  if (input.brief.targetBpm !== undefined &&
      (!Number.isFinite(input.brief.targetBpm) || input.brief.targetBpm < 30 || input.brief.targetBpm > 300)) {
    throw new ProducerWorkflowError('Target BPM must be between 30 and 300.');
  }
  if (input.brief.durationSeconds !== undefined &&
      (!Number.isInteger(input.brief.durationSeconds) || input.brief.durationSeconds < 1 || input.brief.durationSeconds > 3600)) {
    throw new ProducerWorkflowError('Duration must be a whole number between 1 and 3600 seconds.');
  }

  return {
    id: input.id,
    brief: { ...input.brief },
    stage: 'concept',
    status: 'active',
    revision: 0,
    decisions: [],
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
  };
}

/** Advance exactly one stage using optimistic revision checking. */
export function advanceProducerStage(
  project: ProducerProject,
  expectedRevision: number,
  at: number,
): ProducerProject {
  assertRevision(project, expectedRevision);
  assertTimestamp(at, 'Updated at');
  if (project.status !== 'active') {
    throw new ProducerWorkflowError('Only an active project can advance.');
  }

  const index = PRODUCER_STAGES.indexOf(project.stage);
  if (index < 0 || index >= PRODUCER_STAGES.length - 1) {
    throw new ProducerWorkflowError('Project is already at the final production stage.');
  }

  const next = cloneProject(project);
  next.stage = PRODUCER_STAGES[index + 1];
  next.revision += 1;
  next.updatedAt = at;
  return next;
}

export function setProducerStatus(
  project: ProducerProject,
  expectedRevision: number,
  status: 'paused' | 'active' | 'blocked',
  at: number,
  reason?: string,
): ProducerProject {
  assertRevision(project, expectedRevision);
  assertTimestamp(at, 'Updated at');
  if (project.status === 'complete') {
    throw new ProducerWorkflowError('A completed project cannot be changed.');
  }
  if (status === 'blocked') assertNonBlank(reason ?? '', 'Blocked reason');

  const next = cloneProject(project);
  next.status = status;
  next.blockedReason = status === 'blocked' ? reason!.trim() : undefined;
  next.revision += 1;
  next.updatedAt = at;
  return next;
}

export function recordProducerDecision(
  project: ProducerProject,
  expectedRevision: number,
  decision: ProducerDecision,
): ProducerProject {
  assertRevision(project, expectedRevision);
  assertTimestamp(decision.createdAt, 'Decision timestamp');
  assertNonBlank(decision.id, 'Decision id');
  assertNonBlank(decision.note, 'Decision note');
  if (decision.stage !== project.stage) {
    throw new ProducerWorkflowError('A decision must belong to the project’s current stage.');
  }
  if (project.status !== 'active' && project.status !== 'blocked') {
    throw new ProducerWorkflowError('Decisions can only be recorded on active or blocked projects.');
  }
  if (project.decisions.some((item) => item.id === decision.id)) {
    throw new ProducerWorkflowError('Decision id already exists.');
  }

  const next = cloneProject(project);
  next.decisions.push({ ...decision });
  next.revision += 1;
  next.updatedAt = decision.createdAt;
  return next;
}

/** Mark ready only after the workflow has reached the explicit ready stage. */
export function completeProducerProject(
  project: ProducerProject,
  expectedRevision: number,
  at: number,
): ProducerProject {
  assertRevision(project, expectedRevision);
  assertTimestamp(at, 'Completed at');
  if (project.status !== 'active' || project.stage !== 'ready') {
    throw new ProducerWorkflowError('Project must be active and at the ready stage before completion.');
  }

  const next = cloneProject(project);
  next.status = 'complete';
  next.revision += 1;
  next.updatedAt = at;
  return next;
}
