import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBroadcastRuntime } from './broadcastRuntime.ts';

function options(dataDirectory: string) {
  return {
    dataDirectory,
    firebase: { projectId: 'aetheris-test-project', fetchCertificates: async () => ({}) },
    authorizeStation: async (actorId: string, stationId: string) =>
      actorId === 'owner-01' && stationId === 'witchhouse',
    pipeline: {
      enqueueMusicPcm: () => true,
      isMusicQueueIdle: () => true,
      clearMusicQueue: () => undefined,
    },
  };
}

test('runtime composes Firebase auth, durable store, queue and per-station playback workers without starting implicitly', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aetheris-runtime-'));
  const runtime = createBroadcastRuntime(options(directory));
  try {
    assert.equal(runtime.supervisor.isRunning(), false);
    await runtime.playbackService.start();
    assert.equal(runtime.playbackService.isRunning(), true);
    await runtime.playbackService.stopAndWait(1_000);
    assert.equal(runtime.playbackService.isRunning(), false);
  } finally {
    runtime.playbackService.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test('runtime refuses a filesystem root as its durable data directory', () => {
  assert.throws(() => createBroadcastRuntime(options(path.parse(process.cwd()).root)), /absolute, non-root/);
});

test('runtime refuses to compose without an explicit Firebase project ID', () => {
  const config = options(path.join(os.tmpdir(), 'aetheris-runtime-invalid'));
  config.firebase.projectId = ' ';
  assert.throws(() => createBroadcastRuntime(config), /Firebase project ID/);
});
