import { createHash } from 'node:crypto';

export const MAX_BROADCAST_INGEST_BYTES = 25 * 1024 * 1024;
export const MAX_BROADCAST_INGEST_SECONDS = 300;
export const MAX_STATION_QUEUE_ITEMS = 32;

export type BroadcastAudioFormat = 'wav' | 'mp3' | 'ogg';

export interface BroadcastMasterIngestInput {
  actorId: string;
  stationId: string;
  trackId: string;
  title: string;
  genre: string;
  status: 'approved' | 'on_air';
  usagePermission: 'broadcast' | 'commercial';
  rightsConfirmedBy: string;
  durationSeconds: number;
  mimeType: string;
  bytes: Uint8Array;
}

export interface BroadcastMasterAsset {
  assetId: string;
  ownerId: string;
  stationId: string;
  trackId: string;
  title: string;
  genre: string;
  format: BroadcastAudioFormat;
  mimeType: string;
  byteLength: number;
  durationSeconds: number;
  sha256: string;
  /** Stable per owner/station/track/content so durable queues can deduplicate retries. */
  idempotencyKey: string;
  rights: {
    status: 'approved' | 'on_air';
    usagePermission: 'broadcast' | 'commercial';
    confirmedBy: string;
    confirmedAt: string;
  };
  ingestedAt: string;
}

export interface BroadcastAssetStore {
  /** Returns true only when this call created the object; retries return false. */
  put(asset: BroadcastMasterAsset, bytes: Uint8Array): Promise<boolean>;
  delete(assetId: string): Promise<void>;
}

export interface BroadcastStationQueue {
  /** Must atomically deduplicate by idempotencyKey in the durable queue. */
  enqueue(stationId: string, asset: BroadcastMasterAsset, idempotencyKey: string): Promise<void>;
}

export interface BroadcastIngestDependencies {
  authorize(actorId: string, stationId: string): Promise<boolean>;
  store: BroadcastAssetStore;
  stationQueue: BroadcastStationQueue;
  now?: () => Date;
  createId?: () => string;
}

export class BroadcastIngestError extends Error {
  constructor(
    message: string,
    public readonly code: 'INVALID_INPUT' | 'UNAUTHORIZED' | 'AUTHORIZATION_UNAVAILABLE' | 'UNSUPPORTED_AUDIO' | 'STORAGE_FAILED' | 'QUEUE_FAILED',
  ) {
    super(message);
    this.name = 'BroadcastIngestError';
  }
}

function requiredText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') throw new BroadcastIngestError(`${field} is required.`, 'INVALID_INPUT');
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) {
    throw new BroadcastIngestError(`${field} must be between 1 and ${maxLength} characters.`, 'INVALID_INPUT');
  }
  return normalized;
}

function detectAudioFormat(bytes: Uint8Array, mimeType: string): BroadcastAudioFormat {
  const mime = mimeType.toLowerCase().split(';')[0].trim();
  const isWav = bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.subarray(8, 12)) === 'WAVE';
  const isOgg = bytes.length >= 4 && String.fromCharCode(...bytes.subarray(0, 4)) === 'OggS';
  const isMp3 = bytes.length >= 3 && (
    String.fromCharCode(...bytes.subarray(0, 3)) === 'ID3' ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  );

  if (isWav && (mime === 'audio/wav' || mime === 'audio/x-wav')) return 'wav';
  if (isOgg && (mime === 'audio/ogg' || mime === 'application/ogg')) return 'ogg';
  if (isMp3 && (mime === 'audio/mpeg' || mime === 'audio/mp3')) return 'mp3';
  throw new BroadcastIngestError('Audio signature does not match a supported WAV, MP3 or OGG MIME type.', 'UNSUPPORTED_AUDIO');
}

/**
 * Authenticated, rights-gated ingest boundary. Storage and station queue adapters
 * must be durable implementations supplied by the deployment; this module does
 * not silently fall back to process memory or ephemeral local disk.
 */
