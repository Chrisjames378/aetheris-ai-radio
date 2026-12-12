import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createServer, get as httpGet, type IncomingMessage, type ClientRequest } from 'node:http';
import type { Request, Response } from 'express';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
import { AudioStreamPipeline } from './audioStreamPipeline.ts';

test('decoded music PCM reaches an active WAV listener and the station queue drains', { timeout: 10_000 }, async () => {
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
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
  const pcm = Buffer.alloc(44_100 * 4 / 2);
  for (let offset = 0; offset < pcm.length; offset += 4) {
    pcm.writeInt16LE(18_000, offset);
    pcm.writeInt16LE(-18_000, offset + 2);
  }

  let client: ClientRequest | undefined;
  let streamResponse: IncomingMessage | undefined;
  pipeline.start();
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const responseReady = new Promise<IncomingMessage>((resolve, reject) => {
      client = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
      client.setTimeout(5_000, () => reject(new Error('WAV listener request timed out')));
      client.once('error', reject);
    });
    streamResponse = await responseReady;
    assert.equal(streamResponse.statusCode, 200);
    assert.equal(streamResponse.headers['content-type'], 'audio/wav');
    assert.equal(streamResponse.headers['x-aetheris-station'], 'witchhouse');

    assert.equal(pipeline.enqueueMusicPcm('witchhouse', pcm), true);
    assert.equal(pipeline.isMusicQueueIdle('witchhouse'), false);
    assert.equal(pipeline.enqueueMusicPcm('unknown' as keyof typeof INITIAL_PATCHES, pcm), false);
    assert.equal(pipeline.enqueueMusicPcm('witchhouse', Buffer.from([1, 2, 3])), false);

    const audioReceived = new Promise<number>((resolve, reject) => {
      let received = 0;
      const timer = setTimeout(() => reject(new Error('WAV listener did not receive streaming PCM')), 5_000);
      streamResponse!.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received >= 44 + 4096) {
          clearTimeout(timer);
          resolve(received);
        }
      });
      streamResponse!.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    const receivedBytes = await audioReceived;
    assert.ok(receivedBytes > 44, 'listener should receive audio bytes beyond the WAV header');

    const deadline = Date.now() + 5_000;
    while (
      (!pipeline.isMusicQueueIdle('witchhouse') ||
        pipeline.getTelemetryMap().witchhouse.activeHttpListeners !== 1 ||
        pipeline.getOperationalStatus().scheduler.tickCount < 30) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(pipeline.isMusicQueueIdle('witchhouse'), true, 'music queue should drain after rendering');
    assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
    assert.ok(pipeline.getOperationalStatus().scheduler.tickCount >= 30);
  } finally {
    client?.destroy();
    streamResponse?.destroy();
    pipeline.stop();
    server.closeAllConnections();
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
