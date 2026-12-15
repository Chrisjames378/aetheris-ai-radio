import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import test from 'node:test';
import express from 'express';
import { createServer, get as httpGet, type IncomingMessage, type ClientRequest } from 'node:http';
import type { Request, Response } from 'express';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
import { AudioStreamPipeline } from './audioStreamPipeline.ts';
import { decodeBroadcastAudio } from './audioAssetDecoder.ts';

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


test('stored approved master flows through playback worker into a live WAV listener', { timeout: 15_000 }, async () => {
  const { BroadcastPlaybackWorker } = await import('./broadcastPlaybackWorker.ts');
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
  const sourceBytes = Buffer.from([1, 2, 3, 4]);
  const pcm = Buffer.alloc(44_100 * 4 / 2);
  for (let offset = 0; offset < pcm.length; offset += 4) {
    pcm.writeInt16LE(16_000, offset);
    pcm.writeInt16LE(-16_000, offset + 2);
  }
  const asset = {
    assetId: 'asset-e2e-0001',
    ownerId: 'owner-e2e-0001',
    stationId: 'witchhouse',
    trackId: 'track-e2e-0001',
    title: 'Verified Broadcast Master',
    genre: 'WitchHouse',
    format: 'wav' as const,
    mimeType: 'audio/wav',
    byteLength: sourceBytes.byteLength,
    durationSeconds: 1,
    sha256: 'fixture-hash',
    idempotencyKey: 'fixture-idempotency',
    rights: {
      status: 'approved' as const,
      usagePermission: 'broadcast' as const,
      confirmedBy: 'owner-e2e-0001',
      confirmedAt: new Date(0).toISOString(),
    },
    ingestedAt: new Date(0).toISOString(),
  };
  const queueRecord = {
    queueId: 'queue-e2e-0001',
    stationId: 'witchhouse',
    assetId: asset.assetId,
    ownerId: asset.ownerId,
    idempotencyKey: asset.idempotencyKey,
    status: 'playing' as const,
    attempts: 1,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    leaseExpiresAt: new Date(Date.now() + 480_000).toISOString(),
    leaseToken: '123e4567-e89b-42d3-a456-426614174000',
  };
  let completed = 0;
  let failed = 0;
  let decoded = 0;
  const worker = new BroadcastPlaybackWorker({
    store: {
      getAsset: async (ownerId: string, stationId: string, assetId: string) => {
        assert.equal(ownerId, asset.ownerId);
        assert.equal(stationId, asset.stationId);
        assert.equal(assetId, asset.assetId);
        return { asset, bytes: sourceBytes };
      },
    } as never,
    queue: {
      claimNext: async () => queueRecord,
      complete: async () => { completed += 1; },
      fail: async () => { failed += 1; },
    } as never,
    pipeline,
    decode: async (bytes, format) => {
      assert.deepEqual(Buffer.from(bytes), sourceBytes);
      assert.equal(format, 'wav');
      decoded += 1;
      return pcm;
    },
  });

  let client: ClientRequest | undefined;
  let streamResponse: IncomingMessage | undefined;
  pipeline.start();
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const responseReady = new Promise<IncomingMessage>((resolve, reject) => {
      client = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
      client.setTimeout(5_000, () => reject(new Error('End-to-end WAV listener timed out')));
      client.once('error', reject);
    });
    streamResponse = await responseReady;
    assert.equal(streamResponse.statusCode, 200);
    assert.equal(streamResponse.headers['content-type'], 'audio/wav');

    const audioReceived = new Promise<number>((resolve, reject) => {
      let received = 0;
      const timer = setTimeout(() => reject(new Error('Playback worker audio did not reach the listener')), 8_000);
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

    const result = await worker.runOnce('witchhouse');
    assert.equal(result.status, 'played');
    assert.equal(decoded, 1);
    assert.equal(completed, 1);
    assert.equal(failed, 0);
    assert.ok(await audioReceived > 44, 'listener must receive audio beyond the WAV header');
    assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
  } finally {
    client?.destroy();
    streamResponse?.destroy();
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});


test('WAV listener can disconnect and reconnect to the running station', { timeout: 15_000 }, async () => {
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
  let firstRequest: ClientRequest | undefined;
  let firstResponse: IncomingMessage | undefined;
  let secondRequest: ClientRequest | undefined;
  let secondResponse: IncomingMessage | undefined;
  pipeline.start();

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');

    const firstReady = new Promise<IncomingMessage>((resolve, reject) => {
      firstRequest = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
      firstRequest.setTimeout(5_000, () => reject(new Error('Initial listener timed out')));
      firstRequest.once('error', reject);
    });
    firstResponse = await firstReady;
    assert.equal(firstResponse.statusCode, 200);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Initial listener received no audio')), 5_000);
      let bytes = 0;
      firstResponse!.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes >= 44 + 2048) {
          clearTimeout(timer);
          resolve();
        }
      });
      firstResponse!.once('error', reject);
    });

    firstRequest?.destroy();
    firstResponse.destroy();
    const closeDeadline = Date.now() + 2_000;
    while (pipeline.getTelemetryMap().witchhouse.activeHttpListeners !== 0 && Date.now() < closeDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 0);

    const secondReady = new Promise<IncomingMessage>((resolve, reject) => {
      secondRequest = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
      secondRequest.setTimeout(5_000, () => reject(new Error('Reconnected listener timed out')));
      secondRequest.once('error', reject);
    });
    secondResponse = await secondReady;
    assert.equal(secondResponse.statusCode, 200);
    assert.equal(secondResponse.headers['content-type'], 'audio/wav');

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Reconnected listener received no audio')), 5_000);
      let bytes = 0;
      secondResponse!.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes >= 44 + 2048) {
          clearTimeout(timer);
          resolve();
        }
      });
      secondResponse!.once('error', reject);
    });
    assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
  } finally {
    firstRequest?.destroy();
    firstResponse?.destroy();
    secondRequest?.destroy();
    secondResponse?.destroy();
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});



