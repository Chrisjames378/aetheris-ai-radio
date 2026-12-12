import { createProducerProject, type ProducerBrief, type ProducerProject } from './producerWorkflow';
import type { ProducerGateEvidence, ProducerGateId } from './producerQualityGates';

export interface ProductionLink {
  projectId: string;
  producer: ProducerProject;
  trackIds: string[];
  evidence: Partial<Record<ProducerGateId, ProducerGateEvidence[]>>;
  updatedAt: number;
}

const STORAGE_KEY = 'aetheris.production-links.v1';
const VALID_STAGES = new Set(['concept', 'composition', 'arrangement', 'sound_design', 'mix', 'master', 'ready']);
const VALID_STATUSES = new Set(['active', 'paused', 'blocked', 'complete']);
const VALID_GATES = new Set<ProducerGateId>(['composition', 'arrangement', 'sound_design', 'mix', 'master']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isProducerProject(value: unknown): value is ProducerProject {
  if (!isRecord(value) || !isRecord(value.brief) || !Array.isArray(value.decisions)) return false;
  return typeof value.id === 'string' && value.id.trim().length > 0 &&
    typeof value.brief.title === 'string' && typeof value.brief.genre === 'string' &&
    typeof value.brief.mood === 'string' && typeof value.brief.creativeDirection === 'string' &&
    ['instrumental', 'vocal', 'undecided'].includes(String(value.brief.vocalMode)) &&
    VALID_STAGES.has(String(value.stage)) && VALID_STATUSES.has(String(value.status)) &&
    Number.isInteger(value.revision) && Number(value.revision) >= 0 &&
    Number.isFinite(value.createdAt) && Number.isFinite(value.updatedAt);
}

function isEvidenceMap(value: unknown): value is Partial<Record<ProducerGateId, ProducerGateEvidence[]>> {
  return isRecord(value) && Object.entries(value).every(([key, items]) =>
    VALID_GATES.has(key as ProducerGateId) && Array.isArray(items) &&
    items.length <= 100 && items.every((item) => isRecord(item) &&
      typeof item.id === 'string' && typeof item.note === 'string' &&
      typeof item.verifiedByUser === 'boolean')
  );
}

function readAll(storage: Pick<Storage, 'getItem'>): Record<string, ProductionLink> {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error('Production links are invalid; existing data was not overwritten.');
  return parsed as Record<string, ProductionLink>;
}

export function loadProductionLink(projectId: string, storage: Pick<Storage, 'getItem'> = window.localStorage): ProductionLink | null {
  if (!projectId.trim()) throw new Error('A production project ID is required.');
  const value = readAll(storage)[projectId];
  if (!value) return null;
  if (!isRecord(value) || value.projectId !== projectId || !isProducerProject(value.producer) ||
      value.producer.id !== projectId || !Array.isArray(value.trackIds) ||
      !value.trackIds.every((id) => typeof id === 'string') || !isEvidenceMap(value.evidence) ||
      !Number.isFinite(value.updatedAt)) {
    throw new Error('The saved production link is invalid; it was not overwritten.');
  }
  return value;
}

export function saveProductionLink(link: ProductionLink, storage: Pick<Storage, 'getItem' | 'setItem'> = window.localStorage): void {
  if (!link.projectId.trim() || !isProducerProject(link.producer) || link.producer.id !== link.projectId ||
      !Array.isArray(link.trackIds) || !link.trackIds.every((id) => typeof id === 'string') || !isEvidenceMap(link.evidence)) {
    throw new Error('Production link failed validation.');
  }
  const all = readAll(storage);
  all[link.projectId] = { ...link, trackIds: [...new Set(link.trackIds)], updatedAt: Date.now() };
  const serialized = JSON.stringify(all);
  if (new TextEncoder().encode(serialized).byteLength > 512 * 1024) {
    throw new Error('Production workflow metadata exceeds the 512 KiB local limit.');
  }
  storage.setItem(STORAGE_KEY, serialized);
}

export function createProductionLink(projectId: string, brief: ProducerBrief, at = Date.now()): ProductionLink {
  const producer = createProducerProject({ id: projectId, brief, createdAt: at });
  return { projectId, producer, trackIds: [], evidence: {}, updatedAt: at };
}

export function attachTrackToProduction(link: ProductionLink, trackId: string): ProductionLink {
  if (!trackId.trim()) throw new Error('A saved library track ID is required.');
  return { ...link, trackIds: [...new Set([...link.trackIds, trackId])], updatedAt: Date.now() };
}
