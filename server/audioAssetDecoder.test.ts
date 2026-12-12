import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioDecodeError,
  MAX_DECODED_PCM_BYTES,
  MAX_DECODE_INPUT_BYTES,
  buildAudioDecodeArgs,
  decodeBroadcastAudio,
} from './audioAssetDecoder.ts';

test('decoder uses a fixed FFmpeg command with no shell or user-controlled paths', () => {
  for (const format of ['wav', 'mp3', 'ogg'] as const) {
    const args = buildAudioDecodeArgs(format);
    assert.ok(args.includes(format));
    assert.ok(args.includes('pipe:0'));
    assert.ok(args.includes('pipe:1'));
    assert.ok(args.includes('-t'));
    assert.ok(args.includes('300'));
    assert.ok(!args.some((value) => value.includes(';') || value.includes('&&')));
  }
  assert.equal(MAX_DECODE_INPUT_BYTES, 25 * 1024 * 1024);
  assert.equal(MAX_DECODED_PCM_BYTES, 44_100 * 2 * 2 * 300);
});

test('decoder rejects invalid input before starting FFmpeg', async () => {
  let spawned = false;
  const spawnProcess = (() => { spawned = true; throw new Error('must not spawn'); }) as never;
  await assert.rejects(
    () => decodeBroadcastAudio(new Uint8Array(2), 'wav', { spawnProcess }),
    (error: unknown) => error instanceof AudioDecodeError && error.code === 'INVALID_INPUT',
  );
  await assert.rejects(
    () => decodeBroadcastAudio(new Uint8Array(MAX_DECODE_INPUT_BYTES + 1), 'wav', { spawnProcess }),
    (error: unknown) => error instanceof AudioDecodeError && error.code === 'INVALID_INPUT',
  );
  assert.equal(spawned, false);
});

test('decoder rejects unreasonable timeout budgets', async () => {
  await assert.rejects(
    () => decodeBroadcastAudio(new Uint8Array([1, 2, 3, 4]), 'mp3', { timeoutMs: 999 }),
    (error: unknown) => error instanceof AudioDecodeError && error.code === 'INVALID_INPUT',
  );
});
