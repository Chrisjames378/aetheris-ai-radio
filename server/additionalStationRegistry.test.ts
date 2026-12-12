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

test('station rhythm patterns are genre-specific and bounded', () => {
  const result = createAdditionalStationBootstrap(INITIAL_PATCHES.future_garage, 2000);
  const dnb = result.stations.drum_and_bass.currentPatch.steps;
  const dubstep = result.stations.dubstep.currentPatch.steps;
  const chill = result.stations.chill.currentPatch.steps;
  for (const station of Object.values(result.stations)) {
    const steps = station.currentPatch.steps;
    assert.equal(steps.kick.length, 16);
    assert.equal(steps.snare.length, 16);
    assert.equal(steps.hat.length, 16);
    assert.ok([...steps.kick, ...steps.snare, ...steps.hat].every((value) => value >= 0 && value <= 1));
  }
  assert.notDeepEqual(dnb.kick, dubstep.kick);
  assert.notDeepEqual(dubstep.kick, chill.kick);
  assert.ok(dnb.snare.filter((value) => value > 0).length >= 2);
  assert.ok(chill.kick.every((value) => value <= 0.45));
});

test('creates genre-specific broadcast schedule templates', async () => {
  const { createAdditionalStationScheduleTemplates } = await import('./additionalStationRegistry.ts');
  const schedules = createAdditionalStationScheduleTemplates();
  assert.deepEqual(Object.keys(schedules).sort(), ['chill', 'chillstep', 'drum_and_bass', 'dubstep']);
  assert.match(schedules.drum_and_bass[0].directive, /breakbeats|D&B/i);
  assert.match(schedules.dubstep[0].directive, /half-time|sub-bass/i);
  assert.match(schedules.chillstep[0].directive, /melodic|pads/i);
  assert.match(schedules.chill[0].directive, /lo-fi|ambient/i);
  for (const list of Object.values(schedules)) {
    assert.equal(list.length, 2);
    assert.ok(list.every((item) => ['evolution_cycle', 'harmonic_shift', 'host_roundtable'].includes(item.type)));
  }
});

test('rejects invalid bootstrap timestamps', () => {
  assert.throws(() => createAdditionalStationBootstrap(INITIAL_PATCHES.wave, -1), /timestamp/);
});
