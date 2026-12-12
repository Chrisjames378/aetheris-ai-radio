import test from 'node:test';
import assert from 'node:assert/strict';
import { BroadcastPlaybackService } from './broadcastPlaybackService.ts';

function fixture() {
  const events: string[] = [];
  let running = false;
  let drainResult = true;
  const service = new BroadcastPlaybackService({
    initializeAssetStore: async () => { await Promise.resolve(); events.push('store-ready'); },
    initializeStationQueue: async () => { await Promise.resolve(); events.push('queue-ready'); },
    supervisor: {
      start: () => { events.push('supervisor-start'); running = true; },
      stop: () => { events.push('supervisor-stop'); running = false; },
      stopAndWait: async () => { events.push('supervisor-drain'); running = false; return drainResult; },
      isRunning: () => running,
    },
  });
  return { service, events, setDrainResult: (value: boolean) => { drainResult = value; } };
}

test('service initializes storage and queue before starting workers', async () => {
  const { service, events } = fixture();
  await service.start();
  assert.equal(events.length, 3);
  assert.ok(events.indexOf('store-ready') < events.indexOf('supervisor-start'));
  assert.ok(events.indexOf('queue-ready') < events.indexOf('supervisor-start'));
  assert.equal(service.isRunning(), true);
});

test('service start is idempotent after successful initialization', async () => {
  const { service, events } = fixture();
  await Promise.all([service.start(), service.start()]);
  await service.start();
  assert.equal(events.filter((event) => event === 'supervisor-start').length, 1);
});

test('service does not start workers if persistence initialization fails', async () => {
  const events: string[] = [];
  const service = new BroadcastPlaybackService({
    initializeAssetStore: async () => { throw new Error('volume unavailable'); },
    initializeStationQueue: async () => { events.push('queue-ready'); },
    supervisor: {
      start: () => events.push('supervisor-start'),
      stop: () => undefined,
      stopAndWait: async () => true,
      isRunning: () => false,
    },
  });
  await assert.rejects(service.start(), /volume unavailable/);
  assert.equal(events.includes('supervisor-start'), false);
});

test('service reports stopped scheduling when graceful drain misses its deadline', async () => {
  const { service, setDrainResult } = fixture();
  await service.start();
  setDrainResult(false);
  assert.equal(await service.stopAndWait(10), false);
  assert.equal(service.isRunning(), false);
});

test('service reports clean shutdown after workers drain', async () => {
  const { service, events } = fixture();
  await service.start();
  assert.equal(await service.stopAndWait(100), true);
  assert.ok(events.includes('supervisor-drain'));
  assert.equal(service.isRunning(), false);
});


test('shutdown during persistence initialization prevents workers starting later', async () => {
  let releaseStore!: () => void;
  const storeReady = new Promise<void>((resolve) => { releaseStore = resolve; });
  let starts = 0;
  const service = new BroadcastPlaybackService({
    initializeAssetStore: async () => { await storeReady; },
    initializeStationQueue: async () => undefined,
    supervisor: {
      start: () => { starts += 1; },
      stop: () => undefined,
      stopAndWait: async () => true,
      isRunning: () => false,
    },
  });
  const starting = service.start();
  service.stop();
  releaseStore();
  await starting;
  assert.equal(starts, 0);
  assert.equal(service.isRunning(), false);
});


test('graceful shutdown during persistence initialization prevents a late worker start', async () => {
  let releaseQueue!: () => void;
  const queueReady = new Promise<void>((resolve) => { releaseQueue = resolve; });
  let starts = 0;
  let drains = 0;
  const service = new BroadcastPlaybackService({
    initializeAssetStore: async () => undefined,
    initializeStationQueue: async () => { await queueReady; },
    supervisor: {
      start: () => { starts += 1; },
      stop: () => undefined,
      stopAndWait: async () => { drains += 1; return true; },
      isRunning: () => false,
    },
  });
  const starting = service.start();
  assert.equal(await service.stopAndWait(100), true);
  releaseQueue();
  await starting;
  assert.equal(starts, 0);
  assert.equal(drains, 1);
  assert.equal(service.isRunning(), false);
});

test('service can retry initialization after a failed first start', async () => {
  let attempts = 0;
  let starts = 0;
  const service = new BroadcastPlaybackService({
    initializeAssetStore: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('temporary volume mount issue');
    },
    initializeStationQueue: async () => undefined,
    supervisor: {
      start: () => { starts += 1; },
      stop: () => undefined,
      stopAndWait: async () => true,
      isRunning: () => starts > 0,
    },
  });
  await assert.rejects(service.start(), /temporary volume mount issue/);
  await service.start();
  assert.equal(attempts, 2);
  assert.equal(starts, 1);
});
