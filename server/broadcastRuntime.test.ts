import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createBroadcastRuntime } from './broadcastRuntime.ts';
import { ingestBroadcastMaster } from './broadcastLibraryIngest.ts';

function options(dataDirectory: string) {
  return {
    dataDirectory,
    firebase: { projectId: 'aetheris-test-project', fetchCertificates: async () => ({}) },
    authorizeStation: async (actorId: string, stationId: string) =>
      actorId === 'owner-01' && stationId === 'witchhouse',
    pipeline: {
      enqueueMusicPcm: (_stationId: string, _pcm: Buffer) => true,
      isMusicQueueIdle: () => true,
      clearMusicQueue: () => undefined,
    },
    decode: async () => Buffer.from([1, 2, 3, 4]),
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


test('authenticated ingest dependencies hand a durable master through the playback worker', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aetheris-ingest-playback-'));
  const pcmChunks: Buffer[] = [];
  const config = options(directory);
  config.pipeline.enqueueMusicPcm = (_stationId: string, pcm: Buffer) => { pcmChunks.push(pcm); return true; };
  const runtime = createBroadcastRuntime(config);
  try {
    await runtime.store.initialize();
    await runtime.queue.initialize();
    const wav = Buffer.alloc(16);
    wav.write('RIFF', 0, 'ascii');
    wav.write('WAVE', 8, 'ascii');
    const asset = await ingestBroadcastMaster({
      actorId: 'owner-01', stationId: 'witchhouse', trackId: 'track-01',
      title: 'Night Signal', genre: 'Witch House', status: 'approved',
      usagePermission: 'broadcast', rightsConfirmedBy: 'owner-01',
      durationSeconds: 30, mimeType: 'audio/wav', bytes: wav,
    }, runtime.upload.dependencies);
    assert.equal(asset.ownerId, 'owner-01');
    const worker = runtime.workers.witchhouse;
    assert.ok(worker);
    const result = await worker.runOnce('witchhouse');
    assert.equal(result.status, 'played');
    assert.equal(pcmChunks.length, 1);
    assert.deepEqual(pcmChunks[0], Buffer.from([1, 2, 3, 4]));
    const next = await runtime.queue.claimNext('witchhouse', 5_000, 3);
    assert.equal(next, null, 'successfully played queue record must no longer be claimable');
  } finally {
    await runtime.playbackService.stopAndWait(1_000);
    await rm(directory, { recursive: true, force: true });
  }
});


test('runtime rejects station aliases that have no playback worker', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aetheris-runtime-station-map-'));
  const runtime = createBroadcastRuntime(options(directory));
  try {
    assert.equal(await runtime.upload.dependencies.authorize('owner-01', 'witchhouse'), true);
    assert.equal(await runtime.upload.dependencies.authorize('owner-01', 'station-01'), false);
    assert.equal(await runtime.upload.dependencies.authorize('owner-01', 'drum-and-bass'), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