const ffmpegAvailableForStreamTests = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

for (const codecCase of [
  { format: 'mp3' as const, contentType: 'audio/mpeg', minimumBytes: 1024, signature: 'mp3' as const },
  { format: 'ogg' as const, contentType: 'audio/ogg', minimumBytes: 256, signature: 'ogg' as const },
]) {
  test(`${codecCase.format.toUpperCase()} listener receives real FFmpeg-encoded station audio`, {
    skip: !ffmpegAvailableForStreamTests,
    timeout: 20_000,
  }, async () => {
    const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
    const app = express();
    app.get('/stream', (req, res) => {
      pipeline.attachHttpStream(
        'witchhouse',
        req as unknown as Request,
        res as unknown as Response,
        codecCase.format,
        'Nocturne Veil',
        'WitchHouse',
      );
    });
    const server = createServer(app);
    let client: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    pipeline.start();

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const ready = new Promise<IncomingMessage>((resolve, reject) => {
        client = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
        client.setTimeout(8_000, () => reject(new Error(`${codecCase.format} listener request timed out`)));
        client.once('error', reject);
      });
      response = await ready;
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['content-type'], codecCase.contentType);
      assert.equal(response.headers['x-aetheris-station'], 'witchhouse');
      if (codecCase.format === 'mp3') assert.equal(response.headers['icy-br'], '192');
      if (codecCase.format === 'ogg') assert.equal(response.headers['icy-br'], '128');

      const captured = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let length = 0;
        const timer = setTimeout(() => reject(new Error(`${codecCase.format} listener produced no encoded audio`)), 12_000);
        response!.on('data', (chunk: Buffer) => {
          chunks.push(Buffer.from(chunk));
          length += chunk.length;
          if (length >= codecCase.minimumBytes) {
            clearTimeout(timer);
            resolve(Buffer.concat(chunks));
          }
        });
        response!.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
      assert.ok(captured.length >= codecCase.minimumBytes);
      if (codecCase.signature === 'ogg') {
        assert.equal(captured.toString('ascii', 0, 4), 'OggS', 'Ogg stream must begin with an Ogg page');
      } else {
        let hasMpegFrameSync = false;
        for (let i = 0; i < captured.length - 1; i += 1) {
          if (captured[i] === 0xff && (captured[i + 1] & 0xe0) === 0xe0) {
            hasMpegFrameSync = true;
            break;
          }
        }
        assert.equal(hasMpegFrameSync, true, 'MP3 output must contain a valid MPEG frame sync');
      }
      assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
    } finally {
      client?.destroy();
      response?.destroy();
      pipeline.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}


test('MP3 and OGG listeners sustain concurrent station playback without stream starvation', {
  skip: !ffmpegAvailableForStreamTests,
  timeout: 65_000,
}, async () => {
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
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
      request.setTimeout(8_000, () => reject(new Error(`${format} soak listener timed out`)));
      request.once('error', reject);
    });
    responses.push(response);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], format === 'mp3' ? 'audio/mpeg' : 'audio/ogg');
    return response;
  };

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const [mp3, ogg] = await Promise.all([connect('mp3'), connect('ogg')]);
    const counts = new Map<IncomingMessage, number>([[mp3, 0], [ogg, 0]]);
    const streamErrors: Error[] = [];
    for (const response of [mp3, ogg]) {
      response.on('data', (chunk: Buffer) => {
        counts.set(response, (counts.get(response) ?? 0) + chunk.length);
      });
      response.on('error', (error) => streamErrors.push(error));
    }

    // Do not start the steady-state soak clock until both independent FFmpeg
    // encoders have actually produced listener-visible frames. Process-active
    // telemetry alone is not proof of output; startup/pre-roll buffering can
    // legitimately take longer when both codecs initialize concurrently.
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => {
        reject(new Error(
          `Both encoders must produce startup audio within 12 seconds; MP3=${counts.get(mp3) ?? 0} bytes, OGG=${counts.get(ogg) ?? 0} bytes; telemetry=${JSON.stringify(pipeline.getTelemetryMap().witchhouse)}`,
        ));
      }, 12_000);
      const checkStartup = () => {
        if ((counts.get(mp3) ?? 0) >= 1_024 && (counts.get(ogg) ?? 0) >= 512) {
          clearTimeout(deadline);
          resolve();
        }
      };
      mp3.on('data', checkStartup);
      ogg.on('data', checkStartup);
      checkStartup();
    });
    // Give both codecs a short settling interval after their first output.
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    let previousMp3Bytes = counts.get(mp3) ?? 0;
    let previousOggBytes = counts.get(ogg) ?? 0;
    let previousRenderedSeconds = pipeline.getTelemetryMap().witchhouse.totalSecondsRendered;
    // Encoders emit complete codec frames in bursts. Use two-second delivery
    // windows to avoid treating normal frame/OS scheduling jitter as starvation,
    // while still requiring fresh output throughout the 20-second soak.
    for (let window = 1; window <= 10; window += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      assert.deepEqual(streamErrors, [], `neither codec listener should error in window ${window}`);
      const mp3Bytes = counts.get(mp3) ?? 0;
      const oggBytes = counts.get(ogg) ?? 0;
      assert.ok(
        mp3Bytes - previousMp3Bytes >= 1_024,
        `MP3 should deliver at least 1 KiB in two seconds (window ${window}); received ${mp3Bytes - previousMp3Bytes} bytes; telemetry=${JSON.stringify(pipeline.getTelemetryMap().witchhouse)}`,
      );
      assert.ok(
        oggBytes - previousOggBytes >= 512,
        `OGG should deliver at least 512 bytes in two seconds (window ${window}); received ${oggBytes - previousOggBytes} bytes; telemetry=${JSON.stringify(pipeline.getTelemetryMap().witchhouse)}`,
      );
      previousMp3Bytes = mp3Bytes;
      previousOggBytes = oggBytes;

      const telemetry = pipeline.getTelemetryMap().witchhouse;
      assert.equal(telemetry.activeHttpListeners, 2, `both listeners should remain connected in window ${window}`);
      assert.equal(telemetry.mp3EncoderActive, true, `MP3 encoder should remain active in window ${window}`);
      assert.equal(telemetry.oggEncoderActive, true, `OGG encoder should remain active in window ${window}`);
      assert.ok(
        telemetry.totalSecondsRendered > previousRenderedSeconds,
        `station scheduler should continue rendering in window ${window}`,
      );
      previousRenderedSeconds = telemetry.totalSecondsRendered;
    }

    assert.ok((counts.get(mp3) ?? 0) >= 8_000, 'MP3 listener should receive sustained encoded audio');
    assert.ok((counts.get(ogg) ?? 0) >= 4_000, 'OGG listener should receive sustained encoded audio');
    assert.ok(
      previousRenderedSeconds >= 20,
      'station scheduler should render throughout the full 20-second playback window',
    );
  } finally {
    for (const request of clients) request.destroy();
    for (const response of responses) response.destroy();
    const cleanupDeadline = Date.now() + 2_000;
    while (pipeline.getTelemetryMap().witchhouse.activeHttpListeners > 0 && Date.now() < cleanupDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});


