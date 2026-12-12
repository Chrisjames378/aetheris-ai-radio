export interface DjQueueTrack {
  id: string;
  title: string;
  tempoBpm?: number | null;
  key?: string | null;
  energy?: number | null;
  durationSeconds?: number | null;
  genre?: string | null;
}

export interface DjQueueOptions {
  startTrackId?: string;
  targetEnergy?: number;
  maxTracks?: number;
  maxOverlapSeconds?: number;
}

export interface DjQueueEntry {
  position: number;
  track: DjQueueTrack;
  transitionFromPrevious: null | {
    bpmDifference: number | null;
    energyDifference: number | null;
    keyCompatibility: 'compatible' | 'nearby' | 'unknown' | 'distant';
    overlapSeconds: number;
    score: number;
    reasons: string[];
  };
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function normalizedTempoDifference(a?: number | null, b?: number | null): number | null {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !a || !b || a < 30 || a > 300 || b < 30 || b > 300) return null;
  const ratios = [0.5, 1, 2];
  return Math.min(...ratios.map((ratio) => Math.abs(a! - b! * ratio) / Math.max(a!, b! * ratio)));
}

function camelotPosition(value?: string | null): { number: number; mode: 'A' | 'B' } | null {
  const match = value?.trim().toUpperCase().match(/^(1[0-2]|[1-9])([AB])$/);
  return match ? { number: Number(match[1]), mode: match[2] as 'A' | 'B' } : null;
}

function keyDistance(a?: string | null, b?: string | null): { distance: number; compatibility: DjQueueEntry['transitionFromPrevious'] extends infer T ? T extends {keyCompatibility: infer K} ? K : never : never } {
  const first = camelotPosition(a);
  const second = camelotPosition(b);
  if (!first || !second) return { distance: 0.35, compatibility: 'unknown' };
  const circleDistance = Math.min((first.number - second.number + 12) % 12, (second.number - first.number + 12) % 12);
  if (circleDistance === 0 && first.mode === second.mode) return { distance: 0, compatibility: 'compatible' };
  if (circleDistance === 0 && first.mode !== second.mode) return { distance: 0.25, compatibility: 'compatible' };
  if (circleDistance === 1 && first.mode === second.mode) return { distance: 0.2, compatibility: 'nearby' };
  if (circleDistance === 1) return { distance: 0.35, compatibility: 'nearby' };
  return { distance: Math.min(1, circleDistance / 6), compatibility: 'distant' };
}

function validEnergy(value?: number | null): number | null {
  return Number.isFinite(value) && value! >= 0 && value! <= 1 ? value! : null;
}

function transitionScore(previous: DjQueueTrack, next: DjQueueTrack, targetEnergy: number, maxOverlap: number) {
  const bpmDifference = normalizedTempoDifference(previous.tempoBpm, next.tempoBpm);
  const previousEnergy = validEnergy(previous.energy);
  const nextEnergy = validEnergy(next.energy);
  const energyDifference = previousEnergy === null || nextEnergy === null ? null : nextEnergy - previousEnergy;
  const key = keyDistance(previous.key, next.key);
  const bpmCost = bpmDifference === null ? 0.22 : clamp(bpmDifference, 0, 1);
  const energyCost = energyDifference === null ? 0.2 : Math.abs(energyDifference) * 0.65 + Math.max(0, targetEnergy - nextEnergy!) * 0.18;
  const genreCost = previous.genre && next.genre && previous.genre.toLowerCase() === next.genre.toLowerCase() ? 0.04 : 0;
  const score = clamp(1 - (bpmCost * 0.42 + key.distance * 0.28 + energyCost * 0.25 + genreCost), 0, 1);
  const durations = [previous.durationSeconds, next.durationSeconds].filter((value): value is number => Number.isFinite(value) && value! > 0);
  const overlapSeconds = durations.length === 2 ? Math.max(0, Math.min(maxOverlap, durations[0] * 0.2, durations[1] * 0.2)) : 0;
  const reasons = [
    bpmDifference === null ? 'Tempo unavailable; neutral fallback applied.' : bpmDifference <= 0.04 ? 'Tempo is closely aligned, including half/double-time matching.' : 'Tempo difference considered in transition score.',
    key.compatibility === 'unknown' ? 'Key compatibility unavailable.' : `Harmonic relationship: ${key.compatibility}.`,
    energyDifference === null ? 'Energy metadata unavailable.' : energyDifference > 0.08 ? 'Energy rises into the next track.' : energyDifference < -0.08 ? 'Energy steps down into the next track.' : 'Energy remains relatively steady.',
  ];
  return { bpmDifference, energyDifference, keyCompatibility: key.compatibility, overlapSeconds, score, reasons };
}

export function planAutomaticDjQueue(tracks: readonly DjQueueTrack[], options: DjQueueOptions = {}): DjQueueEntry[] {
  if (!Array.isArray(tracks)) throw new Error('Tracks must be supplied as a list.');
  const seen = new Set<string>();
  const valid = tracks.filter((track) => {
    if (!track || typeof track.id !== 'string' || !track.id.trim() || typeof track.title !== 'string' || !track.title.trim() || seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
  if (!valid.length) return [];
  const maxTracks = Number.isInteger(options.maxTracks) ? clamp(options.maxTracks!, 1, 100) : 30;
  const maxOverlap = Number.isFinite(options.maxOverlapSeconds) ? clamp(options.maxOverlapSeconds!, 0, 12) : 8;
  const targetEnergy = Number.isFinite(options.targetEnergy) ? clamp(options.targetEnergy!, 0, 1) : 0.55;
  const startIndex = options.startTrackId ? valid.findIndex((track) => track.id === options.startTrackId) : 0;
  const remaining = valid.filter((track) => track.id !== valid[Math.max(0, startIndex)].id);
  const first = valid[Math.max(0, startIndex)];
  const result: DjQueueEntry[] = [{ position: 1, track: first, transitionFromPrevious: null }];
  while (remaining.length && result.length < maxTracks) {
    const previous = result[result.length - 1].track;
    const scored = remaining.map((track) => ({ track, transition: transitionScore(previous, track, targetEnergy, maxOverlap) }));
    scored.sort((a, b) => b.transition.score - a.transition.score || a.track.title.localeCompare(b.track.title) || a.track.id.localeCompare(b.track.id));
    const chosen = scored[0];
    remaining.splice(remaining.findIndex((track) => track.id === chosen.track.id), 1);
    result.push({ position: result.length + 1, track: chosen.track, transitionFromPrevious: chosen.transition });
  }
  return result;
}
