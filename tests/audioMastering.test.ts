import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeMasteringPcm, masterPcmToRmsTarget } from '../src/lib/audioMastering.ts';

test('measures RMS, sample peak and crest factor in dBFS', () => {
  const result = analyzeMasteringPcm([Float32Array.from([0.5, -0.5, 0.5, -0.5])], 48000);
  assert.ok(Math.abs(result.rmsDbfs - (-6.0206)) < 0.001);
  assert.ok(Math.abs(result.samplePeakDbfs - (-6.0206)) < 0.001);
  assert.ok(Math.abs(result.crestFactorDb) < 0.001);
  assert.equal(result.channelCount, 1);
});

test('normalises a quiet signal toward -18 dBFS without exceeding sample peak ceiling', () => {
  const source = Float32Array.from({length:4800},(_,i)=>0.05*Math.sin(2*Math.PI*440*i/48000));
  const result = masterPcmToRmsTarget([source],48000);
  assert.ok(Math.abs(result.analysisAfter.rmsDbfs - (-18)) < 0.1);
  assert.ok(result.analysisAfter.samplePeakDbfs <= -1 + 0.001);
  assert.ok(result.appliedGainDb > 0);
  assert.equal(result.peakLimited,false);
});

test('reduces requested gain when peak ceiling would otherwise be exceeded', () => {
  const source = Float32Array.from({length:4800},(_,i)=>0.9*Math.sin(2*Math.PI*440*i/48000));
  const result = masterPcmToRmsTarget([source],48000,{targetRmsDbfs:-9});
  assert.equal(result.peakLimited,true);
  assert.ok(result.analysisAfter.samplePeakDbfs <= -1 + 0.001);
  assert.ok(result.analysisAfter.rmsDbfs < -9);
});

test('does not add gain to already loud material beyond target', () => {
  const source = new Float32Array(1024).fill(0.5);
  const result = masterPcmToRmsTarget([source],48000);
  assert.ok(result.appliedGainDb < 0);
  assert.ok(result.analysisAfter.samplePeakDbfs <= -1 + 0.001);
});

test('rejects silence, mismatched channels and unsafe settings', () => {
  assert.throws(()=>masterPcmToRmsTarget([new Float32Array(64)],48000));
  assert.throws(()=>analyzeMasteringPcm([new Float32Array(4),new Float32Array(3)],48000));
  assert.throws(()=>masterPcmToRmsTarget([new Float32Array(64).fill(0.1)],48000,{targetRmsDbfs:-5}));
  assert.throws(()=>masterPcmToRmsTarget([new Float32Array(64).fill(0.1)],48000,{peakCeilingDbfs:-9}));
});

test('preserves the source arrays and channel layout', () => {
  const left = new Float32Array(100).fill(0.1);
  const right = new Float32Array(100).fill(-0.1);
  const before = [...left];
  const result = masterPcmToRmsTarget([left,right],48000);
  assert.deepEqual([...left],before);
  assert.equal(result.channels.length,2);
  assert.equal(result.channels[0].length,100);
  assert.equal(result.channels[1].length,100);
});
