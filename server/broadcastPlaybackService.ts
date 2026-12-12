import type { BroadcastPlaybackSupervisor } from './broadcastPlaybackSupervisor.ts';

export interface BroadcastPlaybackServiceOptions {
  initializeAssetStore: () => Promise<void>;
  initializeStationQueue: () => Promise<void>;
  supervisor: Pick<BroadcastPlaybackSupervisor, 'start' | 'stop' | 'stopAndWait' | 'isRunning'>;
}

/** Explicit opt-in lifecycle. Persistence is initialized before workers can claim queue items. */
export class BroadcastPlaybackService {
  private startPromise: Promise<void> | null = null;
  private started = false;

  constructor(private readonly options: BroadcastPlaybackServiceOptions) {}

  public async start(): Promise<void> {
    if (this.started) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.initializeAndStart();
    try {
      await this.startPromise;
      this.started = true;
    } finally {
      this.startPromise = null;
    }
  }

  private async initializeAndStart(): Promise<void> {
    await Promise.all([
      this.options.initializeAssetStore(),
      this.options.initializeStationQueue(),
    ]);
    this.options.supervisor.start();
  }

  public stop(): void {
    this.options.supervisor.stop();
    this.started = false;
  }

  public async stopAndWait(timeoutMs = 30_000): Promise<boolean> {
    this.options.supervisor.stop();
    const drained = await this.options.supervisor.stopAndWait(timeoutMs);
    if (drained) this.started = false;
    return drained;
  }

  public isRunning(): boolean {
    return this.started && this.options.supervisor.isRunning();
  }
}
