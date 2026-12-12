import assert from 'node:assert/strict';
import test from 'node:test';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
import { AudioStreamPipeline } from './audioStreamPipeline.ts';

test('decoded music PCM is consumed by the station mixer and the queue drains', async () => {
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const pcm = Buffer.alloc(44_100 * 4 / 2);
  for (let offset = 0; offset < pcm.length; offset += 4) {
    pcm.writeInt16LE(18_000, offset);
    pcm.writeInt16LE(-18_000, offset + 2);
  }

  assert.equal(pipeline.isMusicQueueIdle('witchhouse'), true);
  assert.equal(pipeline.enqueueMusicPcm('witchhouse', pcm), true);
  assert.equal(pipeline.isMusicQueueIdle('witchhouse'), false);
  assert.equal(pipeline.enqueueMusicPcm('unknown' as keyof typeof INITIAL_PATCHES, pcm), false);
  assert.equal(pipeline.enqueueMusicPcm('witchhouse', Buffer.from([1, 2, 3])), false);

  pipeline.start();
  try {
    const deadline = Date.now() + 4_000;
    while (!pipeline.isMusicQueueIdle('witchhouse') && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(pipeline.isMusicQueueIdle('witchhouse'), true, 'music queue should drain after the PCM is rendered');
    const telemetry = pipeline.getTelemetryMap().witchhouse;
    assert.ok(telemetry.totalSecondsRendered >= 1, 'station should have rendered stream audio');
    assert.ok(Number.isFinite(telemetry.rmsDb));
    assert.ok(Number.isFinite(telemetry.peakDb));
  } finally {
    pipeline.stop();
  }
});

test('station mixer enforces its bounded music queue capacity', () => {
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const oversized = Buffer.alloc(44_100 * 4 * 301);
  assert.equal(pipeline.enqueueMusicPcm('witchhouse', oversized), false);
  assert.equal(pipeline.isMusicQueueIdle('witchhouse'), true);
  pipeline.stop();
});
