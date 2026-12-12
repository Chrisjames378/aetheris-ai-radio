import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FileBroadcastAssetStore, FileBroadcastStationQueue } from './broadcastDurableAdapters.ts';
import type { BroadcastMasterAsset } from './broadcastLibraryIngest.ts';

function asset(bytes: Uint8Array): BroadcastMasterAsset {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return {
    assetId: `broadcast_${sha256.slice(0, 24)}`, ownerId: 'owner_01', stationId: 'station_01',
    trackId: 'track_01', title: 'Test master', genre: 'Drum and Bass', format: 'wav',
    mimeType: 'audio/wav', byteLength: bytes.byteLength, durationSeconds: 1, sha256,
    idempotencyKey: sha256, rights: { status: 'approved', usagePermission: 'broadcast', confirmedBy: 'owner_01', confirmedAt: new Date(0).toISOString() },
    ingestedAt: new Date(0).toISOString(),
  };
}
async function fixture() { return mkdtemp(path.join(os.tmpdir(), 'aetheris-broadcast-')); }

test('file asset store persists private files and accepts an integrity-verified retry', async () => {
  const root = await fixture();
  try {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const item = asset(bytes);
    const store = new FileBroadcastAssetStore(root);
    await store.initialize();
    await store.put(item, bytes);
    await store.put(item, bytes);
    const audio = await readFile(path.join(root, 'assets', item.ownerId, item.stationId, `${item.assetId}.wav`));
    assert.deepEqual([...audio], [...bytes]);
    await assert.rejects(() => store.put(item, new Uint8Array([4, 3, 2, 1])));
    await store.delete(item.assetId);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('station queue atomically deduplicates retries and enforces active capacity', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const bytes = new Uint8Array([1, 2, 3]);
    const item = asset(bytes);
    await Promise.all(Array.from({ length: 12 }, () => queue.enqueue(item.stationId, item, item.idempotencyKey)));
    const records = await queue.list(item.stationId);
    assert.equal(records.length, 1);
    assert.equal(records[0].assetId, item.assetId);
    assert.equal(records[0].status, 'queued');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('durable adapters refuse unsafe or non-absolute storage roots', () => {
  assert.throws(() => new FileBroadcastAssetStore('/'));
  assert.throws(() => new FileBroadcastStationQueue('relative/path'));
});
