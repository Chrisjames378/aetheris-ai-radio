import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import type { Request, Response } from 'express';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
import { AudioStreamPipeline } from './audioStreamPipeline.ts';

test('decoded music PCM reaches an active WAV listener and the station queue drains', async () => {
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const server = createServer((req, res) => {
    pipeline.attachHttpStream(
      'witchhouse',
      req as unknown as Request,
      res as unknown as Response,
      'wav',
      'Nocturne Veil',
      'WitchHouse',
    );
  });
  const pcm = Buffer.alloc(44_100 * 4 / 2);
  for (let offset = 0; offset < pcm.length; offset += 4) {
    pcm.writeInt16LE(18_000, offset);
    pcm.writeInt16LE(-18_000, offset + 2);
  }

  pipeline.start();
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const controller = new AbortController();
    const response = await fetch(`http://127.0.0.1:${address.port}/stream`, { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'audio/wav');
    assert.equal(response.headers.get('x-aetheris-station'), 'witchhouse');
    assert.ok(response.body);

    const reader = response.body.getReader();
    const firstChunk = await reader.read();
    assert.equal(firstChunk.done, false);
    assert.ok(firstChunk.value && firstChunk.value.length >= 44, 'listener should receive the streaming WAV header');

    assert.equal(pipeline.enqueueMusicPcm('witchhouse', pcm), true);
    assert.equal(pipeline.isMusicQueueIdle('witchhouse'), false);
    assert.equal(pipeline.enqueueMusicPcm('unknown' as keyof typeof INITIAL_PATCHES, pcm), false);
    assert.equal(pipeline.enqueueMusicPcm('witchhouse', Buffer.from([1, 2, 3])), false);

    const deadline = Date.now() + 4_000;
    while (
      (!pipeline.isMusicQueueIdle('witchhouse') ||
        pipeline.getTelemetryMap().witchhouse.activeHttpListeners !== 1 ||
        pipeline.getOperationalStatus().scheduler.tickCount < 30) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(pipeline.isMusicQueueIdle('witchhouse'), true, 'music queue should drain after rendering');
    const telemetry = pipeline.getTelemetryMap().witchhouse;
    assert.equal(telemetry.activeHttpListeners, 1);
    assert.ok(pipeline.getOperationalStatus().scheduler.tickCount >= 30);
    assert.ok(Number.isFinite(telemetry.rmsDb));
    assert.ok(Number.isFinite(telemetry.peakDb));

    const audioChunk = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('WAV listener did not receive audio data')), 1_000)),
    ]);
    assert.equal(audioChunk.done, false);
    assert.ok(audioChunk.value && audioChunk.value.length > 0, 'listener should receive PCM stream data');
    await reader.cancel();
    controller.abort();
  } finally {
    pipeline.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('station mixer enforces its bounded music queue capacity', () => {
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const oversized = Buffer.alloc(44_100 * 4 * 301);
  assert.equal(pipeline.enqueueMusicPcm('witchhouse', oversized), false);
  assert.equal(pipeline.isMusicQueueIdle('witchhouse'), true);
  pipeline.stop();
});
