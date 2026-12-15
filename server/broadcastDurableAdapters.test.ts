import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, utimes } from 'node:fs/promises';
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


test('queue claims are exclusive, leased and complete exactly once', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([9, 8, 7]));
    await queue.enqueue(item.stationId, item, item.idempotencyKey);
    const claims = await Promise.all(Array.from({ length: 8 }, () => queue.claimNext(item.stationId)));
    const claimed = claims.filter(Boolean);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0]?.status, 'playing');
    assert.equal(claimed[0]?.attempts, 1);
    await queue.complete(item.stationId, claimed[0]!.queueId, claimed[0]!.leaseToken!);
    assert.equal((await queue.list(item.stationId))[0].status, 'completed');
    await assert.rejects(() => queue.complete(item.stationId, claimed[0]!.queueId, claimed[0]!.leaseToken!));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('failed playback is retried with bounded attempts then dead-lettered', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([6, 5, 4]));
    await queue.enqueue(item.stationId, item, item.idempotencyKey);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const claimed = await queue.claimNext(item.stationId);
      assert.equal(claimed?.attempts, attempt);
      await queue.fail(item.stationId, claimed!.queueId, claimed!.leaseToken!, 3);
    }
    assert.equal((await queue.list(item.stationId))[0].status, 'failed');
    assert.equal(await queue.claimNext(item.stationId), null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('expired playback leases are recovered after a worker crash', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([3, 2, 1]));
    await queue.enqueue(item.stationId, item, item.idempotencyKey);
    const first = await queue.claimNext(item.stationId);
    const file = path.join(root, 'queues', `${item.stationId}.json`);
    const records = JSON.parse(await readFile(file, 'utf8')) as Array<{ leaseExpiresAt: string }>;
    records[0].leaseExpiresAt = new Date(0).toISOString();
    await writeFile(file, JSON.stringify(records));
    const recovered = await queue.claimNext(item.stationId);
    assert.equal(recovered?.queueId, first?.queueId);
    assert.equal(recovered?.attempts, 2);
    assert.notEqual(recovered?.leaseToken, first?.leaseToken);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('durable queue fails closed on malformed or cross-station persisted records', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const queueFile = path.join(root, 'queues', 'station_01.json');
    const malformed = [{ queueId: '../escape', stationId: 'station_01', assetId: 'asset_01',
      ownerId: 'owner_01', idempotencyKey: 'key_01', status: 'queued', attempts: 0,
      createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() }];
    await writeFile(queueFile, JSON.stringify(malformed));
    await assert.rejects(() => queue.list('station_01'), /failed validation/);
    await assert.rejects(() => queue.claimNext('station_01'), /failed validation/);
    await assert.rejects(() => queue.enqueue('station_01', asset(new Uint8Array([7, 7])), 'key_02'), /failed validation/);
    assert.deepEqual(JSON.parse(await readFile(queueFile, 'utf8')), malformed);

    const invalidLeaseToken = [{ ...malformed[0], queueId: 'queue_01', leaseToken: 'zzzzzzzz-zzzz-4zzz-8zzz-zzzzzzzzzzzz' }];
    await writeFile(queueFile, JSON.stringify(invalidLeaseToken));
    await assert.rejects(() => queue.list('station_01'), /failed validation/);

    const crossStation = [{ ...malformed[0], queueId: 'queue_01', stationId: 'station_02' }];
    await writeFile(queueFile, JSON.stringify(crossStation));
    await assert.rejects(() => queue.list('station_01'), /failed validation/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('queue rejects cross-station assets and invalid idempotency keys before writing', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([8, 6, 4]));
    await assert.rejects(() => queue.enqueue('station_02', item, 'key_02'), /station does not match/);
    await assert.rejects(() => queue.enqueue(item.stationId, item, ' '), /idempotency key/);
    await assert.rejects(() => queue.enqueue(item.stationId, item, 'x'.repeat(257)), /idempotency key/);
    assert.deepEqual(await queue.list(item.stationId), []);
    assert.deepEqual(await queue.list('station_02'), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('asset store rejects tampered manifest ownership, rights and metadata', async () => {
  const root = await fixture();
  try {
    const bytes = new Uint8Array([5, 4, 3, 2]);
    const item = asset(bytes);
    const store = new FileBroadcastAssetStore(root);
    await store.initialize();
    await store.put(item, bytes);
    assert.equal((await store.getAsset(item.ownerId, item.stationId, item.assetId))?.asset.sha256, item.sha256);
    const manifestPath = path.join(root, 'assets', item.ownerId, item.stationId, `${item.assetId}.json`);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as BroadcastMasterAsset;
    manifest.rights.confirmedBy = 'different_owner';
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(() => store.getAsset(item.ownerId, item.stationId, item.assetId), /manifest failed validation/);
    manifest.rights.confirmedBy = item.ownerId;
    manifest.durationSeconds = 301;
    await writeFile(manifestPath, JSON.stringify(manifest));
    await assert.rejects(() => store.getAsset(item.ownerId, item.stationId, item.assetId), /manifest failed validation/);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('queue recovers an abandoned lock left by a crashed writer', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([2, 4, 6]));
    const lockPath = path.join(root, 'queues', `${item.stationId}.json.lock`);
    await writeFile(lockPath, JSON.stringify({ pid: 99999999, acquiredAt: new Date(0).toISOString() }));
    await utimes(lockPath, new Date(0), new Date(0));
    await queue.enqueue(item.stationId, item, item.idempotencyKey);
    assert.equal((await queue.list(item.stationId)).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('queue never steals a stale-looking lock owned by a live process', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([1, 3, 5]));
    const lockPath = path.join(root, 'queues', `${item.stationId}.json.lock`);
    await writeFile(lockPath, JSON.stringify({ pid: process.pid, acquiredAt: new Date(0).toISOString() }));
    await utimes(lockPath, new Date(0), new Date(0));
    await assert.rejects(() => queue.enqueue(item.stationId, item, item.idempotencyKey), /busy/);
    assert.equal(JSON.parse(await readFile(lockPath, 'utf8')).pid, process.pid);
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('queue preserves distinct concurrent enqueues and grants each item once', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const items = Array.from({ length: 24 }, (_, index) => asset(new Uint8Array([index + 1, 90, 180])));
    await Promise.all(items.map((item) => queue.enqueue(item.stationId, item, item.idempotencyKey)));
    const records = await queue.list('station_01');
    assert.equal(records.length, items.length);
    assert.equal(new Set(records.map((record) => record.assetId)).size, items.length);
    const claims = await Promise.all(items.map(() => queue.claimNext('station_01')));
    const claimed = claims.filter((record): record is NonNullable<typeof record> => record !== null);
    assert.equal(claimed.length, items.length);
    assert.equal(new Set(claimed.map((record) => record.queueId)).size, items.length);
    assert.ok(claimed.every((record) => record.status === 'playing' && record.attempts === 1));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('queue recovers a sufficiently old malformed lock left by a crashed writer', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([7, 4, 1]));
    const lockPath = path.join(root, 'queues', `${item.stationId}.json.lock`);
    await writeFile(lockPath, '{malformed lock metadata');
    await utimes(lockPath, new Date(0), new Date(0));
    await queue.enqueue(item.stationId, item, item.idempotencyKey);
    assert.equal((await queue.list(item.stationId)).length, 1);
    await assert.rejects(() => readFile(lockPath, 'utf8'), { code: 'ENOENT' });
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('expired lease fencing prevents an old worker completing or failing a reclaimed item', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([4, 2, 9]));
    await queue.enqueue(item.stationId, item, item.idempotencyKey);
    const first = await queue.claimNext(item.stationId);
    assert.ok(first?.leaseToken);
    const file = path.join(root, 'queues', `${item.stationId}.json`);
    const records = JSON.parse(await readFile(file, 'utf8')) as Array<{ leaseExpiresAt: string }>;
    records[0].leaseExpiresAt = new Date(0).toISOString();
    await writeFile(file, JSON.stringify(records));
    await assert.rejects(() => queue.complete(item.stationId, first!.queueId, first!.leaseToken!), /lease is no longer owned/);
    await assert.rejects(() => queue.fail(item.stationId, first!.queueId, first!.leaseToken!, 3), /lease is no longer owned/);
    const second = await queue.claimNext(item.stationId);
    assert.ok(second?.leaseToken);
    assert.notEqual(second?.leaseToken, first?.leaseToken);
    await assert.rejects(() => queue.complete(item.stationId, first!.queueId, first!.leaseToken!), /lease is no longer owned/);
    await assert.rejects(() => queue.fail(item.stationId, first!.queueId, first!.leaseToken!, 3), /lease is no longer owned/);
    assert.equal((await queue.list(item.stationId))[0].status, 'playing');
    await queue.complete(item.stationId, second!.queueId, second!.leaseToken!);
    assert.equal((await queue.list(item.stationId))[0].status, 'completed');
  } finally { await rm(root, { recursive: true, force: true }); }
});


test('queue reclaims a legacy playing record that has no lease metadata', async () => {
  const root = await fixture();
  try {
    const queue = new FileBroadcastStationQueue(root);
    await queue.initialize();
    const item = asset(new Uint8Array([8, 3, 1]));
    await queue.enqueue(item.stationId, item, item.idempotencyKey);
    const first = await queue.claimNext(item.stationId);
    assert.ok(first?.leaseToken);
    const file = path.join(root, 'queues', `${item.stationId}.json`);
    const records = JSON.parse(await readFile(file, 'utf8')) as Array<Record<string, unknown>>;
    delete records[0].leaseExpiresAt;
    delete records[0].leaseToken;
    await writeFile(file, JSON.stringify(records));
    const recovered = await queue.claimNext(item.stationId);
    assert.equal(recovered?.queueId, first?.queueId);
    assert.equal(recovered?.status, 'playing');
    assert.equal(recovered?.attempts, 2);
    assert.ok(recovered?.leaseToken);
    assert.notEqual(recovered?.leaseToken, first?.leaseToken);
    await assert.rejects(() => queue.complete(item.stationId, first!.queueId, first!.leaseToken!), /lease is no longer owned/);
    await queue.complete(item.stationId, recovered!.queueId, recovered!.leaseToken!);
  } finally { await rm(root, { recursive: true, force: true }); }
});
