import type { ProducerProject } from './producerWorkflow';
import type { ProducerGateEvidence, ProducerGateId } from './producerQualityGates';

export interface ProducerWorkspaceBriefDraft {
  title: string; genre: string; mood: string; bpm: string; key: string; duration: string;
  vocalMode: 'instrumental' | 'vocal' | 'undecided'; creativeDirection: string;
}
export interface ProducerWorkspaceDraft {
  brief: ProducerWorkspaceBriefDraft;
  project: ProducerProject | null;
  evidence: Partial<Record<ProducerGateId, ProducerGateEvidence[]>>;
}
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export type DraftLoadResult =
  | { ok: true; draft: ProducerWorkspaceDraft | null }
  | { ok: false; error: string };

const STORAGE_KEY = 'aetheris.producer-workspace.v1';
const SCHEMA_VERSION = 1;
const MAX_DRAFT_BYTES = 512 * 1024;
const stages = new Set(['concept', 'composition', 'arrangement', 'sound_design', 'mix', 'master', 'ready']);
const statuses = new Set(['active', 'paused', 'blocked', 'complete']);
const gates = new Set<ProducerGateId>(['composition', 'arrangement', 'sound_design', 'mix', 'master']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isProject(value: unknown): value is ProducerProject {
  if (!isRecord(value) || !isRecord(value.brief) || !Array.isArray(value.decisions)) return false;
  const brief = value.brief;
  return typeof value.id === 'string' && value.id.trim().length > 0 &&
    typeof brief.title === 'string' && typeof brief.genre === 'string' &&
    typeof brief.mood === 'string' && typeof brief.creativeDirection === 'string' &&
    ['instrumental', 'vocal', 'undecided'].includes(String(brief.vocalMode)) &&
    stages.has(String(value.stage)) && statuses.has(String(value.status)) &&
    Number.isInteger(value.revision) && Number(value.revision) >= 0 &&
    Number.isFinite(value.createdAt) && Number.isFinite(value.updatedAt);
}

function isEvidence(value: unknown): value is ProducerGateEvidence[] {
  return Array.isArray(value) && value.length <= 100 &&
    value.every((item) => isRecord(item) && typeof item.id === 'string' &&
      typeof item.note === 'string' && typeof item.verifiedByUser === 'boolean');
}

function isDraft(value: unknown): value is ProducerWorkspaceDraft {
  if (!isRecord(value) || !isRecord(value.brief) || !(value.project === null || isProject(value.project)) || !isRecord(value.evidence)) return false;
  const brief = value.brief;
  if (!['title', 'genre', 'mood', 'bpm', 'key', 'duration', 'creativeDirection'].every((key) => typeof brief[key] === 'string') || !['instrumental', 'vocal', 'undecided'].includes(String(brief.vocalMode))) return false;
  return Object.entries(value.evidence).every(([key, evidence]) => gates.has(key as ProducerGateId) && isEvidence(evidence));
}

export function loadProducerWorkspace(storage: StorageLike): DraftLoadResult {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (raw === null) return { ok: true, draft: null };
    if (new TextEncoder().encode(raw).byteLength > MAX_DRAFT_BYTES) {
      return { ok: false, error: 'Saved producer draft exceeds the safe 512 KiB limit.' };
    }
    const envelope: unknown = JSON.parse(raw);
    if (!isRecord(envelope) || envelope.version !== SCHEMA_VERSION || !isDraft(envelope.draft)) {
      return { ok: false, error: 'Saved producer draft is invalid or from an unsupported version; it was not overwritten.' };
    }
    return { ok: true, draft: envelope.draft };
  } catch {
    return { ok: false, error: 'Could not read the saved producer draft; it was not overwritten.' };
  }
}

export function saveProducerWorkspace(storage: StorageLike, draft: ProducerWorkspaceDraft): { ok: true } | { ok: false; error: string } {
  if (!isDraft(draft)) return { ok: false, error: 'Producer draft failed validation and was not saved.' };
  try {
    const serialized = JSON.stringify({ version: SCHEMA_VERSION, draft });
    if (new TextEncoder().encode(serialized).byteLength > MAX_DRAFT_BYTES) {
      return { ok: false, error: 'Producer draft exceeds the safe 512 KiB limit.' };
    }
    storage.setItem(STORAGE_KEY, serialized);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Browser storage is unavailable or full; your current workspace remains open but may not survive a reload.' };
  }
}

export function clearProducerWorkspace(storage: StorageLike): { ok: true } | { ok: false; error: string } {
  try {
    storage.removeItem(STORAGE_KEY);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not clear the saved draft; the existing data was left untouched.' };
  }
}
