import test from 'node:test';
import assert from 'node:assert/strict';
import { BroadcastPlaybackWorker } from './broadcastPlaybackWorker.ts';
import type { DurableBroadcastQueueRecord } from './broadcastDurableAdapters.ts';
import type { BroadcastMasterAsset } from './broadcastLibraryIngest.ts';

function fixture(options: { missing?: boolean; rejectPcm?: boolean; neverDrains?: boolean; clearThrows?: boolean; failThrows?: boolean; completeThrows?: boolean; wrongQueueStation?: boolean; invalidPcm?: boolean; pcmBytes?: number; missingLease?: boolean; malformedLease?: boolean; expiredLease?: boolean; expireDuringDrain?: boolean; expireDuringDecode?: boolean } = {}) {
  let idle = true;
  let clock = Date.now();
  const leaseExpiry = options.expiredLease ? 0 : clock + 480_000;
  const claimed: DurableBroadcastQueueRecord = {
    queueId: 'queue-0001', stationId: 'wave', assetId: 'asset-0001', ownerId: 'owner-0001',
    idempotencyKey: 'idempotency-0001', status: 'playing', attempts: 1,
    createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
    leaseExpiresAt: new Date(leaseExpiry).toISOString(), leaseToken: options.missingLease ? undefined : options.malformedLease ? 'zzzzzzzz-zzzz-4zzz-8zzz-zzzzzzzzzzzz' : '11111111-1111-4111-8111-111111111111',
  };
  const asset: BroadcastMasterAsset = {
    assetId: 'asset-0001', ownerId: 'owner-0001', stationId: 'wave', trackId: 'track-0001',
    title: 'Test Signal', genre: 'Drum and Bass', format: 'wav', mimeType: 'audio/wav',
    byteLength: 4, durationSeconds: 1, sha256: 'test-hash', idempotencyKey: 'idempotency-0001',
    rights: { status: 'approved', usagePermission: 'broadcast', confirmedBy: 'owner-0001', confirmedAt: new Date(0).toISOString() },
    ingestedAt: new Date(0).toISOString(),
  };
  const calls = { complete: 0, fail: 0, enqueued: 0, decoded: 0, cleared: 0 };
  const worker = new BroadcastPlaybackWorker({
    store: {
      getAsset: async () => options.missing ? null : { asset, bytes: Buffer.from([1, 2, 3, 4]) },
    } as never,
    queue: {
      claimNext: async () => options.wrongQueueStation ? { ...claimed, stationId: 'other-station' } : claimed,
      complete: async (_stationId: string, _queueId: string, _leaseToken: string) => { calls.complete += 1; if (options.completeThrows) throw new Error('queue completion write failed'); },
      fail: async (_stationId: string, _queueId: string, _leaseToken: string, _maxAttempts?: number) => { calls.fail += 1; if (options.failThrows) throw new Error('disk unavailable'); },
    } as never,
    pipeline: {
      enqueueMusicPcm: () => {
        calls.enqueued += 1;
        if (options.rejectPcm) return false;
        idle = false;
        return true;
      },
      isMusicQueueIdle: () => options.neverDrains ? false : idle,
      clearMusicQueue: () => { calls.cleared += 1; if (options.clearThrows) throw new Error('mixer cleanup fault'); idle = true; },
    },
    decode: async () => { calls.decoded += 1; if (options.expireDuringDecode) clock = leaseExpiry + 1; return options.invalidPcm ? Buffer.alloc(options.pcmBytes ?? 3) : Buffer.from([0, 0, 0, 0]); },
    wait: async () => { if (options.expireDuringDrain) clock = leaseExpiry + 1; else clock += 1_000; idle = !options.neverDrains; },
    now: () => clock,
    playbackTimeoutMs: options.neverDrains ? 1_000 : 360_000,
  });
  return { worker, calls };
}

test('playback worker claims, validates, decodes, queues and completes an approved master', async () => {
  const f = fixture();
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'played');
  assert.equal(f.calls.decoded, 1);
  assert.equal(f.calls.enqueued, 1);
  assert.equal(f.calls.complete, 1);
  assert.equal(f.calls.fail, 0);
});

