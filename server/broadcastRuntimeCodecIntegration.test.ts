import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { createServer, get as httpGet, type IncomingMessage, type ClientRequest } from 'node:http';
import express, { type Request, type Response } from 'express';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
import { AudioStreamPipeline } from './audioStreamPipeline.ts';
import { createBroadcastRuntime } from './broadcastRuntime.ts';
import { ingestBroadcastMaster } from './broadcastLibraryIngest.ts';

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

test('approved library master reaches simultaneous MP3 and OGG listeners through the runtime', {
  skip: !ffmpegAvailable,
  timeout: 35_000,
}, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'aetheris-runtime-codecs-'));
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const runtime = createBroadcastRuntime({
    dataDirectory: directory,
    firebase: { projectId: 'aetheris-codec-integration-test', fetchCertificates: async () => ({}) },
    authorizeStation: async (actorId, stationId) => actorId === 'owner-codec' && stationId === 'witchhouse',
    pipeline,
  });
  const app = express();
  app.get('/stream/:format', (req, res) => {
    const format = req.params.format === 'ogg' ? 'ogg' : 'mp3';
    pipeline.attachHttpStream(
      'witchhouse',
      req as unknown as Request,
      res as unknown as Response,
      format,
      'Nocturne Veil',
      'WitchHouse',
    );
  });
  const server = createServer(app);
  const clients: ClientRequest[] = [];
  const responses: IncomingMessage[] = [];
  const byteCounts = new Map<'mp3' | 'ogg', number>([['mp3', 0], ['ogg', 0]]);
  pipeline.start();

  const connect = async (format: 'mp3' | 'ogg') => {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const request = httpGet(
        { host: '127.0.0.1', port: address.port, path: `/stream/${format}` },
        resolve,
      );
      clients.push(request);
      request.setTimeout(8_000, () => reject(new Error(`${format} listener connection timed out`)));
      request.once('error', reject);
    });
    responses.push(response);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], format === 'mp3' ? 'audio/mpeg' : 'audio/ogg');
    response.on('data', (chunk: Buffer) => {
      byteCounts.set(format, (byteCounts.get(format) ?? 0) + chunk.length);
    });
    return response;
  };

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    await runtime.store.initialize();
    await runtime.queue.initialize();
    const [mp3, ogg] = await Promise.all([connect('mp3'), connect('ogg')]);
    assert.equal(mp3.headers['icy-br'], '192');
    assert.equal(ogg.headers['icy-br'], '128');

    const fixture = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100',
      '-t', '4', '-ac', '2', '-ar', '44100',
      '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
    ], { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 });
    assert.equal(fixture.status, 0, fixture.stderr.toString());
    assert.ok(fixture.stdout.length > 44);

    const baseline = {
      mp3: byteCounts.get('mp3') ?? 0,
      ogg: byteCounts.get('ogg') ?? 0,
    };
    await ingestBroadcastMaster({
      actorId: 'owner-codec',
      stationId: 'witchhouse',
      trackId: 'track-codec-01',
      title: 'Codec Runtime Integration Tone',
      genre: 'Witch House',
      status: 'approved',
      usagePermission: 'broadcast',
      rightsConfirmedBy: 'owner-codec',
      durationSeconds: 4,
      mimeType: 'audio/wav',
      bytes: fixture.stdout,
    }, runtime.upload.dependencies);

    const worker = runtime.workers.witchhouse;
    assert.ok(worker);
    const result = await worker.runOnce('witchhouse');
    assert.equal(result.status, 'played');
    if (result.status === 'played') {
      assert.ok(result.decodedBytes > 300_000, 'FFmpeg should decode the stored master into PCM');
    }

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const mp3Bytes = (byteCounts.get('mp3') ?? 0) - baseline.mp3;
      const oggBytes = (byteCounts.get('ogg') ?? 0) - baseline.ogg;
      if (mp3Bytes >= 4_000 && oggBytes >= 2_000) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const mp3Delta = (byteCounts.get('mp3') ?? 0) - baseline.mp3;
    const oggDelta = (byteCounts.get('ogg') ?? 0) - baseline.ogg;
    assert.ok(mp3Delta >= 4_000, `MP3 listener should receive the library playback; got ${mp3Delta} bytes`);
    assert.ok(oggDelta >= 2_000, `OGG listener should receive the library playback; got ${oggDelta} bytes`);
    assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 2);
    assert.equal(pipeline.getTelemetryMap().witchhouse.mp3EncoderActive, true);
    assert.equal(pipeline.getTelemetryMap().witchhouse.oggEncoderActive, true);
  } finally {
    for (const client of clients) client.destroy();
    for (const response of responses) response.destroy();
    await runtime.playbackService.stopAndWait(2_000);
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
