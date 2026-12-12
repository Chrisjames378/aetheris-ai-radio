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
  private readonly pending = new Set<Promise<void>>();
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

  /** Stops scheduling new claims; in-flight work is allowed to finish. */
  public stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Stops scheduling and waits for active station workers to settle.
   * Returns false if the caller's graceful-shutdown deadline expires.
   */
  public async stopAndWait(timeoutMs = 30_000): Promise<boolean> {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 360_000) {
      throw new Error('Playback supervisor shutdown timeout must be between 0 and 6 minutes.');
    }
    this.stop();
    if (this.pending.size === 0) return true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const drained = Promise.allSettled([...this.pending]).then(() => true);
    const expired = new Promise<false>((resolve) => {
      // Keep the event loop alive while a caller awaits the bounded shutdown result.
      timeout = setTimeout(() => resolve(false), timeoutMs);
    });
    const result = await Promise.race([drained, expired]);
    if (timeout) clearTimeout(timeout);
    return result;
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  public activeStations(): StationGenre[] {
    return [...this.inFlight];
  }

  private poll(): void {
    if (!this.timer) return;
    for (const [stationId, worker] of Object.entries(this.options.workers) as [StationGenre, BroadcastPlaybackWorker][]) {
      if (!worker || this.inFlight.has(stationId)) continue;
      this.inFlight.add(stationId);
      let task!: Promise<void>;
      task = worker.runOnce(stationId)
        .then((result) => {
          try { this.options.onResult?.(stationId, result); }
          catch (error) { this.reportError(stationId, error); }
        })
        .catch((error) => this.reportError(stationId, error))
        .finally(() => {
          this.inFlight.delete(stationId);
          this.pending.delete(task);
        });
      this.pending.add(task);
    }
  }

  private reportError(stationId: StationGenre, error: unknown): void {
    try { this.options.onError?.(stationId, error); }
    catch { /* Observability callbacks must not crash the worker supervisor. */ }
  }
}