test('playback worker fails missing assets without feeding the station mixer', async () => {
  const f = fixture({ missing: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  assert.equal(f.calls.enqueued, 0);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 1);
});

test('playback worker records a rejected station queue handoff as a retryable failure', async () => {
  const f = fixture({ rejectPcm: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  assert.equal(f.calls.enqueued, 1);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 1);
});


test('playback worker clears queued PCM and schedules retry when station does not drain', async () => {
  const f = fixture({ neverDrains: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  assert.equal(f.calls.enqueued, 1);
  assert.equal(f.calls.cleared, 1);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 1);
});


test('playback worker still schedules durable retry when mixer cleanup throws', async () => {
  const f = fixture({ neverDrains: true, clearThrows: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /station queue cleanup failed: mixer cleanup fault/);
  assert.equal(f.calls.cleared, 1);
  assert.equal(f.calls.fail, 1);
});

test('playback worker reports durable retry persistence failure without throwing out of supervisor', async () => {
  const f = fixture({ missing: true, failThrows: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /durable retry scheduling failed: disk unavailable/);
  assert.equal(f.calls.fail, 1);
});

test('playback worker rejects a queue claim belonging to a different station', async () => {
  const f = fixture({ wrongQueueStation: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  assert.equal(f.calls.decoded, 0);
  assert.equal(f.calls.enqueued, 0);
  assert.equal(f.calls.fail, 1);
});


test('playback worker rejects malformed decoded PCM before station queue handoff', async () => {
  const f = fixture({ invalidPcm: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /not valid bounded stereo PCM/);
  assert.equal(f.calls.decoded, 1);
  assert.equal(f.calls.enqueued, 0);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 1);
});


test('playback worker rejects empty, incomplete-frame and over-limit decoded PCM', async (t) => {
  for (const [label, pcmBytes] of [
    ['empty', 0],
    ['incomplete stereo frame', 6],
    ['over five-minute safety limit', 44_100 * 4 * 300 + 4],
  ] as const) {
    await t.test(label, async () => {
      const f = fixture({ invalidPcm: true, pcmBytes });
      const result = await f.worker.runOnce('wave');
      assert.equal(result.status, 'failed');
      if (result.status === 'failed') assert.match(result.reason, /not valid bounded stereo PCM/);
      assert.equal(f.calls.enqueued, 0);
      assert.equal(f.calls.complete, 0);
      assert.equal(f.calls.fail, 1);
    });
  }
});


test('playback worker clears the station handoff and schedules retry when completion persistence fails', async () => {
  const f = fixture({ completeThrows: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /queue completion write failed/);
  assert.equal(f.calls.complete, 1);
  assert.equal(f.calls.cleared, 1);
  assert.equal(f.calls.fail, 1);
});


test('playback worker refuses a claim without a valid ownership lease before decoding', async () => {
  const f = fixture({ missingLease: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /claim has no valid, unexpired ownership lease/);
  assert.equal(f.calls.decoded, 0);
  assert.equal(f.calls.enqueued, 0);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 0);
});


test('playback worker rejects a malformed lease token before decoding', async () => {
  const f = fixture({ malformedLease: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /claim has no valid, unexpired ownership lease/);
  assert.equal(f.calls.decoded, 0);
  assert.equal(f.calls.enqueued, 0);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 0);
});


test('playback worker rejects an expired lease before reading or decoding the asset', async () => {
  const f = fixture({ expiredLease: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /claim has no valid, unexpired ownership lease/);
  assert.equal(f.calls.decoded, 0);
  assert.equal(f.calls.enqueued, 0);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 0);
});


test('playback worker clears queued audio and refuses completion when its lease expires during playback', async () => {
  const f = fixture({ neverDrains: true, expireDuringDrain: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /ownership lease expired before the audio handoff completed/);
  assert.equal(f.calls.decoded, 1);
  assert.equal(f.calls.enqueued, 1);
  assert.equal(f.calls.cleared, 1);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 1);
});


test('playback worker does not hand decoded audio to the mixer after its lease expires during decoding', async () => {
  const f = fixture({ expireDuringDecode: true });
  const result = await f.worker.runOnce('wave');
  assert.equal(result.status, 'failed');
  if (result.status === 'failed') assert.match(result.reason, /ownership lease expired before the audio handoff completed/);
  assert.equal(f.calls.decoded, 1);
  assert.equal(f.calls.enqueued, 0);
  assert.equal(f.calls.complete, 0);
  assert.equal(f.calls.fail, 1);
});