test('pipeline shutdown closes live MP3 and OGG listeners and terminates encoders', {
  skip: !ffmpegAvailableForStreamTests,
  timeout: 20_000,
}, async () => {
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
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
      request.setTimeout(8_000, () => reject(new Error(`${format} shutdown listener timed out`)));
      request.once('error', reject);
    });
    responses.push(response);
    return response;
  };

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const [mp3, ogg] = await Promise.all([connect('mp3'), connect('ogg')]);
    const received = new Map<IncomingMessage, number>([[mp3, 0], [ogg, 0]]);
    for (const response of [mp3, ogg]) {
      response.on('data', (chunk: Buffer) => received.set(response, (received.get(response) ?? 0) + chunk.length));
    }

    const playbackDeadline = Date.now() + 10_000;
    while ((received.get(mp3) ?? 0) < 1024 || (received.get(ogg) ?? 0) < 512) {
      if (Date.now() >= playbackDeadline) throw new Error('Both codecs did not begin streaming before shutdown test');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const beforeStop = pipeline.getTelemetryMap().witchhouse;
    assert.equal(beforeStop.activeHttpListeners, 2);
    assert.equal(beforeStop.mp3EncoderActive, true);
    assert.equal(beforeStop.oggEncoderActive, true);

    pipeline.stop();

    const afterStop = pipeline.getTelemetryMap().witchhouse;
    assert.equal(afterStop.activeHttpListeners, 0);
    assert.equal(afterStop.mp3EncoderActive, false);
    assert.equal(afterStop.oggEncoderActive, false);
    await Promise.all(responses.map((response) => new Promise<void>((resolve) => {
      if (response.destroyed || response.complete) return resolve();
      response.once('close', () => resolve());
      response.once('end', () => resolve());
    })));
  } finally {
    for (const request of clients) request.destroy();
    for (const response of responses) response.destroy();
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});


