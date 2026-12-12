import assert from 'node:assert/strict';
import test from 'node:test';
import { matchTrackRms, renderCrossfadePcm } from '../src/lib/audioCrossfade.ts';

test('renders equal-power overlap and concatenates the non-overlap regions', () => {
  const first = new Float32Array(32_000).fill(0.5);
  const second = new Float32Array(32_000).fill(0.25);
  const result = renderCrossfadePcm([first],[second],8000,1);
  assert.equal(result.channels.length,1);
  assert.equal(result.channels[0].length,56_000);
  assert.equal(result.durationSeconds,7);
  assert.ok(Math.abs(result.channels[0][24_000]-0.5)<1e-6);
  assert.ok(Math.abs(result.channels[0][31_999]-0.25)<1e-6);
  assert.equal(result.channels[0][0],0.5);
  assert.equal(result.channels[0][55_999],0.25);
});

test('duplicates mono to stereo when the other source is stereo', () => {
  const mono = new Float32Array(32_000).fill(0.2);
  const left = new Float32Array(32_000).fill(0.4);
  const right = new Float32Array(32_000).fill(-0.4);
  const result = renderCrossfadePcm([mono],[left,right],8000,1);
  assert.equal(result.channels.length,2);
  assert.equal(result.channels[0].length,result.channels[1].length);
  assert.ok(Math.abs(result.channels[0][0]-0.2)<1e-6);
  assert.ok(Math.abs(result.channels[1][0]-0.2)<1e-6);
});

test('rejects invalid overlap, mismatched channels and unsafe formats', () => {
  const samples = new Float32Array(32_000).fill(0.1);
  assert.throws(()=>renderCrossfadePcm([samples],[samples],8000,13));
  assert.throws(()=>renderCrossfadePcm([samples],[samples],8000,3));
  assert.throws(()=>renderCrossfadePcm([samples,new Float32Array(79)],[samples],8000,0.5));
  assert.throws(()=>renderCrossfadePcm([samples],[samples],7999,0.5));
});

test('rejects output allocations above the mobile-safe bound', () => {
  const first = new Float32Array(4_100_000);
  const second = new Float32Array(4_100_000);
  assert.throws(()=>renderCrossfadePcm([first],[second],8000,12),/mobile-safe/);
});

test('compensates correlated crossfade peaks to avoid clipping', () => {
  const first = new Float32Array(32_000).fill(1);
  const second = new Float32Array(32_000).fill(1);
  const result = renderCrossfadePcm([first],[second],8000,1);
  const peak = result.channels[0].reduce((maximum,sample)=>Math.max(maximum,Math.abs(sample)),0);
  assert.ok(peak <= 1);
  assert.ok(peak > 0.99);
});

test('RMS matching moves quiet material toward target without exceeding gain or peak limits', () => {
  const quiet = new Float32Array(32_000).fill(0.01);
  const result = matchTrackRms([quiet]);
  assert.ok(result.appliedGainDb <= 6);
  assert.ok(result.appliedGainDb >= -12);
  assert.ok(Math.abs(result.channels[0][0]) <= 0.95);
  assert.ok(result.channels[0][0] > quiet[0]);
});

test('RMS matching never boosts a silent track or changes its samples', () => {
  const silent = new Float32Array(32_000);
  const result = matchTrackRms([silent]);
  assert.equal(result.appliedGainDb,0);
  assert.equal(result.channels[0].some((sample)=>sample!==0),false);
});

test('RMS matching rejects mismatched channel lengths', () => {
  assert.throws(()=>matchTrackRms([new Float32Array(10),new Float32Array(9)]));
});
