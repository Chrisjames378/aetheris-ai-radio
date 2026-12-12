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
  private stopRequested = false;

  constructor(private readonly options: BroadcastPlaybackServiceOptions) {}

  public async start(): Promise<void> {
    if (this.started) return;
    if (this.startPromise) return this.startPromise;
    this.stopRequested = false;
    const pending = this.initializeAndStart();
    this.startPromise = pending;
    try {
      this.started = await pending;
    } finally {
      this.startPromise = null;
    }
  }

  private async initializeAndStart(): Promise<boolean> {
    await Promise.all([
      this.options.initializeAssetStore(),
      this.options.initializeStationQueue(),
    ]);
    if (this.stopRequested) return false;
    this.options.supervisor.start();
    return true;
  }

  public stop(): void {
    this.stopRequested = true;
    this.options.supervisor.stop();
    this.started = false;
  }

  public async stopAndWait(timeoutMs = 30_000): Promise<boolean> {
    this.stopRequested = true;
    this.options.supervisor.stop();
    const drained = await this.options.supervisor.stopAndWait(timeoutMs);
    this.started = false;
    return drained;
  }

  public isRunning(): boolean {
    return this.started && this.options.supervisor.isRunning();
  }
}


test('shutdown during persistence initialization prevents workers starting later', async () => {
  let releaseStore!: () => void;
  const storeReady = new Promise<void>((resolve) => { releaseStore = resolve; });
  let starts = 0;
  const service = new BroadcastPlaybackService({
    initializeAssetStore: async () => { await storeReady; },
    initializeStationQueue: async () => undefined,
    supervisor: {
      start: () => { starts += 1; },
      stop: () => undefined,
      stopAndWait: async () => true,
      isRunning: () => false,
    },
  });
  const starting = service.start();
  service.stop();
  releaseStore();
  await starting;
  assert.equal(starts, 0);
  assert.equal(service.isRunning(), false);
});
