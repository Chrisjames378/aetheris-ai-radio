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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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
  if (!isRecord(value) || value.projectId !== projectId || !isRecord(value.producer) ||
      !Array.isArray(value.trackIds) || !value.trackIds.every((id) => typeof id === 'string') || !isRecord(value.evidence)) {
    throw new Error('The saved production link is invalid; it was not overwritten.');
  }
  return value;
}

export function saveProductionLink(link: ProductionLink, storage: Pick<Storage, 'getItem' | 'setItem'> = window.localStorage): void {
  if (!link.projectId.trim() || link.producer.id !== link.projectId ||
      !Array.isArray(link.trackIds) || !link.trackIds.every((id) => typeof id === 'string') || !isRecord(link.evidence)) {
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
