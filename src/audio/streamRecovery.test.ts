import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getDroppedRenderBlockCount,
  getStreamReconnectDelayMs,
  MAX_STREAM_RECONNECT_ATTEMPTS,
} from './streamRecovery.ts';

test('stream reconnect backoff is exponential and bounded by retry budget', () => {
  assert.deepEqual(
    Array.from({ length: MAX_STREAM_RECONNECT_ATTEMPTS }, (_, index) => getStreamReconnectDelayMs(index + 1)),
    [1000, 2000, 4000, 8000, 16000]
  );
  assert.equal(getStreamReconnectDelayMs(MAX_STREAM_RECONNECT_ATTEMPTS + 1), null);
  assert.equal(getStreamReconnectDelayMs(0), null);
  assert.equal(getStreamReconnectDelayMs(1.5), null);
});

test('render recovery only drops audio beyond the bounded catch-up window', () => {
  assert.equal(getDroppedRenderBlockCount(160, 0, 40), 0);
  assert.equal(getDroppedRenderBlockCount(201, 0, 40), 6);
  assert.equal(getDroppedRenderBlockCount(200, 0, 0), 0);
  assert.equal(getDroppedRenderBlockCount(Number.NaN, 0, 40), 0);
});
