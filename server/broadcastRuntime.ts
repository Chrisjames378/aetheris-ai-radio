import path from 'node:path';
import type { StationGenre } from '../src/types/radio.ts';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
import { FileBroadcastAssetStore, FileBroadcastStationQueue } from './broadcastDurableAdapters.ts';
import { createFirebaseIdTokenVerifier, type FirebaseTokenVerifierOptions } from './firebaseIdToken.ts';
import type { BroadcastIngestDependencies } from './broadcastLibraryIngest.ts';
import { BroadcastPlaybackWorker, type BroadcastPlaybackWorkerDependencies } from './broadcastPlaybackWorker.ts';
import { BroadcastPlaybackSupervisor } from './broadcastPlaybackSupervisor.ts';
import { BroadcastPlaybackService } from './broadcastPlaybackService.ts';
import type { BroadcastUploadRouteOptions } from './broadcastUploadRouter.ts';

export interface BroadcastRuntimeOptions {
  /** Must be a mounted, persistent, encrypted single-writer volume directory. */
  dataDirectory: string;
  firebase: FirebaseTokenVerifierOptions;
  authorizeStation: BroadcastIngestDependencies['authorize'];
  pipeline: ConstructorParameters<typeof BroadcastPlaybackWorker>[0]['pipeline'];
  onWorkerError?: (stationId: StationGenre, error: unknown) => void;
  /** Optional decoder injection for deterministic integration tests. Production defaults to FFmpeg. */
  decode?: BroadcastPlaybackWorkerDependencies['decode'];
}

/**
 * Explicit production composition boundary. Nothing is mounted or started by
 * importing this module: callers must provide a persistent volume, Firebase
 * project ID, tenant-aware station ACL and the real stream pipeline.
 */
export function createBroadcastRuntime(options: BroadcastRuntimeOptions) {
  if (!options.dataDirectory || !path.isAbsolute(options.dataDirectory)
    || options.dataDirectory === path.parse(options.dataDirectory).root) {
    throw new Error('Broadcast runtime requires an absolute, non-root persistent data directory.');
  }
  if (!options.firebase?.projectId?.trim()) {
    throw new Error('Broadcast runtime requires an explicit Firebase project ID.');
  }
  if (typeof options.authorizeStation !== 'function') {
    throw new Error('Broadcast runtime requires a tenant-aware station authorization function.');
  }
  const dataDirectory = path.resolve(options.dataDirectory);
  const store = new FileBroadcastAssetStore(dataDirectory);
  const queue = new FileBroadcastStationQueue(dataDirectory);
  const verifyToken = createFirebaseIdTokenVerifier(options.firebase);
  const workers: Partial<Record<StationGenre, BroadcastPlaybackWorker>> = {};
  for (const stationId of Object.keys(INITIAL_PATCHES) as StationGenre[]) {
    workers[stationId] = new BroadcastPlaybackWorker({ store, queue, pipeline: options.pipeline, decode: options.decode });
  }
  const supervisor = new BroadcastPlaybackSupervisor({
    workers,
    onError: options.onWorkerError,
  });
  const playbackService = new BroadcastPlaybackService({
    initializeAssetStore: () => store.initialize(),
    initializeStationQueue: () => queue.initialize(),
    supervisor,
  });
  const supportedStationIds = new Set(Object.keys(INITIAL_PATCHES));
  const upload: BroadcastUploadRouteOptions = {
    verifyToken,
    dependencies: {
      // Queue keys must match a real StationGenre worker; reject unknown aliases.
      authorize: async (actorId, stationId) =>
        supportedStationIds.has(stationId) && options.authorizeStation(actorId, stationId),
      store,
      stationQueue: queue,
    },
  };
  return { upload, playbackService, store, queue, supervisor, workers };
}