for (const formatCase of [
  { format: 'mp3' as const, contentType: 'audio/mpeg', minimumBytes: 512 },
  { format: 'ogg' as const, contentType: 'audio/ogg', minimumBytes: 256 },
]) {
  test(`${formatCase.format.toUpperCase()} listener can disconnect and reconnect without starving the station`, {
    skip: !ffmpegAvailableForStreamTests,
    timeout: 25_000,
  }, async () => {
    const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
    const app = express();
    app.get('/stream', (req, res) => {
      pipeline.attachHttpStream(
        'witchhouse',
        req as unknown as Request,
        res as unknown as Response,
        formatCase.format,
        'Nocturne Veil',
        'WitchHouse',
      );
    });
    const server = createServer(app);
    const requests: ClientRequest[] = [];
    const responses: IncomingMessage[] = [];
    pipeline.start();

    const connect = async () => {
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const request = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
        requests.push(request);
        request.setTimeout(8_000, () => reject(new Error(`${formatCase.format} reconnect timed out`)));
        request.once('error', reject);
      });
      responses.push(response);
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['content-type'], formatCase.contentType);
      return response;
    };

    const waitForAudio = async (response: IncomingMessage) => {
      await new Promise<void>((resolve, reject) => {
        let bytes = 0;
        const timer = setTimeout(() => reject(new Error(`${formatCase.format} reconnect received no encoded audio`)), 10_000);
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes >= formatCase.minimumBytes) {
            clearTimeout(timer);
            resolve();
          }
        });
        response.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
    };

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const first = await connect();
      await waitForAudio(first);
      requests[0]?.destroy();
      first.destroy();

      const closeDeadline = Date.now() + 3_000;
      while (pipeline.getTelemetryMap().witchhouse.activeHttpListeners !== 0 && Date.now() < closeDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 0);

      const second = await connect();
      await waitForAudio(second);
      assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
      if (formatCase.format === 'mp3') assert.equal(pipeline.getTelemetryMap().witchhouse.mp3EncoderActive, true);
      else assert.equal(pipeline.getTelemetryMap().witchhouse.oggEncoderActive, true);
    } finally {
      for (const request of requests) request.destroy();
      for (const response of responses) response.destroy();
      const cleanupDeadline = Date.now() + 3_000;
      while (pipeline.getTelemetryMap().witchhouse.activeHttpListeners > 0 && Date.now() < cleanupDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      pipeline.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}


test('real FFmpeg-decoded library master produces non-silent PCM bytes for a connected WAV listener', {
  skip: !ffmpegAvailableForStreamTests,
  timeout: 15_000,
}, async () => {
  const encoded = spawnSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'sine=frequency=523.25:sample_rate=44100',
    '-t', '1', '-ac', '2', '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
  ], { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 });
  assert.equal(encoded.status, 0, encoded.stderr.toString());
  const decoded = await decodeBroadcastAudio(encoded.stdout, 'wav', { timeoutMs: 10_000 });
  assert.ok(decoded.length >= 44_100 * 4 * 0.9);
  let sourcePeak = 0;
  for (let offset = 0; offset < decoded.length; offset += 2) {
    sourcePeak = Math.max(sourcePeak, Math.abs(decoded.readInt16LE(offset)));
  }
  assert.ok(sourcePeak > 1_000, 'decoded library master must contain a real audio signal');

  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const app = express();
  app.get('/stream', (req, res) => {
    pipeline.attachHttpStream('witchhouse', req as unknown as Request, res as unknown as Response,
      'wav', 'Decoded Library Master', 'WitchHouse');
  });
  const server = createServer(app);
  let client: ClientRequest | undefined;
  let response: IncomingMessage | undefined;
  pipeline.start();
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      client = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
      client.setTimeout(5_000, () => reject(new Error('Decoded master listener timed out')));
      client.once('error', reject);
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'audio/wav');

    const received = new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const timer = setTimeout(() => reject(new Error('Decoded library PCM did not reach the listener')), 8_000);
      response!.on('data', (chunk: Buffer) => {
        chunks.push(Buffer.from(chunk));
        size += chunk.length;
        if (size >= 44 + 16_384) {
          clearTimeout(timer);
          resolve(Buffer.concat(chunks));
        }
      });
      response!.once('error', (error) => { clearTimeout(timer); reject(error); });
    });
    assert.equal(pipeline.enqueueMusicPcm('witchhouse', decoded), true);
    const streamBytes = await received;
    assert.ok(streamBytes.length >= 44 + 16_384);
    let outputPeak = 0;
    for (let offset = 44; offset + 1 < streamBytes.length; offset += 2) {
      outputPeak = Math.max(outputPeak, Math.abs(streamBytes.readInt16LE(offset)));
    }
    assert.ok(outputPeak > 100, 'listener stream must contain non-silent PCM after its WAV header');
  } finally {
    client?.destroy();
    response?.destroy();
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});


