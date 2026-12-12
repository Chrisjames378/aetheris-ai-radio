import assert from 'node:assert/strict';
import test from 'node:test';
import { encodePcm16Wav, processPcmAudio } from '../src/lib/audioProcessing.ts';

test('applies gain while preserving channel count and sample rate', () => {
  const result = processPcmAudio([Float32Array.from([0.25,0.5]),Float32Array.from([-0.25,-0.5])],48000,{gainDb:6,fadeInSeconds:0,fadeOutSeconds:0});
  assert.equal(result.sampleRate,48000);
  assert.equal(result.channels.length,2);
  assert.ok(result.channels[0][1] > 0.5);
  assert.ok(result.channels[1][1] < -0.5);
});

test('applies fades to the edges and clamps peaks', () => {
  const result = processPcmAudio([Float32Array.from([1,1,1,1,1])],5,{gainDb:12,fadeInSeconds:0.4,fadeOutSeconds:0.4});
  assert.equal(result.channels[0][0],0);
  assert.equal(result.channels[0][1],1);
  assert.equal(result.channels[0][4],0);
  assert.ok(result.channels[0].every((sample)=>Math.abs(sample)<=1));
});

test('rejects invalid gain and overlapping fades beyond duration', () => {
  assert.throws(()=>processPcmAudio([Float32Array.from([0,0])],2,{gainDb:13,fadeInSeconds:0,fadeOutSeconds:0}));
  assert.throws(()=>processPcmAudio([Float32Array.from([0,0])],2,{gainDb:0,fadeInSeconds:0.75,fadeOutSeconds:0.75}));
});

test('encodes valid PCM WAV header and payload', async () => {
  const blob=encodePcm16Wav([Float32Array.from([0,-1,1])],44100);
  assert.equal(blob.type,'audio/wav');
  const view=new DataView(await blob.arrayBuffer());
  assert.equal(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer()).slice(0,4)),'RIFF');
  assert.equal(view.getUint32(24,true),44100);
  assert.equal(view.getUint32(40,true),6);
});

test('uses global gain compensation to preserve waveform dynamics without clipping', () => {
  const result = processPcmAudio([Float32Array.from([0.25,0.5])],48000,{gainDb:12,fadeInSeconds:0,fadeOutSeconds:0});
  assert.equal(result.channels[0][1],1);
  assert.equal(result.channels[0][0],0.5);
});