export async function ingestBroadcastMaster(
  input: BroadcastMasterIngestInput,
  dependencies: BroadcastIngestDependencies,
): Promise<BroadcastMasterAsset> {
  const actorId = requiredText(input.actorId, 'Actor ID', 128);
  const stationId = requiredText(input.stationId, 'Station ID', 48);
  const trackId = requiredText(input.trackId, 'Track ID', 128);
  const title = requiredText(input.title, 'Track title', 160);
  const genre = requiredText(input.genre, 'Genre', 64);
  const rightsConfirmedBy = requiredText(input.rightsConfirmedBy, 'Rights confirmation identity', 128);

  if (!/^[a-zA-Z0-9_-]{2,48}$/.test(stationId)) {
    throw new BroadcastIngestError('Station ID contains unsupported characters.', 'INVALID_INPUT');
  }
  if (!['approved', 'on_air'].includes(input.status) ||
      !['broadcast', 'commercial'].includes(input.usagePermission) ||
      rightsConfirmedBy !== actorId) {
    throw new BroadcastIngestError('Only the authenticated owner may submit an approved master with explicit broadcast or commercial rights confirmation.', 'INVALID_INPUT');
  }
  if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0 || input.durationSeconds > MAX_BROADCAST_INGEST_SECONDS) {
    throw new BroadcastIngestError('Track duration must be greater than zero and no more than five minutes.', 'INVALID_INPUT');
  }
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength < 1 || input.bytes.byteLength > MAX_BROADCAST_INGEST_BYTES) {
    throw new BroadcastIngestError('Audio payload must be between one byte and 25 MiB.', 'INVALID_INPUT');
  }

  const format = detectAudioFormat(input.bytes, input.mimeType);
  let authorized: boolean;
  try {
    authorized = await dependencies.authorize(actorId, stationId);
  } catch {
    throw new BroadcastIngestError('Station authorization is temporarily unavailable; no audio was stored or queued.', 'AUTHORIZATION_UNAVAILABLE');
  }
  if (!authorized) {
    throw new BroadcastIngestError('Actor is not authorized to publish to this station.', 'UNAUTHORIZED');
  }

  const now = dependencies.now?.() ?? new Date();
  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const idempotencyKey = createHash('sha256')
    .update(`${actorId}\0${stationId}\0${trackId}\0${sha256}`)
    .digest('hex');
  // Stable default IDs make storage retries converge on the same object. A
  // deployment may inject its own ID factory, but it must preserve this
  // idempotency property if it is used with a retrying queue.
  const assetId = dependencies.createId?.() ?? `broadcast_${idempotencyKey.slice(0, 24)}`;
  const asset: BroadcastMasterAsset = {
    assetId,
    ownerId: actorId,
    stationId,
    trackId,
    title,
    genre,
    format,
    mimeType: input.mimeType.toLowerCase().split(';')[0].trim(),
    byteLength: input.bytes.byteLength,
    durationSeconds: input.durationSeconds,
    sha256,
    idempotencyKey,
    rights: {
      status: input.status,
      usagePermission: input.usagePermission,
      confirmedBy: actorId,
      confirmedAt: now.toISOString(),
    },
    ingestedAt: now.toISOString(),
  };

  let newlyStored = false;
  try {
    newlyStored = await dependencies.store.put(asset, input.bytes);
  } catch {
    throw new BroadcastIngestError('Broadcast asset storage failed; the track was not queued.', 'STORAGE_FAILED');
  }

  try {
    await dependencies.stationQueue.enqueue(stationId, asset, idempotencyKey);
  } catch {
    try {
      // Never remove a pre-existing object that an earlier successful queue item may reference.
      if (newlyStored) await dependencies.store.delete(assetId);
    } catch {
      // Keep the queue failure as the primary error; orphan cleanup is observable to the adapter.
    }
    throw new BroadcastIngestError('Station queue handoff failed; the stored asset was scheduled for cleanup.', 'QUEUE_FAILED');
  }

  return asset;
}
