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


test('decoder streams bounded PCM output and resolves only after FFmpeg exits successfully', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const spawnProcess = (() => {
    const child = new EventEmitter() as import('node:events').EventEmitter & {
      stdin: InstanceType<typeof PassThrough>;
      stdout: InstanceType<typeof PassThrough>;
      stderr: InstanceType<typeof PassThrough>;
      killed: boolean;
      kill: () => boolean;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; return true; };
    child.stdin.once('finish', () => {
      child.stdout.write(Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]));
      child.stdout.end();
      child.stderr.end();
      queueMicrotask(() => child.emit('close', 0));
    });
    return child;
  }) as never;

  const decoded = await decodeBroadcastAudio(new Uint8Array([82, 73, 70, 70]), 'wav', {
    spawnProcess,
    timeoutMs: 1_000,
  });
  assert.deepEqual(decoded, Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]));
});

test('decoder rejects a non-zero FFmpeg exit and kills timed-out processes', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const makeChild = () => {
    const child = new EventEmitter() as import('node:events').EventEmitter & {
      stdin: InstanceType<typeof PassThrough>;
      stdout: InstanceType<typeof PassThrough>;
      stderr: InstanceType<typeof PassThrough>;
      killed: boolean;
      kill: () => boolean;
    };
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = () => { child.killed = true; return true; };
    return child;
  };

  const failing = makeChild();
  const failedSpawn = (() => {
    failing.stdin.once('finish', () => queueMicrotask(() => failing.emit('close', 1)));
    return failing;
  }) as never;
  await assert.rejects(
    () => decodeBroadcastAudio(new Uint8Array([1, 2, 3, 4]), 'mp3', {
      spawnProcess: failedSpawn,
      timeoutMs: 1_000,
    }),
    (error: unknown) => error instanceof AudioDecodeError && error.code === 'DECODE_FAILED',
  );

  const stalled = makeChild();
  const stalledSpawn = (() => stalled) as never;
  await assert.rejects(
    () => decodeBroadcastAudio(new Uint8Array([1, 2, 3, 4]), 'ogg', {
      spawnProcess: stalledSpawn,
      timeoutMs: 1_000,
    }),
    (error: unknown) => error instanceof AudioDecodeError && error.code === 'DECODE_TIMEOUT',
  );
  assert.equal(stalled.killed, true);
});


test('decoder terminates FFmpeg when decoded PCM exceeds the hard output budget', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const child = new EventEmitter() as import('node:events').EventEmitter & {
    stdin: InstanceType<typeof PassThrough>;
    stdout: InstanceType<typeof PassThrough>;
    stderr: InstanceType<typeof PassThrough>;
    killed: boolean;
    kill: () => boolean;
  };
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = () => { child.killed = true; return true; };
  child.stdin.once('finish', () => {
    child.stdout.write(Buffer.alloc(MAX_DECODED_PCM_BYTES + 4));
  });
  await assert.rejects(
    () => decodeBroadcastAudio(new Uint8Array([1, 2, 3, 4]), 'wav', {
      spawnProcess: (() => child) as never,
      timeoutMs: 1_000,
    }),
    (error: unknown) => error instanceof AudioDecodeError && error.code === 'OUTPUT_LIMIT',
  );
  assert.equal(child.killed, true);
});
