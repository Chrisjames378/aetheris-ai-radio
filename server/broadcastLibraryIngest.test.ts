import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BroadcastIngestError,
  ingestBroadcastMaster,
  MAX_BROADCAST_INGEST_BYTES,
  type BroadcastMasterIngestInput,
} from './broadcastLibraryIngest.ts';

function wavBytes(size = 16): Uint8Array {
  const bytes = new Uint8Array(Math.max(size, 12));
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x41, 0x56, 0x45], 8);
  return bytes;
}

function input(overrides: Partial<BroadcastMasterIngestInput> = {}): BroadcastMasterIngestInput {
  return {
    actorId: 'owner-1',
    stationId: 'drum-and-bass',
    trackId: 'master-1',
    title: 'Night Signal',
    genre: 'Drum & Bass',
    status: 'approved',
    usagePermission: 'broadcast',
    rightsConfirmedBy: 'owner-1',
    durationSeconds: 180,
    mimeType: 'audio/wav',
    bytes: wavBytes(),
    ...overrides,
  };
}

function dependencies(options: {
  authorized?: boolean;
  failStore?: boolean;
  failQueue?: boolean;
  alreadyStored?: boolean;
  onDelete?: (id: string) => void;
} = {}) {
  const stored: string[] = [];
  const queued: string[] = [];
  const idempotencyKeys: string[] = [];
  const deleted: string[] = [];
  return {
    stored, queued, deleted, idempotencyKeys,
    deps: {
      authorize: async () => options.authorized ?? true,
      store: {
        put: async (asset: { assetId: string }) => {
          if (options.failStore) throw new Error('storage unavailable');
          if (options.alreadyStored) return false;
          stored.push(asset.assetId);
          return true;
        },
        delete: async (id: string) => { deleted.push(id); options.onDelete?.(id); },
      },
      stationQueue: {
        enqueue: async (_stationId: string, asset: { assetId: string }, idempotencyKey: string) => {
          if (options.failQueue) throw new Error('queue unavailable');
          queued.push(asset.assetId);
          idempotencyKeys.push(idempotencyKey);
        },
      },
      now: () => new Date('2026-12-13T00:00:00.000Z'),
      createId: () => 'asset-fixed-id',
    },
  };
}

test('ingests a WAV master after station authorization and explicit rights confirmation', async () => {
  const harness = dependencies();
  const asset = await ingestBroadcastMaster(input(), harness.deps);
  assert.equal(asset.assetId, 'asset-fixed-id');
  assert.equal(asset.format, 'wav');
  assert.equal(asset.stationId, 'drum-and-bass');
  assert.equal(asset.rights.usagePermission, 'broadcast');
  assert.equal(asset.rights.confirmedBy, 'owner-1');
  assert.equal(asset.sha256.length, 64);
  assert.equal(asset.idempotencyKey.length, 64);
  assert.deepEqual(harness.idempotencyKeys, [asset.idempotencyKey]);
  assert.deepEqual(harness.stored, ['asset-fixed-id']);
  assert.deepEqual(harness.queued, ['asset-fixed-id']);
});

test('fails closed when station authorization is unavailable', async () => {
  const harness = dependencies();
  const deps = { ...harness.deps, authorize: async () => { throw new Error('ACL database unavailable'); } };
  await assert.rejects(() => ingestBroadcastMaster(input(), deps), (error: unknown) =>
    error instanceof BroadcastIngestError && error.code === 'AUTHORIZATION_UNAVAILABLE');
  assert.deepEqual(harness.stored, []);
  assert.deepEqual(harness.queued, []);
});

test('rejects unauthorized station publication before storage', async () => {
  const harness = dependencies({ authorized: false });
  await assert.rejects(() => ingestBroadcastMaster(input(), harness.deps), (error: unknown) =>
    error instanceof BroadcastIngestError && error.code === 'UNAUTHORIZED');
  assert.deepEqual(harness.stored, []);
});

test('rejects personal, unknown or unconfirmed rights', async () => {
  const harness = dependencies();
  for (const changes of [
    { usagePermission: 'personal' as never },
    { status: 'draft' as never },
    { rightsConfirmedBy: 'someone-else' },
  ]) {
    await assert.rejects(() => ingestBroadcastMaster(input(changes), harness.deps), (error: unknown) =>
      error instanceof BroadcastIngestError && error.code === 'INVALID_INPUT');
  }
  assert.deepEqual(harness.stored, []);
});

