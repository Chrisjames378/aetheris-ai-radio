import test from 'node:test';
import assert from 'node:assert/strict';
import { BroadcastPlaybackSupervisor } from './broadcastPlaybackSupervisor.ts';

const pause = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('supervisor starts once and prevents overlapping claims for the same station', async () => {
  let calls = 0;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const worker = {
    runOnce: async () => { calls += 1; await blocked; return { status: 'idle' as const }; },
  };
  const supervisor = new BroadcastPlaybackSupervisor({
    workers: { wave: worker as never },
    pollIntervalMs: 250,
  });
  supervisor.start();
  supervisor.start();
  await pause(20);
  assert.equal(supervisor.isRunning(), true);
  assert.equal(calls, 1);
  assert.deepEqual(supervisor.activeStations(), ['wave']);
  release();
  await pause(10);
  assert.deepEqual(supervisor.activeStations(), []);
  supervisor.stop();
  assert.equal(supervisor.isRunning(), false);
});

test('supervisor polls stations independently and stops scheduling new work', async () => {
  const calls: string[] = [];
  const worker = (station: string) => ({
    runOnce: async () => { calls.push(station); return { status: 'idle' as const }; },
  });
  const supervisor = new BroadcastPlaybackSupervisor({
    workers: { wave: worker('wave') as never, witchhouse: worker('witchhouse') as never },
    pollIntervalMs: 250,
  });
  supervisor.start();
  await pause(20);
  supervisor.stop();
  const countAtStop = calls.length;
  await pause(300);
  assert.deepEqual(calls.sort(), ['wave', 'witchhouse']);
  assert.equal(calls.length, countAtStop);
});

test('supervisor rejects unsafe polling intervals', () => {
  assert.throws(() => new BroadcastPlaybackSupervisor({ workers: {}, pollIntervalMs: 10 }));
});

test('stopAndWait drains active workers and rejects new scheduling', async () => {
  let calls = 0;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const supervisor = new BroadcastPlaybackSupervisor({
    workers: { wave: { runOnce: async () => { calls += 1; await blocked; return { status: 'idle' as const }; } } as never },
    pollIntervalMs: 250,
  });
  supervisor.start();
  await pause(10);
  const draining = supervisor.stopAndWait(1_000);
  await pause(10);
  assert.equal(calls, 1);
  assert.equal(supervisor.isRunning(), false);
  release();
  assert.equal(await draining, true);
  assert.deepEqual(supervisor.activeStations(), []);
});

test('stopAndWait reports a shutdown deadline without claiming drain', async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const supervisor = new BroadcastPlaybackSupervisor({
    workers: { wave: { runOnce: async () => { await blocked; return { status: 'idle' as const }; } } as never },
    pollIntervalMs: 250,
  });
  supervisor.start();
  await pause(10);
  assert.equal(await supervisor.stopAndWait(1), false);
  release();
  await pause(10);
  assert.deepEqual(supervisor.activeStations(), []);
});


test('supervisor isolates worker and telemetry callback faults then retries on the next poll', async () => {
  let calls = 0;
  let errors = 0;
  let results = 0;
  const worker = {
    runOnce: async () => {
      calls += 1;
      if (calls === 1) throw new Error('transient worker fault');
      return { status: 'idle' as const };
    },
  };
  const supervisor = new BroadcastPlaybackSupervisor({
    workers: { wave: worker as never },
    pollIntervalMs: 250,
    onError: () => { errors += 1; throw new Error('telemetry sink fault'); },
    onResult: () => { results += 1; },
  });
  supervisor.start();
  await pause(320);
  supervisor.stop();
  assert.equal(calls, 2);
  assert.equal(errors, 1);
  assert.equal(results, 1);
  assert.deepEqual(supervisor.activeStations(), []);
});
