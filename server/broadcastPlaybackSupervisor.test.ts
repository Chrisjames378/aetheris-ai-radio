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
