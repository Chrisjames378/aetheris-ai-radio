import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import express from 'express';
import { createServer, get as httpGet, type ClientRequest, type IncomingMessage } from 'node:http';
import type { Request, Response } from 'express';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';
import { AudioStreamPipeline } from './audioStreamPipeline.ts';

class FakeEncoderProcess extends EventEmitter {
  public readonly stdin = new PassThrough();
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public killed = false;

  public kill() {
    this.killed = true;
    return true;
  }
}

const waitFor = async (condition: () => boolean, message: string) => {
  const deadline = Date.now() + 3_000;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(condition(), true, message);
};

for (const format of ['mp3', 'ogg'] as const) {
  test(`${format.toUpperCase()} encoder process errors are observed and recovery is scheduled without dropping its listener`, {
    timeout: 10_000,
  }, async () => {
    const processes: FakeEncoderProcess[] = [];
    const spawnEncoder = (() => {
      const process = new FakeEncoderProcess();
      processes.push(process);
      setImmediate(() => process.stdout.write(Buffer.from([0x01])));
      return process;
    }) as unknown as typeof import('node:child_process').spawn;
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
    let request: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    let receivedEncodedBytes = 0;

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      response = await new Promise<IncomingMessage>((resolve, reject) => {
        request = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
        request.setTimeout(3_000, () => reject(new Error(`${format} fault-injection listener timed out`)));
        request.once('error', reject);
      });
      assert.equal(response.statusCode, 200);
      response.on('data', (chunk: Buffer) => {
        receivedEncodedBytes += chunk.length;
      });
      await waitFor(
        () => receivedEncodedBytes > 0,
        `${format.toUpperCase()} initial encoder should deliver bytes to its HTTP listener`,
      );
      assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
      assert.equal(processes.length, 1);

      if (format === 'ogg') {
        processes[0].emit('exit', 17, null);
        await waitFor(
          () => {
            const station = pipeline.getOperationalStatus().stations.find((item) => item.stationId === 'witchhouse');
            return station?.delivery?.oggEncoderFailureCount === 1
              && station.delivery.oggEncoderRestartingListeners === 1;
          },
          'OGG exit should be recorded and a retry scheduled while its listener remains attached',
        );
      } else {
        processes[0].emit('error', new Error('injected FFmpeg spawn failure'));
        await waitFor(
          () => pipeline.getTelemetryMap().witchhouse.activeHttpListeners === 1
            && pipeline.getOperationalStatus().stations.find((item) => item.stationId === 'witchhouse')?.delivery?.mp3EncoderFailureCount === 1,
          'MP3 process failure should be recorded while its listener remains attached',
        );
      }
      assert.equal(processes[0].killed, true);
      assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
      const bytesBeforeRecovery = receivedEncodedBytes;

      await waitFor(
        () => processes.length === 2,
        `${format.toUpperCase()} encoder should actually restart after the scheduled backoff`,
      );
      const recovered = pipeline.getOperationalStatus().stations.find((item) => item.stationId === 'witchhouse');
      assert.ok(recovered, 'station status should remain available after encoder restart');
      assert.equal(
        format === 'mp3' ? recovered.mp3EncoderActive : recovered.oggEncoderActive,
        true,
        `${format.toUpperCase()} encoder should be active after recovery`,
      );
      assert.equal(pipeline.getTelemetryMap().witchhouse.activeHttpListeners, 1);
      await waitFor(
        () => receivedEncodedBytes > bytesBeforeRecovery,
        `${format.toUpperCase()} replacement encoder should deliver fresh bytes to the same HTTP listener`,
      );
    } finally {
      request?.destroy();
      response?.destroy();
      const deadline = Date.now() + 1_000;
      while (pipeline.getTelemetryMap().witchhouse.activeHttpListeners > 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      pipeline.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}


for (const format of ['mp3', 'ogg'] as const) {
  test(`${format.toUpperCase()} pending encoder recovery is cancelled when its listener disconnects`, {
    timeout: 6_000,
  }, async () => {
    const processes: FakeEncoderProcess[] = [];
    const spawnEncoder = (() => {
      const process = new FakeEncoderProcess();
      processes.push(process);
      setImmediate(() => process.stdout.write(Buffer.from([0x01])));
      return process;
    }) as unknown as typeof import('node:child_process').spawn;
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
    let request: ClientRequest | undefined;
    let response: IncomingMessage | undefined;

    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      response = await new Promise<IncomingMessage>((resolve, reject) => {
        request = httpGet({ host: '127.0.0.1', port: address.port, path: '/stream' }, resolve);
        request.setTimeout(3_000, () => reject(new Error(`${format} disconnect test listener timed out`)));
        request.once('error', reject);
      });
      assert.equal(response.statusCode, 200);
      assert.equal(processes.length, 1);

      if (format === 'ogg') {
        processes[0].emit('exit', 17, null);
        await waitFor(
          () => pipeline.getOperationalStatus().stations.find((item) => item.stationId === 'witchhouse')?.delivery?.oggEncoderRestartingListeners === 1,
          'OGG retry should be pending before listener disconnect',
        );
      } else {
        processes[0].emit('error', new Error('injected MP3 process failure'));
        await waitFor(
          () => pipeline.getOperationalStatus().stations.find((item) => item.stationId === 'witchhouse')?.delivery?.mp3EncoderFailureCount === 1,
          'MP3 retry should be pending before listener disconnect',
        );
      }

      request?.destroy();
      response.destroy();
      await waitFor(
        () => pipeline.getTelemetryMap().witchhouse.activeHttpListeners === 0,
        'disconnect should remove the failed encoder listener',
      );
      await new Promise((resolve) => setTimeout(resolve, 1_150));
      assert.equal(processes.length, 1, 'a disconnected listener must not trigger an orphan encoder restart');
    } finally {
      request?.destroy();
      response?.destroy();
      pipeline.stop();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
}
