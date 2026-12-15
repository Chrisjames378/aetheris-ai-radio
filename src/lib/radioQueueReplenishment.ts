import { listMusicTracks, type MusicTrack } from './musicLibrary';
import type { LocalDjPlaybackSnapshot, LocalDjTrack } from './localDjPlayback';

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

  async replenish(currentQueueTrackIds: readonly string[] = [], maxTracksOverride?: number): Promise<BroadcastQueueBatch> {
    if (this.pending) return this.pending;
    const recent = this.historyLimit === 0 ? [] : this.recentTrackIds.slice(-this.historyLimit);
    const excluded = [...new Set([...recent, ...currentQueueTrackIds])];
    const task = (async () => {
      const libraryTracks = await this.loadTracks();
      const configuredMax = this.options.maxTracks ?? MAX_QUEUE_TRACKS;
      const maxTracks = maxTracksOverride === undefined ? configuredMax : Math.min(configuredMax, maxTracksOverride);
      if (!Number.isInteger(maxTracks) || maxTracks < 1 || maxTracks > MAX_QUEUE_TRACKS) {
        throw new Error('Requested replenishment capacity must be between one and eight tracks.');
      }
      const tracks = selectBroadcastQueueTracks(libraryTracks, {
        genre: this.options.genre,
        maxTracks,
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


export interface BroadcastQueuePlaybackTarget {
  appendTracks(tracks: readonly LocalDjTrack[], overlapSeconds?: number, matchLevels?: boolean): Promise<void>;
  getQueuedTrackIds(): string[];
  subscribe(listener: (snapshot: LocalDjPlaybackSnapshot) => void): () => void;
}

export interface AutomaticBroadcastQueueControllerOptions {
  lowWaterMark?: number;
  targetQueueSize?: number;
  overlapSeconds?: number;
  matchLevels?: boolean;
  onStatus?: (status: AutomaticBroadcastQueueStatus) => void;
}

export interface AutomaticBroadcastQueueStatus {
  state: 'idle' | 'checking' | 'appended' | 'exhausted' | 'error' | 'disposed';
  appendedCount: number;
  message: string;
  error?: string;
}

/**
 * Keeps an active local DJ queue topped up from rights-cleared library masters.
 * The host must create this controller only for an explicitly enabled broadcast.
 */
export class AutomaticBroadcastQueueController {
  private unsubscribe: (() => void) | null = null;
  private inFlight = false;
  private disposed = false;
  private exhausted = false;
  private failed = false;
  private lastPlayedTrackId: string | null = null;
  private status: AutomaticBroadcastQueueStatus = { state: 'idle', appendedCount: 0, message: 'Automatic queue controller ready.' };
  private readonly lowWaterMark: number;
  private readonly targetQueueSize: number;
  private readonly overlapSeconds: number;
  private readonly matchLevels: boolean;

  constructor(
    private readonly playback: BroadcastQueuePlaybackTarget,
    private readonly replenisher: BroadcastQueueReplenisher,
    options: AutomaticBroadcastQueueControllerOptions = {},
  ) {
    this.lowWaterMark = options.lowWaterMark ?? 2;
    this.targetQueueSize = options.targetQueueSize ?? MAX_QUEUE_TRACKS;
    this.overlapSeconds = options.overlapSeconds ?? 5;
    this.matchLevels = options.matchLevels ?? true;
    if (!Number.isInteger(this.lowWaterMark) || this.lowWaterMark < 0 || this.lowWaterMark >= MAX_QUEUE_TRACKS) {
      throw new Error('Automatic queue low-water mark must be between zero and seven.');
    }
    if (!Number.isInteger(this.targetQueueSize) || this.targetQueueSize < 1 || this.targetQueueSize > MAX_QUEUE_TRACKS || this.targetQueueSize <= this.lowWaterMark) {
      throw new Error('Automatic queue target must be between one and eight and above the low-water mark.');
    }
    if (!Number.isFinite(this.overlapSeconds) || this.overlapSeconds < 0 || this.overlapSeconds > 12) {
      throw new Error('Automatic queue crossfade must be between zero and twelve seconds.');
    }
    this.onStatus = options.onStatus;
    this.unsubscribe = this.playback.subscribe((snapshot) => { void this.handleSnapshot(snapshot); });
  }

  private readonly onStatus?: (status: AutomaticBroadcastQueueStatus) => void;

  getStatus(): AutomaticBroadcastQueueStatus { return { ...this.status }; }

  private setStatus(status: AutomaticBroadcastQueueStatus): void {
    this.status = status;
    this.onStatus?.(this.getStatus());
  }

  private async handleSnapshot(snapshot: LocalDjPlaybackSnapshot): Promise<void> {
    if (this.disposed) return;
    if (snapshot.currentTrackId && snapshot.currentTrackId !== this.lastPlayedTrackId) {
      this.lastPlayedTrackId = snapshot.currentTrackId;
      this.replenisher.recordPlayed(snapshot.currentTrackId);
    }
    if (snapshot.status !== 'playing' || this.inFlight || this.exhausted || this.failed || snapshot.trackCount > this.lowWaterMark) return;
    const queuedIds = this.playback.getQueuedTrackIds();
    const capacity = Math.min(this.targetQueueSize - queuedIds.length, MAX_QUEUE_TRACKS - queuedIds.length);
    if (capacity < 1) return;
    this.inFlight = true;
    this.setStatus({ state: 'checking', appendedCount: 0, message: 'Finding the next rights-cleared tracks…' });
    try {
      const batch = await this.replenisher.replenish(queuedIds, capacity);
      if (this.disposed) return;
      if (!batch.tracks.length) {
        this.exhausted = true;
        this.setStatus({ state: 'exhausted', appendedCount: 0, message: 'No eligible new tracks are available. Radio queue needs more approved masters.' });
        return;
      }
      await this.playback.appendTracks(batch.tracks, this.overlapSeconds, this.matchLevels);
      if (this.disposed) return;
      this.setStatus({ state: 'appended', appendedCount: batch.tracks.length, message: `Added ${batch.tracks.length} track(s) to the live queue.` });
    } catch (error) {
      this.failed = true;
      if (!this.disposed) this.setStatus({
        state: 'error',
        appendedCount: 0,
        message: 'Automatic queue replenishment failed; current playback was not reported as extended.',
        error: error instanceof Error ? error.message : 'Unknown queue replenishment error.',
      });
    } finally {
      this.inFlight = false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.setStatus({ state: 'disposed', appendedCount: 0, message: 'Automatic queue controller stopped.' });
  }
}
