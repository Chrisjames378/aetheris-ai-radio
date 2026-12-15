import type { StationGenre } from '../src/types/radio.ts';
import { decodeBroadcastAudio, type AudioDecodeOptions } from './audioAssetDecoder.ts';
import type { BroadcastMasterAsset } from './broadcastLibraryIngest.ts';
import type { DurableBroadcastQueueRecord, FileBroadcastAssetStore, FileBroadcastStationQueue } from './broadcastDurableAdapters.ts';

export interface BroadcastPlaybackWorkerDependencies {
  store: Pick<FileBroadcastAssetStore, 'getAsset'>;
  queue: Pick<FileBroadcastStationQueue, 'claimNext' | 'complete' | 'fail'>;
  pipeline: {
    enqueueMusicPcm(stationId: StationGenre, pcm: Buffer): boolean;
    isMusicQueueIdle(stationId: StationGenre): boolean;
    clearMusicQueue(stationId: StationGenre): void;
  };
  decode?: (bytes: Uint8Array, format: BroadcastMasterAsset['format'], options?: AudioDecodeOptions) => Promise<Buffer>;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
  playbackTimeoutMs?: number;
}

export type BroadcastPlaybackResult =
  | { status: 'idle' }
  | { status: 'played'; queueId: string; assetId: string; decodedBytes: number }
  | { status: 'failed'; queueId: string; assetId: string; reason: string };

const defaultWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Single-station queue consumer. Run one worker per station per mounted
 * persistent volume. The 8-minute lease is sized to exceed the decoder's
 * 45-second timeout plus the worker's 6-minute drain ceiling. Ownership is
 * rechecked throughout handoff; longer playback or multi-host use requires
 * durable lease renewal rather than extending this local timer.
 */
export class BroadcastPlaybackWorker {
  private readonly decode: NonNullable<BroadcastPlaybackWorkerDependencies['decode']>;
  private readonly wait: NonNullable<BroadcastPlaybackWorkerDependencies['wait']>;
  private readonly now: () => number;
  private readonly playbackTimeoutMs: number;

  constructor(private readonly deps: BroadcastPlaybackWorkerDependencies) {
    this.decode = deps.decode ?? decodeBroadcastAudio;
    this.wait = deps.wait ?? defaultWait;
    this.now = deps.now ?? Date.now;
    this.playbackTimeoutMs = deps.playbackTimeoutMs ?? 360_000;
    if (!Number.isInteger(this.playbackTimeoutMs) || this.playbackTimeoutMs < 1_000 || this.playbackTimeoutMs > 360_000) {
      throw new Error('Playback drain timeout must be between 1 second and 6 minutes.');
    }
  }

  async runOnce(stationId: StationGenre): Promise<BroadcastPlaybackResult> {
    const claimed = await this.deps.queue.claimNext(stationId, 8 * 60_000, 3);
    if (!claimed) return { status: 'idle' };
    let audioQueued = false;
    const leaseExpiresAt = typeof claimed.leaseExpiresAt === 'string' ? Date.parse(claimed.leaseExpiresAt) : Number.NaN;
    const leaseIsValid = typeof claimed.leaseToken === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(claimed.leaseToken)
      && Number.isFinite(leaseExpiresAt) && leaseExpiresAt > this.now();
    const assertLeaseActive = () => {
      if (!leaseIsValid) {
        throw new Error('Playback claim has no valid, unexpired ownership lease.');
      }
      if (this.now() >= leaseExpiresAt) {
        throw new Error('Playback claim ownership lease expired before the audio handoff completed.');
      }
    };
    try {
      assertLeaseActive();
      const stored = await this.deps.store.getAsset(claimed.ownerId, stationId, claimed.assetId);
      if (!stored) throw new Error('Queued broadcast asset is missing.');
      const asset = stored.asset;
      if (claimed.stationId !== stationId || asset.assetId !== claimed.assetId || asset.ownerId !== claimed.ownerId ||
          asset.stationId !== stationId || asset.rights.confirmedBy !== asset.ownerId ||
          !['approved', 'on_air'].includes(asset.rights.status) ||
          !['broadcast', 'commercial'].includes(asset.rights.usagePermission)) {
        throw new Error('Queued broadcast asset failed ownership or rights validation.');
      }
      const pcm = await this.decode(stored.bytes, asset.format);
      // The mixer accepts only complete 44.1 kHz stereo signed-16 PCM frames.
      // Reject empty, malformed, or oversized decoder output before queue handoff.
      if (!Buffer.isBuffer(pcm) || pcm.byteLength === 0 || pcm.byteLength % 4 !== 0 || pcm.byteLength > 44_100 * 4 * 300) {
        throw new Error('Decoded broadcast audio is not valid bounded stereo PCM.');
      }
      // Decoding can take time. Recheck ownership immediately before audio becomes audible.
      assertLeaseActive();
      if (!this.deps.pipeline.enqueueMusicPcm(stationId, pcm)) {
        throw new Error('Station music queue is full or rejected decoded PCM.');
      }
      audioQueued = true;
      const deadline = this.now() + this.playbackTimeoutMs;
      while (!this.deps.pipeline.isMusicQueueIdle(stationId)) {
        assertLeaseActive();
        if (this.now() >= deadline) throw new Error('Station playback did not drain before its safety deadline.');
        await this.wait(250);
      }
      assertLeaseActive();
      await this.deps.queue.complete(stationId, claimed.queueId, claimed.leaseToken!);
      return { status: 'played', queueId: claimed.queueId, assetId: claimed.assetId, decodedBytes: pcm.byteLength };
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown playback failure';
      const recoveryErrors: string[] = [];
      if (audioQueued) {
        try {
          this.deps.pipeline.clearMusicQueue(stationId);
        } catch (cleanupError) {
          recoveryErrors.push(`station queue cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : 'unknown cleanup error'}`);
        }
      }
      if (leaseIsValid) {
        try {
          await this.deps.queue.fail(stationId, claimed.queueId, claimed.leaseToken!, 3);
        } catch (queueError) {
          recoveryErrors.push(`durable retry scheduling failed: ${queueError instanceof Error ? queueError.message : 'unknown queue error'}`);
        }
      } else {
        recoveryErrors.push('durable retry scheduling skipped because claim ownership could not be verified');
      }
      return {
        status: 'failed', queueId: claimed.queueId, assetId: claimed.assetId,
        reason: recoveryErrors.length ? `${reason}; ${recoveryErrors.join('; ')}` : reason,
      };
    }
  }
}
