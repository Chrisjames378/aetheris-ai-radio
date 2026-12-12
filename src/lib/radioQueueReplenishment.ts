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


export interface BroadcastQueueReplenisherOptions extends BroadcastQueueOptions {
  /** Keep this many recent IDs out of the next batch to prevent immediate repeats. */
  recentHistoryLimit?: number;
  /** Injectable library reader keeps replenishment deterministic in tests. */
  loadTracks?: () => Promise<MusicTrack[]>;
}

export interface BroadcastQueueBatch {
  tracks: LocalDjTrack[];
  excludedRecentTrackCount: number;
  exhausted: boolean;
}

/**
 * Produces the next bounded batch when the playback host asks for more.
 * It never starts audio or silently loops the same track; the host decides
 * when to request and append the next batch at a safe queue boundary.
 */
export class BroadcastQueueReplenisher {
  private recentTrackIds: string[] = [];
  private pending: Promise<BroadcastQueueBatch> | null = null;
  private readonly historyLimit: number;
  private readonly loadTracks: () => Promise<MusicTrack[]>;

  constructor(private readonly options: BroadcastQueueReplenisherOptions = {}) {
    this.historyLimit = options.recentHistoryLimit ?? 16;
    if (!Number.isInteger(this.historyLimit) || this.historyLimit < 0 || this.historyLimit > 128) {
      throw new Error('Recent broadcast history must be between zero and 128 tracks.');
    }
    this.loadTracks = options.loadTracks ?? listMusicTracks;
  }

  recordPlayed(trackId: string): void {
    if (!trackId.trim()) return;
    if (this.historyLimit === 0) {
      this.recentTrackIds = [];
      return;
    }
    this.recentTrackIds = [...this.recentTrackIds.filter((id) => id !== trackId), trackId]
      .slice(-this.historyLimit);
  }

  getRecentTrackIds(): string[] {
    return [...this.recentTrackIds];
  }

  async replenish(currentQueueTrackIds: readonly string[] = []): Promise<BroadcastQueueBatch> {
    if (this.pending) return this.pending;
    const recent = this.historyLimit === 0 ? [] : this.recentTrackIds.slice(-this.historyLimit);
    const excluded = [...new Set([...recent, ...currentQueueTrackIds])];
    const task = (async () => {
      const libraryTracks = await this.loadTracks();
      const tracks = selectBroadcastQueueTracks(libraryTracks, {
        genre: this.options.genre,
        maxTracks: this.options.maxTracks,
        excludeTrackIds: excluded,
      });
      return {
        tracks,
        excludedRecentTrackCount: recent.length,
        exhausted: tracks.length === 0,
      };
    })();
    this.pending = task;
    try {
      return await task;
    } finally {
      if (this.pending === task) this.pending = null;
    }
  }

  resetHistory(): void {
    this.recentTrackIds = [];
  }
}