for (const format of ['mp3', 'ogg'] as const) {
  test(`${format.toUpperCase()} encoder retry is cancelled when its listener disconnects`, {
    timeout: 15_000,
  }, async () => {
    let spawnCount = 0;
    let firstProcessExited!: () => void;
    const exited = new Promise<void>((resolve) => { firstProcessExited = resolve; });
    const spawnEncoder = ((...args: Parameters<typeof spawn>) => {
      spawnCount += 1;
      const child = spawn(process.execPath, ['-e', 'process.exit(1)'], args[2]);
      if (spawnCount === 1) child.once('exit', firstProcessExited);
      return child;
    }) as typeof spawn;
    const pipeline = new AudioStreamPipeline(INITIAL_PATCHES, spawnEncoder);
    const app = express();
    app.get('/stream', (req, res) => {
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
    let client: ClientRequest | undefined;
    let response: IncomingMessage | undefined;

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const ready = new Promise<IncomingMessage>((resolve, reject) => {
        client = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
        client.once('error', reject);
      });
      response = await ready;
      assert.equal(response.statusCode, 200);
      assert.equal(spawnCount, 1);

      await Promise.race([
        exited,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('injected encoder did not exit')), 2_000)),
      ]);

      // Wait until the pipeline has observed the child exit and registered its
      // retry. The child's own exit listener may run before pipeline telemetry
      // is updated, so disconnecting on the exit promise alone is racy.
      const retryDeadline = Date.now() + 4_000;
      const failureObserved = () => {
        const station = pipeline.getOperationalStatus().stations.find((item) => item.stationId === 'witchhouse');
        if (!station?.delivery) return false;
        return format === 'mp3'
          ? station.delivery.mp3EncoderFailureCount >= 1 && station.delivery.mp3RestartAttempts >= 1
          : station.delivery.oggEncoderFailureCount >= 1 && station.delivery.oggEncoderRestartingListeners >= 1;
      };
      while (!failureObserved() && Date.now() < retryDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(failureObserved(), true, 'pipeline must observe the encoder failure and schedule recovery before disconnect');

      client?.destroy();
      response.destroy();
      const listenerCloseDeadline = Date.now() + 2_000;
      while (pipeline.getTotalHttpListeners() !== 0 && Date.now() < listenerCloseDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(pipeline.getTotalHttpListeners(), 0, 'listener close must be observed before retry deadline');

      // The failed process schedules its first retry after one second. Closing
      // the listener must cancel that timer for both shared MP3 and per-client OGG.
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      assert.equal(spawnCount, 1, 'disconnect must prevent a replacement encoder from spawning');
      assert.equal(pipeline.getTotalHttpListeners(), 0, 'disconnected listener must be removed');
    } finally {
      client?.destroy();
      response?.destroy();
      pipeline.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}

for (const format of ['mp3', 'ogg'] as const) {
  test(`${format.toUpperCase()} encoder exhaustion closes the listener and permits a fresh listener`, {
    timeout: 45_000,
  }, async () => {
    let spawnCount = 0;
    const spawnEncoder = ((...args: Parameters<typeof spawn>) => {
      spawnCount += 1;
      return spawn(process.execPath, ['-e', 'process.exit(1)'], args[2]);
    }) as typeof spawn;
    const pipeline = new AudioStreamPipeline(INITIAL_PATCHES, spawnEncoder);
    const app = express();
    app.get('/stream', (req, res) => {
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
    let firstClient: ClientRequest | undefined;
    let firstResponse: IncomingMessage | undefined;
    let freshClient: ClientRequest | undefined;
    let freshResponse: IncomingMessage | undefined;

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const firstReady = new Promise<IncomingMessage>((resolve, reject) => {
        firstClient = httpGet(
          { host: '127.0.0.1', port: (server.address() as import('node:net').AddressInfo).port, path: '/stream' },
          resolve,
        );
        firstClient.once('error', reject);
        firstClient.setTimeout(5_000, () => reject(new Error(`${format} first listener timed out`)));
      });
      firstResponse = await firstReady;
      assert.equal(firstResponse.statusCode, 200);
      assert.equal(spawnCount, 1);

      const exhaustedDeadline = Date.now() + 38_000;
      const isExhausted = () => {
        const station = pipeline.getOperationalStatus().stations.find((item) => item.stationId === 'witchhouse');
        if (!station?.delivery) return false;
        return format === 'mp3'
          ? station.delivery.mp3RestartExhausted
          : station.delivery.oggEncoderRecoveryExhaustedCount >= 1;
      };
      while (!isExhausted() && Date.now() < exhaustedDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.equal(isExhausted(), true, `${format} recovery must stop after its bounded retry budget`);
      assert.equal(pipeline.getTotalHttpListeners(), 0, 'exhausted encoder must release its failed listener');
      assert.equal(spawnCount, 6, 'initial encoder plus five bounded retries should have been attempted');

      const freshReady = new Promise<IncomingMessage>((resolve, reject) => {
        freshClient = httpGet(
          { host: '127.0.0.1', port: (server.address() as import('node:net').AddressInfo).port, path: '/stream' },
          resolve,
        );
        freshClient.once('error', reject);
        freshClient.setTimeout(5_000, () => reject(new Error(`${format} fresh listener timed out`)));
      });
      freshResponse = await freshReady;
      assert.equal(freshResponse.statusCode, 200);
      assert.equal(spawnCount, 7, 'a new listener must start a fresh encoder after exhaustion');
      assert.equal(pipeline.getTotalHttpListeners(), 1);
    } finally {
      firstClient?.destroy();
      firstResponse?.destroy();
      freshClient?.destroy();
      freshResponse?.destroy();
      pipeline.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}

test('sustained silence recovery rebuilds synth state once per episode without dropping listeners', {
  timeout: 8_000,
}, async () => {
  type SilenceTestChannel = {
    tickBlock: (a: Float32Array, b: Float32Array, c: Float32Array, d: Float32Array) => void;
    recoverRenderState: () => void;
    silenceMonitor: { silentBlocks: number; audibleBlocks: number; sustainedSilence: boolean };
  };
  const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
  const internals = pipeline as unknown as { channels: Map<string, SilenceTestChannel> };
  const channel = internals.channels.get('witchhouse');
  assert.ok(channel, 'test station channel must exist');

  let mode: 'silent' | 'audible' = 'silent';
  let ticksSinceRecovery = 0;
  let recoveryCount = 0;
  let listenerBytes = 0;
  const originalTickBlock = channel.tickBlock.bind(channel);
  const originalRecover = channel.recoverRenderState.bind(channel);

  channel.tickBlock = (a, b, c, d) => {
    originalTickBlock(a, b, c, d);
    if (mode === 'silent') {
      channel.silenceMonitor = { silentBlocks: 25, audibleBlocks: 0, sustainedSilence: true };
    } else {
      channel.silenceMonitor = { silentBlocks: 0, audibleBlocks: 3, sustainedSilence: false };
      if (recoveryCount === 1 && ++ticksSinceRecovery >= 8) mode = 'silent';
    }
  };
  channel.recoverRenderState = () => {
    originalRecover();
    recoveryCount += 1;
    mode = 'audible';
    ticksSinceRecovery = 0;
    channel.silenceMonitor = { silentBlocks: 0, audibleBlocks: 3, sustainedSilence: false };
  };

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
  let client: ClientRequest | undefined;
  let response: IncomingMessage | undefined;

  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    pipeline.start();

    // Silence without listeners must not trigger a destructive or pointless rebuild.
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(recoveryCount, 0, 'silent station without listeners must not recover');

    const ready = new Promise<IncomingMessage>((resolve, reject) => {
      client = httpGet(
        { host: '127.0.0.1', port: (server.address() as import('node:net').AddressInfo).port, path: '/stream' },
        resolve,
      );
      client.once('error', reject);
      client.setTimeout(3_000, () => reject(new Error('silence-recovery listener timed out')));
    });
    response = await ready;
    assert.equal(response.statusCode, 200);
    response.on('data', (chunk: Buffer) => { listenerBytes += chunk.length; });

    const recoveryDeadline = Date.now() + 3_000;
    while (recoveryCount < 2 && Date.now() < recoveryDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(recoveryCount, 2, 'a second sustained-silence episode must recover after audible output clears the first');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(pipeline.getTotalHttpListeners(), 1, 'synth recovery must preserve the connected HTTP listener');
    assert.ok(listenerBytes > 44, 'listener must continue receiving WAV audio after synth recovery');
  } finally {
    client?.destroy();
    response?.destroy();
    pipeline.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});



for (const formatCase of [
  { format: 'mp3' as const, contentType: 'audio/mpeg', minimumBytes: 512 },
  { format: 'ogg' as const, contentType: 'audio/ogg', minimumBytes: 256 },
]) {
  test(`${formatCase.format.toUpperCase()} station survives repeated listener reconnect cycles`, {
    skip: !ffmpegAvailableForStreamTests,
    timeout: 35_000,
  }, async () => {
    const pipeline = new AudioStreamPipeline(INITIAL_PATCHES);
    const app = express();
    app.get('/stream', (req, res) => {
      pipeline.attachHttpStream(
        'witchhouse',
        req as unknown as Request,
        res as unknown as Response,
        formatCase.format,
        'Nocturne Veil',
        'WitchHouse',
      );
    });
    const server = createServer(app);
    const requests: ClientRequest[] = [];
    const responses: IncomingMessage[] = [];
    pipeline.start();

    const connectAndReceiveAudio = async (cycle: number) => {
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const request = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' });
      requests.push(request);
      request.setTimeout(8_000, () => request.destroy(new Error(`${formatCase.format} cycle ${cycle} request timed out`)));
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        request.once('response', resolve);
        request.once('error', reject);
      });
      responses.push(response);
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['content-type'], formatCase.contentType);

      let received = 0;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${formatCase.format} cycle ${cycle} received no audio`)), 10_000);
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received >= formatCase.minimumBytes) {
            clearTimeout(timer);
            resolve();
          }
        });
        response.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        response.once('close', () => {
          if (received < formatCase.minimumBytes) {
            clearTimeout(timer);
            reject(new Error(`${formatCase.format} cycle ${cycle} closed before audio arrived`));
          }
        });
      });
      assert.ok(received >= formatCase.minimumBytes);
      return { request, response, received };
    };

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const initialTickCount = pipeline.getOperationalStatus().scheduler.tickCount;

      for (let cycle = 1; cycle <= 3; cycle += 1) {
        const active = await connectAndReceiveAudio(cycle);
        assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
        active.request.destroy();
        active.response.destroy();

        const closeDeadline = Date.now() + 4_000;
        while (pipeline.getTelemetryMap().witchhouse.activeHttpListeners !== 0 && Date.now() < closeDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal(
          pipeline.getTelemetryMap().witchhouse.activeHttpListeners,
          0,
          `${formatCase.format} listener ${cycle} must be removed before reconnect`,
        );
      }

      const final = await connectAndReceiveAudio(4);
      assert.ok(final.received >= formatCase.minimumBytes);
      const telemetry = pipeline.getTelemetryMap().witchhouse;
      assert.equal(telemetry.activeHttpListeners, 1);
      if (formatCase.format === 'mp3') assert.equal(telemetry.mp3EncoderActive, true);
      else assert.equal(telemetry.oggEncoderActive, true);
      assert.ok(
        pipeline.getOperationalStatus().scheduler.tickCount > initialTickCount,
        'station scheduler must continue advancing across listener churn',
      );
    } finally {
      for (const request of requests) request.destroy();
      for (const response of responses) response.destroy();
      const cleanupDeadline = Date.now() + 4_000;
      while (pipeline.getTelemetryMap().witchhouse.activeHttpListeners > 0 && Date.now() < cleanupDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      pipeline.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}
