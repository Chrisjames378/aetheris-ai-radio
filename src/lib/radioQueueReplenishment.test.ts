import assert from 'node:assert/strict';
import test from 'node:test';
import { selectBroadcastQueueTracks } from './radioQueueReplenishment.ts';

function track(overrides: Record<string, unknown> = {}) {
  return {
    id: 'track-1', title: 'Test master', genre: 'Drum and Bass', kind: 'master' as const,
    status: 'approved' as const, usagePermission: 'broadcast' as const,
    audioBlob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/mpeg' }),
    durationSeconds: 180,
    ...overrides,
  };
}

test('broadcast queue selects approved masters with explicit broadcast rights', () => {
  const queue = selectBroadcastQueueTracks([
    track(),
    track({ id: 'unknown-rights', usagePermission: 'unknown' }),
    track({ id: 'personal', usagePermission: 'personal_only' }),
    track({ id: 'draft', status: 'draft' }),
    track({ id: 'stem', kind: 'stem' }),
  ] as never[]);
  assert.deepEqual(queue.map((item) => item.id), ['track-1']);
});

test('broadcast queue supports genre filters, exclusions, and bounded size', () => {
  const queue = selectBroadcastQueueTracks([
    track(),
    track({ id: 'track-2' }),
    track({ id: 'chill', genre: 'Chill' }),
  ] as never[], { genre: 'drum and bass', excludeTrackIds: ['track-1'], maxTracks: 1 });
  assert.deepEqual(queue.map((item) => item.id), ['track-2']);
  assert.throws(() => selectBroadcastQueueTracks([], { maxTracks: 9 }));
});

test('broadcast queue rejects empty, oversized, and invalid-duration assets', () => {
  const queue = selectBroadcastQueueTracks([
    track({ id: 'empty', audioBlob: new Blob([]) }),
    track({ id: 'long', durationSeconds: 301 }),
    track({ id: 'invalid', durationSeconds: Number.NaN }),
  ] as never[]);
  assert.deepEqual(queue, []);
});

test('broadcast queue removes duplicate track IDs and never returns more than eight', () => {
  const candidates = Array.from({ length: 12 }, (_, index) => track({ id: `id-${index}` }));
  candidates.push(track({ id: 'id-0' }));
  const queue = selectBroadcastQueueTracks(candidates as never[]);
  assert.equal(queue.length, 8);
  assert.equal(new Set(queue.map((item) => item.id)).size, 8);
});


test('replenisher excludes recently played and currently queued tracks', async () => {
  const { BroadcastQueueReplenisher } = await import('./radioQueueReplenishment.ts');
  const library = [
    track({ id: 'played' }), track({ id: 'queued' }), track({ id: 'next' }),
  ];
  const replenisher = new BroadcastQueueReplenisher({
    recentHistoryLimit: 4,
    loadTracks: async () => library as never[],
  });
  replenisher.recordPlayed('played');
  const batch = await replenisher.replenish(['queued']);
  assert.deepEqual(batch.tracks.map((item) => item.id), ['next']);
  assert.equal(batch.exhausted, false);
  assert.equal(batch.excludedRecentTrackCount, 1);
});

test('replenisher coalesces concurrent library reads and reports exhaustion without looping', async () => {
  const { BroadcastQueueReplenisher } = await import('./radioQueueReplenishment.ts');
  let reads = 0;
  const replenisher = new BroadcastQueueReplenisher({
    loadTracks: async () => {
      reads += 1;
      await Promise.resolve();
      return [track({ id: 'only' })] as never[];
    },
  });
  replenisher.recordPlayed('only');
  const [first, second] = await Promise.all([replenisher.replenish(), replenisher.replenish()]);
  assert.equal(reads, 1);
  assert.deepEqual(first.tracks, []);
  assert.equal(first.exhausted, true);
  assert.equal(second.exhausted, true);
});

test('replenisher bounds history and can explicitly reset it', async () => {
  const { BroadcastQueueReplenisher } = await import('./radioQueueReplenishment.ts');
  const replenisher = new BroadcastQueueReplenisher({ recentHistoryLimit: 2, loadTracks: async () => [] as never[] });
  replenisher.recordPlayed('one');
  replenisher.recordPlayed('two');
  replenisher.recordPlayed('three');
  assert.deepEqual(replenisher.getRecentTrackIds(), ['two', 'three']);
  replenisher.resetHistory();
  assert.deepEqual(replenisher.getRecentTrackIds(), []);
});


test('zero-length history disables repeat exclusion as configured', async () => {
  const { BroadcastQueueReplenisher } = await import('./radioQueueReplenishment.ts');
  const replenisher = new BroadcastQueueReplenisher({
    recentHistoryLimit: 0,
    loadTracks: async () => [track({ id: 'played' })] as never[],
  });
  replenisher.recordPlayed('played');
  assert.deepEqual(replenisher.getRecentTrackIds(), []);
  const batch = await replenisher.replenish();
  assert.deepEqual(batch.tracks.map((item) => item.id), ['played']);
});
