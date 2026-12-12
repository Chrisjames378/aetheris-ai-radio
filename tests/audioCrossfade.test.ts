import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCrossfadePcm } from '../src/lib/audioCrossfade.ts';

test('renders equal-power overlap and concatenates the non-overlap regions', () => {
  const first = Float32Array.from([1,1,1,1,1,1,1,1]);
  const second = Float32Array.from([0.5,0.5,0.5,0.5,0.5,0.5,0.5,0.5]);
  const result = renderCrossfadePcm([first],[second],8,0.25);
  assert.equal(result.channels.length,1);
  assert.equal(result.channels[0].length,14);
  assert.equal(result.durationSeconds,1.75);
  assert.ok(Math.abs(result.channels[0][6]-1)<1e-6);
  assert.ok(Math.abs(result.channels[0][7]-0.5)<1e-6);
  assert.equal(result.channels[0][0],1);
  assert.equal(result.channels[0][13],0.5);
});

test('duplicates mono to stereo when the other source is stereo', () => {
  const mono = Float32Array.from([0.2,0.2,0.2,0.2,0.2,0.2,0.2,0.2]);
  const left = Float32Array.from([0.4,0.4,0.4,0.4,0.4,0.4,0.4,0.4]);
  const right = Float32Array.from([-0.4,-0.4,-0.4,-0.4,-0.4,-0.4,-0.4,-0.4]);
  const result = renderCrossfadePcm([mono],[left,right],8,0.25);
  assert.equal(result.channels.length,2);
  assert.equal(result.channels[0].length,result.channels[1].length);
  assert.ok(result.channels[0][0]===0.2);
  assert.ok(result.channels[1][0]===0.2);
});

test('rejects invalid overlap, mismatched channels and unsafe formats', () => {
  const samples = Float32Array.from({length:80},()=>0.1);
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
