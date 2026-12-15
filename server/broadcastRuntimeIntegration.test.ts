import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { createServer, type IncomingMessage, type ClientRequest } from 'node:http';
import { get as httpGet } from 'node:http';
import express, { type Request, type Response } from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
import { AudioStreamPipeline } from './audioStreamPipeline.ts';
import { createBroadcastRuntime } from './broadcastRuntime.ts';
import { ingestBroadcastMaster } from './broadcastLibraryIngest.ts';

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

async function waitFor(predicate: () => boolean, message: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(predicate(), message);
}

test('approved library master decodes, traverses the station mixer and reaches a connected WAV listener', {
  skip: !ffmpegAvailable,
  timeout: 25_000,
}, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aetheris-runtime-listener-'));
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const runtime = createBroadcastRuntime({
    dataDirectory: directory,
    firebase: { projectId: 'aetheris-integration-test', fetchCertificates: async () => ({}) },
    authorizeStation: async (actorId, stationId) => actorId === 'owner-01' && stationId === 'witchhouse',
    pipeline,
  });
  const app = express();
  app.get('/stream', (req, res) => {
    pipeline.attachHttpStream(
      'witchhouse',
      req as unknown as Request,
      res as unknown as Response,
      'wav',
      'Nocturne Veil',
      'WitchHouse',
    );
  });
  const server = createServer(app);
  let request: ClientRequest | undefined;
  let response: IncomingMessage | undefined;
  let receivedBytes = 0;
  pipeline.start();

  try {
    const fixture = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '2', '-ac', '2', '-ar', '44100',
      '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
    ], { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 });
    assert.equal(fixture.status, 0, fixture.stderr.toString());
    assert.ok(fixture.stdout.length > 44, 'generated WAV fixture must contain audio data');

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      request = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
      request.setTimeout(5_000, () => reject(new Error('WAV listener connection timed out')));
      request.once('error', reject);
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'audio/wav');
    response.on('data', (chunk: Buffer) => { receivedBytes += chunk.length; });
    await runtime.store.initialize();
    await runtime.queue.initialize();
    await waitFor(() => receivedBytes >= 44 + 8_192, 'listener should receive initial station audio');
    const baselineBytes = receivedBytes;

    await ingestBroadcastMaster({
      actorId: 'owner-01',
      stationId: 'witchhouse',
      trackId: 'track-01',
      title: 'Library-to-Live Integration Tone',
      genre: 'Witch House',
      status: 'approved',
      usagePermission: 'broadcast',
      rightsConfirmedBy: 'owner-01',
      durationSeconds: 2,
      mimeType: 'audio/wav',
      bytes: fixture.stdout,
    }, runtime.upload.dependencies);

    const worker = runtime.workers.witchhouse;
    assert.ok(worker, 'witchhouse playback worker should be composed');
    const result = await worker.runOnce('witchhouse');
    assert.equal(result.status, 'played');
    if (result.status === 'played') {
      assert.ok(result.decodedBytes > 100_000, 'real FFmpeg decoder should produce the expected PCM payload');
    }
    await waitFor(
      () => receivedBytes - baselineBytes >= 32_768,
      'connected listener should continue receiving mixed audio while the approved library master plays',
    );
    assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
  } finally {
    request?.destroy();
    response?.destroy();
    await runtime.playbackService.stopAndWait(2_000);
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
