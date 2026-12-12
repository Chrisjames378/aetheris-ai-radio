import assert from 'node:assert/strict';
import test from 'node:test';
import { createAdditionalStationBootstrap } from './additionalStationRegistry.ts';
import { INITIAL_PATCHES } from './collectiveRegistry.ts';

test('bootstraps four complete independent station states and operational records', () => {
  const result = createAdditionalStationBootstrap(INITIAL_PATCHES.future_garage, 1234);
  const ids = ['drum_and_bass', 'dubstep', 'chillstep', 'chill'];
  assert.deepEqual(Object.keys(result.stations).sort(), [...ids].sort());
  for (const id of ids as (keyof typeof result.stations)[]) {
    const station = result.stations[id];
    assert.equal(station.id, id);
    assert.equal(station.messages.length, 1);
    assert.equal(station.messages[0].timestamp, 1234);
    assert.equal(station.currentTrackVotes.up, 0);
    assert.equal(station.genreSpec, result.stations[id].genreSpec);
    assert.ok(station.currentPatch.bpm >= station.genreSpec!.bpmRange[0]);
    assert.ok(station.currentPatch.bpm <= station.genreSpec!.bpmRange[1]);
    assert.equal(result.health[id].cycleSuccessCount, 0);
    assert.deepEqual(result.reactions[id], { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 });
  }
  assert.notEqual(result.stations.chill.currentPatch, INITIAL_PATCHES.future_garage);
  assert.notEqual(result.stations.chill.currentPatch.steps, INITIAL_PATCHES.future_garage.steps);
  result.stations.chill.currentPatch.steps.kick[0] = 0;
  assert.equal(INITIAL_PATCHES.future_garage.steps.kick[0], 1);
});

test('rejects invalid bootstrap timestamps', () => {
  assert.throws(() => createAdditionalStationBootstrap(INITIAL_PATCHES.wave, -1), /timestamp/);
});
