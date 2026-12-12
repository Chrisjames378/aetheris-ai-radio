import assert from 'node:assert/strict';
import testCase from 'node:test';
import { analyzeAudioBlob } from '../src/lib/audioAnalysis.ts';

function makeContext(samples: number[], duration = 10): AudioContext {
  const channel = Float32Array.from(samples);
  return {
    decodeAudioData: async () => ({
      duration, sampleRate: 48000, numberOfChannels: 1,
      getChannelData: () => channel,
    } as unknown as AudioBuffer),
    close: async () => undefined,
  } as unknown as AudioContext;
}

testCase('measures duration, peak, RMS and channel metadata', async () => {
  const result = await analyzeAudioBlob(new Blob(['audio'],{type:'audio/wav'}),()=>makeContext([0.5,-0.5,0.25]));
  assert.equal(result.durationSeconds,10);
  assert.equal(result.sampleRate,48000);
  assert.equal(result.channelCount,1);
  assert.equal(result.peakAmplitude,0.5);
  assert.ok(result.rmsAmplitude > 0.4 && result.rmsAmplitude < 0.5);
  assert.equal(result.nearSilent,false);
});

testCase('flags near-silent and clipped audio', async () => {
  const quiet = await analyzeAudioBlob(new Blob(['x'],{type:'audio/mpeg'}),()=>makeContext([0,0,0]));
  assert.equal(quiet.nearSilent,true);
  assert.ok(quiet.warnings.some((warning)=>warning.includes('silent')));
  const clipped = await analyzeAudioBlob(new Blob(['x'],{type:'audio/wav'}),()=>makeContext([1,-1,0.5]));
  assert.ok(clipped.clippedSampleRatio > 0.6);
  assert.ok(clipped.warnings.some((warning)=>warning.includes('clipping')));
});

testCase('rejects empty and non-audio assets', async () => {
  await assert.rejects(()=>analyzeAudioBlob(new Blob([],{type:'audio/wav'}),()=>makeContext([1])));
  await assert.rejects(()=>analyzeAudioBlob(new Blob(['x'],{type:'text/plain'}),()=>makeContext([1])));
});
