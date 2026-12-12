import type { StationGenre } from '../src/types/radio.ts';
import { BroadcastPlaybackWorker, type BroadcastPlaybackResult } from './broadcastPlaybackWorker.ts';

export interface BroadcastPlaybackSupervisorOptions {
  workers: Partial<Record<StationGenre, BroadcastPlaybackWorker>>;
  pollIntervalMs?: number;
  onResult?: (stationId: StationGenre, result: BroadcastPlaybackResult) => void;
  onError?: (stationId: StationGenre, error: unknown) => void;
}

/**
 * Opt-in lifecycle wrapper for one playback worker per configured station.
 * It prevents overlapping claims per station and never creates storage,
 * credentials or ACL policy itself. Callers must construct workers only after
 * their durable volume and tenant-aware station authorization are ready.
 */
export class BroadcastPlaybackSupervisor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly inFlight = new Set<StationGenre>();
  private readonly pollIntervalMs: number;

  constructor(private readonly options: BroadcastPlaybackSupervisorOptions) {
    this.pollIntervalMs = options.pollIntervalMs ?? 1_000;
    if (!Number.isInteger(this.pollIntervalMs) || this.pollIntervalMs < 250 || this.pollIntervalMs > 60_000) {
      throw new Error('Playback supervisor poll interval must be between 250ms and 60 seconds.');
    }
  }

  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), this.pollIntervalMs);
    this.timer.unref?.();
    this.poll();
  }

  public stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  public activeStations(): StationGenre[] {
    return [...this.inFlight];
  }

  private poll(): void {
    for (const [stationId, worker] of Object.entries(this.options.workers) as [StationGenre, BroadcastPlaybackWorker][]) {
      if (!worker || this.inFlight.has(stationId)) continue;
      this.inFlight.add(stationId);
      void worker.runOnce(stationId)
        .then((result) => this.options.onResult?.(stationId, result))
        .catch((error) => this.options.onError?.(stationId, error))
        .finally(() => this.inFlight.delete(stationId));
    }
  }
}
