import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import express from 'express';
import { createServer, get as httpGet, type ClientRequest, type IncomingMessage } from 'node:http';
import type { Request, Response } from 'express';
import { AudioStreamPipeline } from './audioStreamPipeline.ts';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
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


test('durable ingest queue and playback worker deliver real PCM to an HTTP listener', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aetheris-durable-listener-'));
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const config = { ...options(directory), pipeline: pipeline as unknown as ReturnType<typeof options>['pipeline'] };
  const pcm = Buffer.alloc(44_100 * 4 / 2);
  for (let offset = 0; offset < pcm.length; offset += 4) {
    pcm.writeInt16LE(14_000, offset);
    pcm.writeInt16LE(-14_000, offset + 2);
  }
  config.decode = async () => pcm;
  const runtime = createBroadcastRuntime(config);
  const app = express();
  app.get('/stream', (req, res) => pipeline.attachHttpStream(
    'witchhouse', req as unknown as Request, res as unknown as Response,
    'wav', 'Durable Queue Test', 'WitchHouse',
  ));
  const server = createServer(app);
  let request: ClientRequest | undefined;
  let response: IncomingMessage | undefined;

  try {
    await runtime.store.initialize();
    await runtime.queue.initialize();
    const wav = Buffer.alloc(16);
    wav.write('RIFF', 0, 'ascii');
    wav.write('WAVE', 8, 'ascii');
    await ingestBroadcastMaster({
      actorId: 'owner-01', stationId: 'witchhouse', trackId: 'durable-track-01',
      title: 'Durable Listener Signal', genre: 'Witch House', status: 'approved',
      usagePermission: 'broadcast', rightsConfirmedBy: 'owner-01',
      durationSeconds: 1, mimeType: 'audio/wav', bytes: wav,
    }, runtime.upload.dependencies);

    pipeline.start();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      request = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
      request.setTimeout(5_000, () => reject(new Error('Durable listener request timed out')));
      request.once('error', reject);
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'audio/wav');

    const received = new Promise<number>((resolve, reject) => {
      let bytes = 0;
      const timer = setTimeout(() => reject(new Error('Durable playback produced no listener audio')), 8_000);
      response!.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes >= 44 + 4096) {
          clearTimeout(timer);
          resolve(bytes);
        }
      });
      response!.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

    const worker = runtime.workers.witchhouse;
    assert.ok(worker);
    const result = await worker.runOnce('witchhouse');
    assert.equal(result.status, 'played');
    assert.ok(await received > 44, 'listener must receive PCM beyond the WAV header');
    assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
    assert.equal(await runtime.queue.claimNext('witchhouse', 5_000, 3), null);
  } finally {
    request?.destroy();
    response?.destroy();
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.playbackService.stopAndWait(1_000);
    await rm(directory, { recursive: true, force: true });
  }
});


const ffmpegAvailableForRuntimeTests = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

test('real FFmpeg decode carries a durable approved master through worker to live WAV listener', {
  skip: !ffmpegAvailableForRuntimeTests,
  timeout: 20_000,
}, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aetheris-real-decoder-runtime-'));
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const { decode: _fixtureDecoder, ...runtimeOptions } = options(directory);
  const config = { ...runtimeOptions, pipeline: pipeline as unknown as ReturnType<typeof options>['pipeline'] };
  const runtime = createBroadcastRuntime(config);
  const encoded = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '1', '-ac', '2', '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 });
  assert.equal(encoded.status, 0, encoded.stderr.toString());
  const app = express();
  app.get('/stream', (req, res) => pipeline.attachHttpStream(
    'witchhouse', req as unknown as Request, res as unknown as Response,
    'wav', 'Real Decoder Runtime', 'WitchHouse',
  ));
  const server = createServer(app);
  let request: ClientRequest | undefined;
  let response: IncomingMessage | undefined;

  try {
    await runtime.store.initialize();
    await runtime.queue.initialize();
    await ingestBroadcastMaster({
      actorId: 'owner-01', stationId: 'witchhouse', trackId: 'ffmpeg-track-01',
      title: 'Real FFmpeg Test Signal', genre: 'Witch House', status: 'approved',
      usagePermission: 'broadcast', rightsConfirmedBy: 'owner-01',
      durationSeconds: 1, mimeType: 'audio/wav', bytes: encoded.stdout,
    }, runtime.upload.dependencies);

    pipeline.start();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      request = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
      request.setTimeout(5_000, () => reject(new Error('Real decoder listener timed out')));
      request.once('error', reject);
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'audio/wav');

    const received = new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let bytes = 0;
      const timer = setTimeout(() => reject(new Error('Real decoded PCM did not reach the listener')), 10_000);
      response!.on('data', (chunk: Buffer) => {
        chunks.push(Buffer.from(chunk));
        bytes += chunk.length;
        if (bytes >= 44 + 16_384) {
          clearTimeout(timer);
          resolve(Buffer.concat(chunks));
        }
      });
      response!.once('error', (error) => { clearTimeout(timer); reject(error); });
    });

    const worker = runtime.workers.witchhouse;
    assert.ok(worker);
    const result = await worker.runOnce('witchhouse');
    assert.equal(result.status, 'played');
    const output = await received;
    let peak = 0;
    for (let offset = 44; offset + 1 < output.length; offset += 2) {
      peak = Math.max(peak, Math.abs(output.readInt16LE(offset)));
    }
    assert.ok(peak > 100, 'listener must receive non-silent PCM produced by the real decoder');
    assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
    assert.equal(await runtime.queue.claimNext('witchhouse', 5_000, 3), null);
  } finally {
    request?.destroy();
    response?.destroy();
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await runtime.playbackService.stopAndWait(1_000);
    await rm(directory, { recursive: true, force: true });
  }
});


test('health endpoint reports durable uploaded-track playback only when its service is injected', async () => {
  const previousVercel = process.env.VERCEL;
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.VERCEL = '1';
  process.env.NODE_ENV = 'production';

  try {
    const { createApp } = await import('../server.ts');

    const readHealth = async (broadcastPlayback?: { start: () => Promise<void>; stopAndWait: (timeoutMs?: number) => Promise<boolean> }) => {
      const app = await createApp({ withWebSocket: false, broadcastPlayback });
      const server = createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      try {
        const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);
        assert.equal(response.status, 200);
        return await response.json() as {
          durableBroadcastPlayback: boolean;
          broadcastPlaybackMode: string;
        };
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    };

    const unconfigured = await readHealth();
    assert.equal(unconfigured.durableBroadcastPlayback, false);
    assert.equal(unconfigured.broadcastPlaybackMode, 'not-configured');

    const configured = await readHealth({
      start: async () => undefined,
      stopAndWait: async () => true,
    });
    assert.equal(configured.durableBroadcastPlayback, true);
    assert.equal(configured.broadcastPlaybackMode, 'enabled');
  } finally {
    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
