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
