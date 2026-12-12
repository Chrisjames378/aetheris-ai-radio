export interface QueueTrack { id: string; durationMs: number; bpm?: number; energy?: number; }
export interface QueueTransition { fromId: string; toId: string; overlapMs: number; bpmDelta?: number; energyDelta?: number; }
export function planQueueTransition(from: QueueTrack, to: QueueTrack, requestedOverlapMs: number): QueueTransition {
  for (const track of [from, to]) {
    if (!track.id.trim() || !Number.isFinite(track.durationMs) || track.durationMs <= 0) throw new Error('Queue tracks need an ID and positive duration.');
    if (track.bpm !== undefined && (!Number.isFinite(track.bpm) || track.bpm < 30 || track.bpm > 300)) throw new Error('Track BPM is outside the supported range.');
    if (track.energy !== undefined && (!Number.isFinite(track.energy) || track.energy < 0 || track.energy > 1)) throw new Error('Track energy must be between 0 and 1.');
  }
  if (!Number.isFinite(requestedOverlapMs) || requestedOverlapMs < 0) throw new Error('Transition overlap must be non-negative.');
  const safeOverlap = Math.min(Math.floor(requestedOverlapMs), 12000, Math.floor(from.durationMs * 0.25), Math.floor(to.durationMs * 0.25));
  return {
    fromId: from.id, toId: to.id, overlapMs: safeOverlap,
    ...(from.bpm !== undefined && to.bpm !== undefined ? { bpmDelta: Math.round((to.bpm - from.bpm) * 10) / 10 } : {}),
    ...(from.energy !== undefined && to.energy !== undefined ? { energyDelta: Math.round((to.energy - from.energy) * 100) / 100 } : {}),
  };
}