test('rejects mismatched audio signature and MIME type', async () => {
  const harness = dependencies();
  await assert.rejects(() => ingestBroadcastMaster(input({ bytes: new Uint8Array([1, 2, 3]) }), harness.deps), (error: unknown) =>
    error instanceof BroadcastIngestError && error.code === 'UNSUPPORTED_AUDIO');
  assert.deepEqual(harness.stored, []);
});

test('rejects oversized, empty and overlong audio', async () => {
  const harness = dependencies();
  await assert.rejects(() => ingestBroadcastMaster(input({ bytes: new Uint8Array(MAX_BROADCAST_INGEST_BYTES + 1) }), harness.deps));
  await assert.rejects(() => ingestBroadcastMaster(input({ bytes: new Uint8Array() }), harness.deps));
  await assert.rejects(() => ingestBroadcastMaster(input({ durationSeconds: 301 }), harness.deps));
  assert.deepEqual(harness.stored, []);
});

test('rejects malformed station IDs', async () => {
  const harness = dependencies();
  await assert.rejects(() => ingestBroadcastMaster(input({ stationId: '../public' }), harness.deps), (error: unknown) =>
    error instanceof BroadcastIngestError && error.code === 'INVALID_INPUT');
});

test('does not enqueue when durable storage fails', async () => {
  const harness = dependencies({ failStore: true });
  await assert.rejects(() => ingestBroadcastMaster(input(), harness.deps), (error: unknown) =>
    error instanceof BroadcastIngestError && error.code === 'STORAGE_FAILED');
  assert.deepEqual(harness.queued, []);
});

test('rolls back stored asset when station queue handoff fails', async () => {
  const harness = dependencies({ failQueue: true });
  await assert.rejects(() => ingestBroadcastMaster(input(), harness.deps), (error: unknown) =>
    error instanceof BroadcastIngestError && error.code === 'QUEUE_FAILED');
  assert.deepEqual(harness.stored, ['asset-fixed-id']);
  assert.deepEqual(harness.deleted, ['asset-fixed-id']);
  assert.deepEqual(harness.queued, []);
});

test('supports OGG and MP3 signatures only with matching MIME types', async () => {
  const harness = dependencies();
  const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0]);
  const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0]);
  assert.equal((await ingestBroadcastMaster(input({ bytes: ogg, mimeType: 'audio/ogg' }), harness.deps)).format, 'ogg');
  assert.equal((await ingestBroadcastMaster(input({ bytes: mp3, mimeType: 'audio/mpeg' }), harness.deps)).format, 'mp3');
});


test('broadcast queue idempotency key is stable for retries and changes with content', async () => {
  const firstHarness = dependencies();
  const first = await ingestBroadcastMaster(input(), firstHarness.deps);
  const retryHarness = dependencies();
  const retry = await ingestBroadcastMaster(input(), retryHarness.deps);
  assert.equal(first.idempotencyKey, retry.idempotencyKey);

  const changedHarness = dependencies();
  const changedBytes = wavBytes();
  changedBytes[4] = 0x7f;
  const changed = await ingestBroadcastMaster(input({ bytes: changedBytes }), changedHarness.deps);
  assert.notEqual(first.idempotencyKey, changed.idempotencyKey);
  assert.equal(changedHarness.idempotencyKeys[0], changed.idempotencyKey);
});


test('default storage asset ID is stable across identical ingest retries', async () => {
  const firstHarness = dependencies();
  const { createId: _firstId, ...firstDeps } = firstHarness.deps;
  const first = await ingestBroadcastMaster(input(), firstDeps);

  const retryHarness = dependencies();
  const { createId: _retryId, ...retryDeps } = retryHarness.deps;
  const retry = await ingestBroadcastMaster(input(), retryDeps);
  assert.equal(first.assetId, retry.assetId);
  assert.equal(first.idempotencyKey, retry.idempotencyKey);

  const changedBytes = wavBytes();
  changedBytes[4] = 0x7f;
  const changedHarness = dependencies();
  const { createId: _changedId, ...changedDeps } = changedHarness.deps;
  const changed = await ingestBroadcastMaster(input({ bytes: changedBytes }), changedDeps);
  assert.notEqual(first.assetId, changed.assetId);
});


test('does not delete a pre-existing content-addressed object when retry queue handoff fails', async () => {
  const harness = dependencies({ failQueue: true, alreadyStored: true });
  await assert.rejects(() => ingestBroadcastMaster(input(), harness.deps), (error: unknown) =>
    error instanceof BroadcastIngestError && error.code === 'QUEUE_FAILED');
  assert.deepEqual(harness.deleted, []);
});
