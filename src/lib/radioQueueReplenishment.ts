import { listMusicTracks, type MusicTrack } from './musicLibrary';
import type { LocalDjTrack } from './localDjPlayback';

export interface BroadcastQueueOptions {
  genre?: string;
  maxTracks?: number;
  excludeTrackIds?: readonly string[];
}

const MAX_QUEUE_TRACKS = 8;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_TRACK_SECONDS = 300;

/**
 * Select only saved master recordings explicitly cleared for broadcast or
 * commercial use. Unknown/personal-only rights are never assumed eligible.
 */
export function selectBroadcastQueueTracks(
  tracks: readonly Pick<MusicTrack, 'id' | 'title' | 'genre' | 'kind' | 'status' | 'usagePermission' | 'audioBlob' | 'durationSeconds'>[],
  options: BroadcastQueueOptions = {},
): LocalDjTrack[] {
  const maxTracks = options.maxTracks ?? MAX_QUEUE_TRACKS;
  if (!Number.isInteger(maxTracks) || maxTracks < 1 || maxTracks > MAX_QUEUE_TRACKS) {
    throw new Error('Broadcast queue size must be between one and eight tracks.');
  }
  const excluded = new Set(options.excludeTrackIds ?? []);
  const genre = options.genre?.trim().toLocaleLowerCase();
  const selected: LocalDjTrack[] = [];
  const seen = new Set<string>();

  for (const track of tracks) {
    if (!track.id || seen.has(track.id) || excluded.has(track.id)) continue;
    if (track.kind !== 'master' || !['approved', 'on_air'].includes(track.status)) continue;
    if (!['broadcast', 'commercial'].includes(track.usagePermission)) continue;
    if (!(track.audioBlob instanceof Blob) || track.audioBlob.size === 0 || track.audioBlob.size > MAX_AUDIO_BYTES) continue;
    if (track.durationSeconds !== null && (!Number.isFinite(track.durationSeconds) || track.durationSeconds <= 0 || track.durationSeconds > MAX_TRACK_SECONDS)) continue;
    if (genre && track.genre.trim().toLocaleLowerCase() !== genre) continue;
    seen.add(track.id);
    selected.push({ id: track.id, title: track.title, audioBlob: track.audioBlob });
    if (selected.length >= maxTracks) break;
  }
  return selected;
}

/** Read the local music library and produce a bounded, rights-filtered DJ queue. */
export async function loadBroadcastQueueFromLibrary(options: BroadcastQueueOptions = {}): Promise<LocalDjTrack[]> {
  const tracks = await listMusicTracks();
  return selectBroadcastQueueTracks(tracks, options);
}
