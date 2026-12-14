import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { RequestHandler } from 'express';
import http from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createBroadcastUploadRouter } from './broadcastUploadRouter.ts';
import type { BroadcastMasterAsset } from './broadcastLibraryIngest.ts';

function wav(): Buffer {
  const bytes = Buffer.alloc(16);
  bytes.write('RIFF', 0, 'ascii');
  bytes.write('WAVE', 8, 'ascii');
  return bytes;
}
function requestBody(bytes: Uint8Array): ArrayBuffer { return Uint8Array.from(bytes).buffer as ArrayBuffer; }
async function withServer(handler: RequestHandler, run: (origin: string) => Promise<void>) {
  const app = express();
  app.use('/upload', handler);
  const server = http.createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind a TCP port.');
  try { await run(`http://127.0.0.1:${address.port}`); }
  finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}
function route(authorize?: (actorId: string, stationId: string) => Promise<boolean>) {
  const bytes = wav();
  const digest = createHash('sha256').update(bytes).digest('hex');
  let storedOwner = '';
  let queued = 0;
  const assetStore = {
    put: async (asset: BroadcastMasterAsset, payload: Uint8Array) => {
      storedOwner = asset.ownerId;
      assert.equal(createHash('sha256').update(payload).digest('hex'), digest);
      return true;
    },
    delete: async () => {},
  };
  const stationQueue = { enqueue: async () => { queued += 1; } };
  const router = createBroadcastUploadRouter({
    verifyToken: async (token) => {
      if (token === 'other-user-token') return { uid: 'firebase-user-02', emailVerified: true, issuedAt: 1, expiresAt: 9999999999 };
      if (token !== 'valid-test-token') throw new Error('invalid');
      return { uid: 'firebase-user-01', emailVerified: true, issuedAt: 1, expiresAt: 9999999999 };
    },
    dependencies: {
      authorize: authorize ?? (async (actorId, stationId) => actorId === 'firebase-user-01' && stationId === 'station-01'),
      store: assetStore,
      stationQueue,
      now: () => new Date('2026-12-13T00:00:00.000Z'),
    },
  });
  return { router, bytes, get storedOwner() { return storedOwner; }, get queued() { return queued; } };
}
const metadata = {
  'content-type': 'audio/wav',
  'x-track-title': 'Night Signal',
  'x-track-genre': 'Drum and Bass',
  'x-duration-seconds': '180',
  'x-rights-status': 'approved',
  'x-usage-permission': 'broadcast',
  'x-rights-confirmed': 'true',
  'x-owner-id': 'attacker-controlled-value',
};

test('upload route rejects missing bearer token before reading audio', async () => {
  const fixture = route();
  await withServer(fixture.router, async (origin) => {
    const response = await fetch(`${origin}/upload/station-01/track-01`, {
      method: 'POST', headers: metadata, body: requestBody(fixture.bytes),
    });
    assert.equal(response.status, 401);
    assert.equal(fixture.queued, 0);
  });
});

test('upload route uses verified Firebase UID and enqueues an approved rights-confirmed master', async () => {
  const fixture = route();
  await withServer(fixture.router, async (origin) => {
    const response = await fetch(`${origin}/upload/station-01/track-01`, {
      method: 'POST',
      headers: { ...metadata, authorization: 'Bearer valid-test-token' },
      body: requestBody(fixture.bytes),
    });
    const body = await response.json() as { ok?: boolean; asset?: { ownerId?: string; stationId?: string; format?: string } };
    assert.equal(response.status, 201);
    assert.equal(body.ok, true);
    assert.equal(body.asset?.stationId, 'station-01');
    assert.equal(body.asset?.format, 'wav');
    assert.equal(fixture.storedOwner, 'firebase-user-01');
    assert.equal(fixture.queued, 1);
  });
});

test('upload route rejects unconfirmed rights and unauthorized station access', async () => {
  const fixture = route();
  await withServer(fixture.router, async (origin) => {
    const headers = { ...metadata, authorization: 'Bearer valid-test-token', 'x-rights-confirmed': 'false' };
    const rights = await fetch(`${origin}/upload/station-01/track-01`, { method: 'POST', headers, body: requestBody(fixture.bytes) });
    assert.equal(rights.status, 400);
    const forbidden = await fetch(`${origin}/upload/other-station/track-01`, {
      method: 'POST', headers: { ...metadata, authorization: 'Bearer valid-test-token' }, body: requestBody(fixture.bytes),
    });
    assert.equal(forbidden.status, 403);
    assert.equal(fixture.queued, 0);
  });
});


test('upload route returns service unavailable when station authorization is offline', async () => {
  const fixture = route(async () => { throw new Error('ACL database unavailable'); });
  await withServer(fixture.router, async (origin) => {
    const response = await fetch(`${origin}/upload/station-01/track-01`, {
      method: 'POST',
      headers: { ...metadata, authorization: 'Bearer valid-test-token' },
      body: requestBody(fixture.bytes),
    });
    assert.equal(response.status, 503);
    assert.equal(fixture.queued, 0);
    assert.equal(fixture.storedOwner, '');
  });
});

test('upload route rejects an invalid Firebase bearer token', async () => {
  const fixture = route();
  await withServer(fixture.router, async (origin) => {
    const response = await fetch(`${origin}/upload/station-01/track-01`, {
      method: 'POST',
      headers: { ...metadata, authorization: 'Bearer invalid-token' },
      body: requestBody(fixture.bytes),
    });
    assert.equal(response.status, 401);
    assert.equal(fixture.queued, 0);
  });
});

test('upload route rejects unsupported content types before ingest', async () => {
  const fixture = route();
  await withServer(fixture.router, async (origin) => {
    const response = await fetch(`${origin}/upload/station-01/track-01`, {
      method: 'POST',
      headers: { ...metadata, authorization: 'Bearer valid-test-token', 'content-type': 'application/octet-stream' },
      body: requestBody(fixture.bytes),
    });
    assert.equal(response.status, 415);
    assert.equal(fixture.queued, 0);
  });
});

test('upload route enforces the 25 MiB HTTP body limit', async () => {
  const fixture = route();
  const oversized = new Uint8Array(25 * 1024 * 1024 + 1);
  await withServer(fixture.router, async (origin) => {
    const response = await fetch(`${origin}/upload/station-01/track-01`, {
      method: 'POST',
      headers: { ...metadata, authorization: 'Bearer valid-test-token' },
      body: oversized,
    });
    assert.equal(response.status, 413);
    assert.equal(fixture.queued, 0);
  });
});

test('a different authenticated user cannot publish to another user station', async () => {
  const fixture = route();
  await withServer(fixture.router, async (origin) => {
    const response = await fetch(`${origin}/upload/station-01/track-01`, {
      method: 'POST',
      headers: { ...metadata, authorization: 'Bearer other-user-token' },
      body: requestBody(fixture.bytes),
    });
    assert.equal(response.status, 403);
    assert.equal(fixture.queued, 0);
  });
});
