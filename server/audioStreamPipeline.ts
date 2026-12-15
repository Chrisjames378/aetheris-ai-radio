import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { calculateBroadcastRetryDelay, decideEncoderRecovery, isCurrentEncoderProcess, shouldHandleEncoderFailure, hasEncoderBeenStable, recordStationRenderOutcome, shouldRecoverStationRender, isStationAudioSilent, createStationSilenceMonitorState, updateStationSilenceMonitor, shouldRecoverSilentStation, type StationSilenceMonitorState, type StationRenderHealth } from './broadcastReliability.ts';
import type { Request, Response } from 'express';
import { normToParamValue } from '../src/audio/automationConfig.ts';
import {
  computeSyncedLfoHz,
  resolvePatchLfoMatrix,
  resolvePatchWavetableIndex,
  sampleLfoWaveform,
} from '../src/audio/lfoMatrixConfig.ts';
import { computeStemSpatialCoords, resolvePatchSpatial } from '../src/audio/spatialConfig.ts';
import {
  OscWaveform,
  StationGenre,
  StationStreamTelemetry,
  SynthPatch,
} from '../src/types/radio.ts';

export const STREAM_SAMPLE_RATE = 44100;
export const STREAM_CHANNELS = 2;
const BLOCK_FRAMES = 1764; // 40ms per tick at 44.1kHz
const BLOCK_MS = 40;
const RING_SECONDS = 4;
const RING_BYTE_CAPACITY = STREAM_SAMPLE_RATE * STREAM_CHANNELS * 2 * RING_SECONDS;
const CROSSFADE_SAMPLES = Math.round(STREAM_SAMPLE_RATE * 3.5);
const MAX_CLIENT_QUEUE_BYTES = 512 * 1024;

export type StreamFormat = 'mp3' | 'ogg' | 'wav';

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function degreeToMidi(
  rootMidi: number,
  scale: number[],
  degree: number,
  octaveOffset = 0
): number {
  const len = Math.max(1, scale.length);
  const oct = Math.floor(degree / len) + octaveOffset;
  const idx = ((degree % len) + len) % len;
  return rootMidi + oct * 12 + scale[idx];
}

function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

function sampleOsc(wave: OscWaveform, phase: number, dt: number): number {
  switch (wave) {
    case 'sine':
      return Math.sin(phase * Math.PI * 2);
    case 'triangle': {
      const s = phase < 0.5 ? 4 * phase - 1 : 3 - 4 * phase;
      return s;
    }
    case 'square': {
      let s = phase < 0.5 ? 1 : -1;
      s += polyBlep(phase, dt);
      s -= polyBlep((phase + 0.5) % 1, dt);
      return s * 0.72;
    }
    case 'sawtooth':
    default: {
      let s = 2 * phase - 1;
      s -= polyBlep(phase, dt);
      return s * 0.78;
    }
  }
}

function sampleWavetable(wtIndex01: number, phase: number, dt: number): number {
  const wt = clamp(wtIndex01, 0, 1);
  const twoPi = phase * Math.PI * 2;
  if (wt < 0.25) {
    const t = wt / 0.25;
    const sine = Math.sin(twoPi);
    const warm = Math.sin(twoPi) * 0.78 + Math.sin(twoPi * 3) * 0.24;
    return sine * (1 - t) + warm * t;
  }
  if (wt < 0.55) {
    const t = (wt - 0.25) / 0.3;
    const warm = Math.sin(twoPi) * 0.78 + Math.sin(twoPi * 3) * 0.24;
    const saw = sampleOsc('sawtooth', phase, dt);
    return warm * (1 - t) + saw * t;
  }
  if (wt < 0.8) {
    const t = (wt - 0.55) / 0.25;
    const saw = sampleOsc('sawtooth', phase, dt);
    const pwm = sampleOsc('square', phase, dt) * 0.7 + Math.sin(twoPi * 5) * 0.24;
    return saw * (1 - t) + pwm * t;
  }
  const t = (wt - 0.8) / 0.2;
  const pwm = sampleOsc('square', phase, dt) * 0.7 + Math.sin(twoPi * 5) * 0.24;
  const hyper =
    sampleOsc('sawtooth', phase, dt) * 0.68 +
    Math.sin(twoPi * 2) * 0.22 +
    Math.sin(twoPi * 7) * 0.16;
  return pwm * (1 - t) + hyper * t;
}

function panGains(x: number, z: number): { l: number; r: number } {
  const pan = clamp(x, -1, 1);
  const angle = ((pan + 1) * Math.PI) / 4;
  const depthAtten = 1 / (1 + Math.max(0, z) * 0.25);
  return {
    l: Math.cos(angle) * depthAtten,
    r: Math.sin(angle) * depthAtten,
  };
}

function createStreamingWavHeader(): Buffer {
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(0x7ffffff0, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(STREAM_CHANNELS, 22);
  buf.writeUInt32LE(STREAM_SAMPLE_RATE, 24);
  buf.writeUInt32LE(STREAM_SAMPLE_RATE * STREAM_CHANNELS * 2, 28);
  buf.writeUInt16LE(STREAM_CHANNELS * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(0x7fffffc0, 40);
  return buf;
}

function decodeBase64AudioTo44kStereo(
  audioBase64: string,
  mimeType: string
): Float32Array | null {
  try {
    const raw = Buffer.from(audioBase64, 'base64');
    if (raw.length < 44) return null;

    let sampleRate = 24000;
    let channels = 1;
    let bitsPerSample = 16;
    let dataOffset = 0;
    let dataSize = raw.length;

    const rateMatch = mimeType.match(/rate=(\d+)/i);
    if (rateMatch) {
      sampleRate = Math.max(8000, Math.min(96000, Number(rateMatch[1])));
    }

    if (raw.toString('ascii', 0, 4) === 'RIFF' && raw.toString('ascii', 8, 12) === 'WAVE') {
      let offset = 12;
      while (offset + 8 <= raw.length) {
        const chunkId = raw.toString('ascii', offset, offset + 4);
        const chunkSize = raw.readUInt32LE(offset + 4);
        if (chunkId === 'fmt ' && offset + 24 <= raw.length) {
          channels = Math.max(1, Math.min(2, raw.readUInt16LE(offset + 10)));
          sampleRate = raw.readUInt32LE(offset + 12) || sampleRate;
          bitsPerSample = raw.readUInt16LE(offset + 22) || 16;
        } else if (chunkId === 'data') {
          dataOffset = offset + 8;
          dataSize = Math.min(chunkSize, raw.length - dataOffset);
          break;
        }
        offset += 8 + chunkSize + (chunkSize % 2);
      }
    }

    if (bitsPerSample !== 16 || dataSize < 4) return null;
    const frameBytes = channels * 2;
    const srcFrames = Math.floor(dataSize / frameBytes);
    if (srcFrames <= 0) return null;

    const ratio = sampleRate / STREAM_SAMPLE_RATE;
    const outFrames = Math.max(1, Math.floor(srcFrames / ratio));
    const stereo = new Float32Array(outFrames * 2);

    const readFrame = (idx: number, ch: number) => {
      const clampedIdx = Math.max(0, Math.min(srcFrames - 1, idx));
      const bytePos = dataOffset + clampedIdx * frameBytes + Math.min(ch, channels - 1) * 2;
      if (bytePos + 2 > raw.length) return 0;
      return raw.readInt16LE(bytePos) / 32768;
    };

    for (let i = 0; i < outFrames; i++) {
      const srcPos = i * ratio;
      const i0 = Math.floor(srcPos);
      const frac = srcPos - i0;
      const l0 = readFrame(i0, 0);
      const l1 = readFrame(i0 + 1, 0);
      const r0 = channels > 1 ? readFrame(i0, 1) : l0;
      const r1 = channels > 1 ? readFrame(i0 + 1, 1) : l1;
      stereo[i * 2] = l0 + (l1 - l0) * frac;
      stereo[i * 2 + 1] = r0 + (r1 - r0) * frac;
    }

    return stereo;
  } catch {
    return null;
  }
}

interface PadVoice {
  freq: number;
  phase: number;
  panOffset: number;
}

interface GranularGrain {
  active: boolean;
  freq: number;
  phase: number;
  ageSamples: number;
  durSamples: number;
  pan: number;
}

class PatchSynthDeck {
  private genre: StationGenre;
  public patch: SynthPatch;

  // Sequencer timing
  public currentStep64 = 0;
  private stepSamplePos = 0;
  private stepTotalSamples = 5512;
  private barIndex = 0;
  private step16 = 0;

  // Percussion & ducking
  private kickEnv = 0;
  private kickPhase = 0;
  private snareEnv = 0;
  private snareTonePhase = 0;
  private hatEnv = 0;
  private hatDecayCoef = 0.9965;
  private sidechainDuck = 1.0;

  // Bass
  private bassFreq = 55;
  private bassTargetFreq = 55;
  private bassPhase1 = 0;
  private bassPhase2 = 0;
  private bassSubPhase = 0;
  private bassEnv = 0;
  private bassGate = false;

  // Lead
  private leadFreq = 220;
  private leadPhase1 = 0;
  private leadPhase2 = 0;
  private leadEnv = 0;
  private leadStage: 'idle' | 'attack' | 'decay' | 'sustain' | 'release' = 'idle';

  // Pad polyphony + granular shimmer pool
  private padVoices: PadVoice[] = [];
  private padEnv = 0;
  private grains: GranularGrain[] = Array.from({ length: 6 }, () => ({
    active: false,
    freq: 440,
    phase: 0,
    ageSamples: 0,
    durSamples: STREAM_SAMPLE_RATE,
    pan: 0,
  }));
  private nextGrainSlot = 0;

  // Filter + 4-Destination LFO Matrix + tape texture ambient noise
  private lfoPhase = 0;
  private lfoCutoffPhase = 0;
  private lfoResPhase = 0;
  private lfoPanPhase = 0;
  private lfoWtPhase = 0;
  private tapeFlutterPhase = 0;
  private svfLowL = 0;
  private svfBandL = 0;
  private svfLowR = 0;
  private svfBandR = 0;
  private noiseLp = 0;
  private prng = 0x13579bdf;

  // Spatial smoothed panning
  private drumsPan = { l: 0.7, r: 0.7 };
  private bassPan = { l: 0.7, r: 0.7 };
  private leadPan = { l: 0.7, r: 0.7 };
  private padPan = { l: 0.7, r: 0.7 };

  // Delay & Reverb buffers
  private delayBufL = new Float32Array(STREAM_SAMPLE_RATE * 2);
  private delayBufR = new Float32Array(STREAM_SAMPLE_RATE * 2);
  private delayIdx = 0;

  private combL1 = new Float32Array(1557);
  private combL2 = new Float32Array(1617);
  private combL3 = new Float32Array(1491);
  private combR1 = new Float32Array(1589);
  private combR2 = new Float32Array(1657);
  private combR3 = new Float32Array(1511);
  private combIdx1 = 0;
  private combIdx2 = 0;
  private combIdx3 = 0;
  private combLpL = 0;
  private combLpR = 0;

  // Automated overrides evaluated per step
  private effCutoff = 1200;
  private effResonance = 2.0;
  private effDetuneCents = 18;
  private effLfoDepth = 300;
  private effSubLevel = 0.6;
  private effDrive = 0.2;

  constructor(genre: StationGenre, patch: SynthPatch, initialStep64 = 0) {
    this.genre = genre;
    this.patch = patch;
    this.currentStep64 = initialStep64 % 64;
    this.syncAutomationForStep(this.currentStep64);
    this.triggerStep(this.currentStep64);
  }

  public hotUpdatePatch(nextPatch: SynthPatch) {
    this.patch = nextPatch;
    this.syncAutomationForStep(this.currentStep64);
  }

  private nextWhiteNoise(): number {
    this.prng = (this.prng * 1664525 + 1013904223) >>> 0;
    return (this.prng / 0xffffffff) * 2 - 1;
  }

  private syncAutomationForStep(step64: number) {
    const p = this.patch;
    const auto = p.automation;
    const sampleLane = (id: keyof NonNullable<SynthPatch['automation']>, fallback: number) => {
      const lane = auto?.[id];
      if (!lane?.enabled || !lane.points?.length) return fallback;
      const pt = lane.points[step64 % lane.points.length] ?? 0.5;
      return normToParamValue(id, pt);
    };
    this.effCutoff = sampleLane('filterCutoff', p.filterCutoff);
    this.effResonance = sampleLane('filterResonance', p.filterResonance);
    this.effDetuneCents = sampleLane('detuneCents', p.detuneCents);
    this.effLfoDepth = sampleLane('lfoDepth', p.lfoDepth);
    this.effSubLevel = sampleLane('subLevel', p.subLevel);
    this.effDrive = sampleLane('drive', p.drive);
  }

  private computeStepDurationSamples(step16: number): number {
    const bpm = clamp(this.patch.bpm, 55, 165);
    const baseStepSec = 60 / bpm / 4;
    const swingAmt = clamp(this.patch.swing, 0, 0.32) * 0.48 * baseStepSec;
    const durSec = step16 % 2 === 0 ? baseStepSec + swingAmt : Math.max(0.04, baseStepSec - swingAmt);
    return Math.max(800, Math.round(durSec * STREAM_SAMPLE_RATE));
  }

  private triggerStep(step64: number) {
    const p = this.patch;
    this.barIndex = Math.floor(step64 / 16) % 4;
    this.step16 = step64 % 16;
    this.stepTotalSamples = this.computeStepDurationSamples(this.step16);
    this.stepSamplePos = 0;

    this.syncAutomationForStep(step64);

    // Update spatial stereo pan from 3D soundstage config
    const sp = resolvePatchSpatial(p, this.genre);
    const dC = computeStemSpatialCoords(sp.drums, step64);
    const bC = computeStemSpatialCoords(sp.bass, step64);
    const lC = computeStemSpatialCoords(sp.lead, step64);
    const pC = computeStemSpatialCoords(sp.pad, step64);
    this.drumsPan = panGains(dC.x, dC.z);
    this.bassPan = panGains(bC.x, bC.z);
    this.leadPan = panGains(lC.x, lC.z);
    this.padPan = panGains(pC.x, pC.z);

    // Kick
    const kickVel = p.steps.kick[this.step16] ?? 0;
    if (kickVel > 0.05) {
      this.kickEnv = clamp(kickVel, 0.2, 1.0);
      this.kickPhase = 0;
      this.sidechainDuck = 0.28;
    }

    // Snare
    const snareVel = p.steps.snare[this.step16] ?? 0;
    if (snareVel > 0.05) {
      this.snareEnv = clamp(snareVel, 0.2, 1.0);
      this.snareTonePhase = 0;
    }

    // Hat
    const hatVel = p.steps.hat[this.step16] ?? 0;
    if (hatVel > 0.05) {
      this.hatEnv = clamp(hatVel, 0.15, 1.0);
      this.hatDecayCoef = hatVel > 0.74 ? 0.9985 : 0.9958;
    }

    // Bass
    const bassDeg = p.steps.bass[this.step16] ?? null;
    if (bassDeg !== null) {
      const midi = degreeToMidi(p.rootMidi, p.scaleIntervals, bassDeg, 0);
      this.bassTargetFreq = midiToFreq(midi);
      if (!this.bassGate) this.bassFreq = this.bassTargetFreq;
      this.bassGate = true;
      this.bassEnv = 1.0;
    } else if (this.step16 % 4 === 3) {
      this.bassGate = false;
    }

    // Lead
    const leadDeg = p.steps.lead[this.step16] ?? null;
    if (leadDeg !== null) {
      const midi = degreeToMidi(p.rootMidi, p.scaleIntervals, leadDeg, 2);
      this.leadFreq = midiToFreq(midi);
      this.leadStage = 'attack';
    } else if (this.leadStage !== 'idle') {
      this.leadStage = 'release';
    }

    // Pad chord on bar boundary
    if (this.step16 === 0) {
      const chords = p.steps.padChords;
      const chord = chords?.[this.barIndex % Math.max(1, chords.length)] ?? [0, 3, 7];
      this.padVoices = chord.slice(0, 4).map((deg, idx) => ({
        freq: midiToFreq(degreeToMidi(p.rootMidi, p.scaleIntervals, deg, 1)),
        phase: (idx * 0.23) % 1,
        panOffset: (idx - 1.5) * 0.22,
      }));
      this.padEnv = 0.25;
    }

    // Key- & BPM-locked granular shimmer cloud on every quarter-note beat
    if (this.step16 % 4 === 0) {
      const chords = p.steps.padChords;
      const chord = chords?.[this.barIndex % Math.max(1, chords.length)] ?? [0, 2, 4];
      const beatSamples = Math.max(4410, Math.round((60 / clamp(p.bpm, 55, 165)) * STREAM_SAMPLE_RATE));
      const deg = chord[(step64 + this.nextGrainSlot) % Math.max(1, chord.length)] ?? 0;
      const octaveBoost = (this.nextGrainSlot % 2) + 2;
      const g = this.grains[this.nextGrainSlot % this.grains.length];
      g.active = true;
      g.freq = midiToFreq(degreeToMidi(p.rootMidi, p.scaleIntervals, deg, octaveBoost));
      g.phase = 0;
      g.ageSamples = 0;
      g.durSamples = Math.round(beatSamples * 1.45);
      g.pan = (((step64 + this.nextGrainSlot * 3) % 5) - 2) * 0.35;
      this.nextGrainSlot = (this.nextGrainSlot + 1) % this.grains.length;
    }
  }

  public renderBlock(outL: Float32Array, outR: Float32Array, numSamples: number) {
    const p = this.patch;
    const bpm = clamp(p.bpm, 55, 165);
    const delaySec = clamp(p.delayTimeBeats, 0.125, 1.5) * (60 / bpm);
    const delaySamples = Math.max(128, Math.min(this.delayBufL.length - 1, Math.round(delaySec * STREAM_SAMPLE_RATE)));
    const delayMix = clamp(p.delayMix, 0, 0.72);
    const reverbMix = clamp(p.reverbMix, 0, 0.85);
    const detuneRatio = Math.pow(2, clamp(this.effDetuneCents, 0, 50) / 1200);
    const subLvl = clamp(this.effSubLevel, 0, 1);
    const driveGain = 1 + clamp(this.effDrive, 0, 0.85) * 2.6;

    const atkInc = 1 / Math.max(24, clamp(p.attack, 0.004, 0.8) * STREAM_SAMPLE_RATE);
    const decCoef = Math.exp(-1 / Math.max(60, clamp(p.decay, 0.04, 1.6) * STREAM_SAMPLE_RATE));
    const relCoef = Math.exp(-1 / Math.max(120, clamp(p.release, 0.05, 2.2) * STREAM_SAMPLE_RATE));
    const sustainLvl = clamp(p.sustain, 0.05, 1.0);

    const snareDecay =
      this.genre === 'witchhouse'
        ? 0.99935
        : this.genre === 'future_garage'
          ? 0.9985
          : bpm < 95
            ? 0.9993
            : bpm > 130
              ? 0.9987
              : 0.999;
    const kickDecay =
      this.genre === 'witchhouse'
        ? 0.99965
        : bpm < 95
          ? 0.9996
          : 0.99935;

    const lfoMatrix = resolvePatchLfoMatrix(p, this.genre);
    const baseWt = resolvePatchWavetableIndex(p, this.genre);
    const cutLfoHz = computeSyncedLfoHz(lfoMatrix.filterCutoff, bpm);
    const resLfoHz = computeSyncedLfoHz(lfoMatrix.filterResonance, bpm);
    const panLfoHz = computeSyncedLfoHz(lfoMatrix.stereoPan, bpm);
    const wtLfoHz = computeSyncedLfoHz(lfoMatrix.wavetableIndex, bpm);

    for (let i = 0; i < numSamples; i++) {
      if (this.stepSamplePos >= this.stepTotalSamples) {
        this.currentStep64 = (this.currentStep64 + 1) % 64;
        this.triggerStep(this.currentStep64);
      }
      this.stepSamplePos += 1;

      const white = this.nextWhiteNoise();

      // Advance 4-Destination LFO Matrix Phases
      this.lfoPhase = (this.lfoPhase + clamp(p.lfoRate, 0.05, 5) / STREAM_SAMPLE_RATE) % 1;
      this.lfoCutoffPhase = (this.lfoCutoffPhase + cutLfoHz / STREAM_SAMPLE_RATE) % 1;
      this.lfoResPhase = (this.lfoResPhase + resLfoHz / STREAM_SAMPLE_RATE) % 1;
      this.lfoPanPhase = (this.lfoPanPhase + panLfoHz / STREAM_SAMPLE_RATE) % 1;
      this.lfoWtPhase = (this.lfoWtPhase + wtLfoHz / STREAM_SAMPLE_RATE) % 1;

      const cutMod = lfoMatrix.filterCutoff.enabled
        ? sampleLfoWaveform(lfoMatrix.filterCutoff.waveform, this.lfoCutoffPhase) *
          lfoMatrix.filterCutoff.amount *
          Math.max(320, this.effLfoDepth * 1.2)
        : sampleLfoWaveform('sine', this.lfoPhase) * this.effLfoDepth * 0.65;

      const resMod = lfoMatrix.filterResonance.enabled
        ? sampleLfoWaveform(lfoMatrix.filterResonance.waveform, this.lfoResPhase) *
          lfoMatrix.filterResonance.amount *
          3.4
        : 0;

      const panMod = lfoMatrix.stereoPan.enabled
        ? sampleLfoWaveform(lfoMatrix.stereoPan.waveform, this.lfoPanPhase) *
          lfoMatrix.stereoPan.amount *
          0.68
        : 0;

      const wtMod = lfoMatrix.wavetableIndex.enabled
        ? sampleLfoWaveform(lfoMatrix.wavetableIndex.waveform, this.lfoWtPhase) *
          lfoMatrix.wavetableIndex.amount *
          0.42
        : 0;

      const effWt = clamp(baseWt + wtMod, 0, 1);

      // Sidechain recovery
      this.sidechainDuck += (1.0 - this.sidechainDuck) * 0.00028;

      // 1. Kick
      let kickSig = 0;
      if (this.kickEnv > 0.001) {
        const kickFreq = 44 + 115 * Math.pow(this.kickEnv, 2.6);
        this.kickPhase = (this.kickPhase + kickFreq / STREAM_SAMPLE_RATE) % 1;
        kickSig = Math.sin(this.kickPhase * Math.PI * 2) * this.kickEnv * 0.85;
        this.kickEnv *= kickDecay;
      }

      // 2. Snare
      let snareSig = 0;
      if (this.snareEnv > 0.001) {
        this.snareTonePhase = (this.snareTonePhase + 185 / STREAM_SAMPLE_RATE) % 1;
        const body = Math.sin(this.snareTonePhase * Math.PI * 2) * 0.25;
        snareSig = (body + white * 0.42) * this.snareEnv;
        this.snareEnv *= snareDecay;
      }

      // 3. Hat
      let hatSig = 0;
      if (this.hatEnv > 0.001) {
        hatSig = white * 0.22 * this.hatEnv;
        this.hatEnv *= this.hatDecayCoef;
      }

      const drumMix = kickSig + snareSig + hatSig;

      // 4. Bass (detuned dual osc + sub)
      let bassSig = 0;
      if (this.bassEnv > 0.002) {
        this.bassFreq += (this.bassTargetFreq - this.bassFreq) * 0.008;
        const dt1 = this.bassFreq / STREAM_SAMPLE_RATE;
        const dt2 = (this.bassFreq * (1 + (detuneRatio - 1) * 0.45)) / STREAM_SAMPLE_RATE;
        const dtSub = (this.bassFreq * 0.5) / STREAM_SAMPLE_RATE;
        this.bassPhase1 = (this.bassPhase1 + dt1) % 1;
        this.bassPhase2 = (this.bassPhase2 + dt2) % 1;
        this.bassSubPhase = (this.bassSubPhase + dtSub) % 1;
        const o1 = sampleOsc(p.osc1Wave, this.bassPhase1, dt1);
        const o2 = sampleOsc(p.osc2Wave, this.bassPhase2, dt2);
        const sub = Math.sin(this.bassSubPhase * Math.PI * 2) * subLvl * 0.85;
        bassSig = ((o1 + o2) * 0.24 + sub * 0.34) * this.bassEnv * this.sidechainDuck;
        this.bassEnv *= this.bassGate ? 0.99993 : 0.9989;
      }

      // 5. Lead ADSR + Wavetable Morphing
      if (this.leadStage === 'attack') {
        this.leadEnv += atkInc;
        if (this.leadEnv >= 1) {
          this.leadEnv = 1;
          this.leadStage = 'decay';
        }
      } else if (this.leadStage === 'decay') {
        this.leadEnv = sustainLvl + (this.leadEnv - sustainLvl) * decCoef;
        if (Math.abs(this.leadEnv - sustainLvl) < 0.002) {
          this.leadStage = 'sustain';
        }
      } else if (this.leadStage === 'release') {
        this.leadEnv *= relCoef;
        if (this.leadEnv < 0.001) {
          this.leadEnv = 0;
          this.leadStage = 'idle';
        }
      }

      let leadSig = 0;
      if (this.leadEnv > 0.001) {
        const dtL1 = this.leadFreq / STREAM_SAMPLE_RATE;
        const dtL2 = (this.leadFreq * detuneRatio) / STREAM_SAMPLE_RATE;
        this.leadPhase1 = (this.leadPhase1 + dtL1) % 1;
        this.leadPhase2 = (this.leadPhase2 + dtL2) % 1;
        const l1 = sampleWavetable(effWt, this.leadPhase1, dtL1);
        const l2 = sampleOsc(p.osc2Wave, this.leadPhase2, dtL2);
        leadSig = (l1 * 0.65 + l2 * 0.35) * 0.17 * this.leadEnv;
      }

      // 6. Pad polyphonic chord
      this.padEnv += (0.85 - this.padEnv) * 0.00018;
      let padL = 0;
      let padR = 0;
      for (let v = 0; v < this.padVoices.length; v++) {
        const pv = this.padVoices[v];
        const dtP = pv.freq / STREAM_SAMPLE_RATE;
        pv.phase = (pv.phase + dtP) % 1;
        const val = sampleOsc('sawtooth', pv.phase, dtP) * 0.075 * this.padEnv * this.sidechainDuck;
        const sideL = 0.5 - pv.panOffset * 0.4;
        const sideR = 0.5 + pv.panOffset * 0.4;
        padL += val * sideL;
        padR += val * sideR;
      }

      // 6b. Key-locked Granular Shimmer Grains
      let granL = 0;
      let granR = 0;
      for (let gi = 0; gi < this.grains.length; gi++) {
        const gr = this.grains[gi];
        if (!gr.active) continue;
        const progress = gr.ageSamples / gr.durSamples;
        if (progress >= 1) {
          gr.active = false;
          continue;
        }
        const hann = 0.5 * (1 - Math.cos(Math.PI * 2 * progress));
        gr.phase = (gr.phase + gr.freq / STREAM_SAMPLE_RATE) % 1;
        const sig = Math.sin(gr.phase * Math.PI * 2) * hann * 0.048 * this.sidechainDuck;
        const panNorm = clamp(gr.pan, -1, 1);
        granL += sig * (0.5 - panNorm * 0.38);
        granR += sig * (0.5 + panNorm * 0.38);
        gr.ageSamples += 1;
      }

      // Ambient BPM-locked tape flutter + vinyl noise
      this.tapeFlutterPhase = (this.tapeFlutterPhase + ((bpm / 60) * 0.5) / STREAM_SAMPLE_RATE) % 1;
      const tapeFlutter = 0.72 + 0.28 * Math.sin(this.tapeFlutterPhase * Math.PI * 2);
      this.noiseLp += (white - this.noiseLp) * 0.085;
      const noiseBed = this.noiseLp * Math.max(0.03, clamp(p.noiseLevel, 0, 0.35)) * 0.14 * tapeFlutter;

      // Apply LFO stereo pan modulation to lead pan gains
      const dynLeadPanL = clamp(this.leadPan.l * (1 - panMod * 0.45), 0.1, 1.25);
      const dynLeadPanR = clamp(this.leadPan.r * (1 + panMod * 0.45), 0.1, 1.25);

      // Spatial stem stereo sum (pre-filter synth + drums)
      const synthPreL =
        bassSig * this.bassPan.l +
        leadSig * dynLeadPanL +
        (padL + granL) * this.padPan.l * 1.4 +
        noiseBed;
      const synthPreR =
        bassSig * this.bassPan.r +
        leadSig * dynLeadPanR +
        (padR + granR) * this.padPan.r * 1.4 +
        noiseBed;

      // LFO + State Variable Filter
      const cutHz = clamp(this.effCutoff + cutMod, 160, 8800);
      const effQ = clamp(this.effResonance + resMod, 0.6, 12.0);
      const fCoef = Math.min(0.85, 2 * Math.sin((Math.PI * cutHz) / STREAM_SAMPLE_RATE));
      const qDamp = clamp(1 / Math.max(0.55, effQ * 0.5), 0.14, 1.35);

      const highL = synthPreL - this.svfLowL - qDamp * this.svfBandL;
      this.svfBandL += fCoef * highL;
      this.svfLowL += fCoef * this.svfBandL;

      const highR = synthPreR - this.svfLowR - qDamp * this.svfBandR;
      this.svfBandR += fCoef * highR;
      this.svfLowR += fCoef * this.svfBandR;

      let filtL = this.svfLowL;
      let filtR = this.svfLowR;
      if (p.filterType === 'bandpass') {
        filtL = this.svfBandL;
        filtR = this.svfBandR;
      } else if (p.filterType === 'highpass') {
        filtL = highL;
        filtR = highR;
      }

      // Soft analog drive + drum bus mix
      let dryL = Math.tanh(filtL * driveGain) * 0.72 + drumMix * this.drumsPan.l;
      let dryR = Math.tanh(filtR * driveGain) * 0.72 + drumMix * this.drumsPan.r;

      // Tempo-synced ping-pong delay
      const readIdx = (this.delayIdx - delaySamples + this.delayBufL.length) % this.delayBufL.length;
      const dL = this.delayBufL[readIdx];
      const dR = this.delayBufR[readIdx];
      this.delayBufL[this.delayIdx] = filtL * 0.65 + dR * 0.42;
      this.delayBufR[this.delayIdx] = filtR * 0.65 + dL * 0.42;
      this.delayIdx = (this.delayIdx + 1) % this.delayBufL.length;

      dryL += dL * delayMix * 0.55;
      dryR += dR * delayMix * 0.55;

      // Lightweight stereo comb hall reverb
      const revInL = filtL * 0.6 + snareSig * 0.35;
      const revInR = filtR * 0.6 + snareSig * 0.35;
      const c1L = this.combL1[this.combIdx1];
      const c2L = this.combL2[this.combIdx2];
      const c3L = this.combL3[this.combIdx3];
      const c1R = this.combR1[this.combIdx1];
      const c2R = this.combR2[this.combIdx2];
      const c3R = this.combR3[this.combIdx3];

      this.combLpL += ((c1L + c2L + c3L) * 0.33 - this.combLpL) * 0.45;
      this.combLpR += ((c1R + c2R + c3R) * 0.33 - this.combLpR) * 0.45;

      this.combL1[this.combIdx1] = revInL + c1L * 0.78;
      this.combL2[this.combIdx2] = revInL + c2L * 0.75;
      this.combL3[this.combIdx3] = revInL + c3L * 0.72;
      this.combR1[this.combIdx1] = revInR + c1R * 0.78;
      this.combR2[this.combIdx2] = revInR + c2R * 0.75;
      this.combR3[this.combIdx3] = revInR + c3R * 0.72;

      this.combIdx1 = (this.combIdx1 + 1) % this.combL1.length;
      this.combIdx2 = (this.combIdx2 + 1) % this.combL2.length;
      this.combIdx3 = (this.combIdx3 + 1) % this.combL3.length;

      outL[i] = dryL + this.combLpL * reverbMix * 0.55;
      outR[i] = dryR + this.combLpR * reverbMix * 0.55;
    }
  }
}

interface HttpWavClient {
  res: Response;
  closed: boolean;
}

interface HttpEncodedClient {
  res: Response;
  closed: boolean;
}

interface OggStreamClient {
  res: Response;
  proc: ChildProcessWithoutNullStreams | null;
  closed: boolean;
  restartAttempts: number;
  restartTimer: NodeJS.Timeout | null;
  restartExhausted: boolean;
  processStartedAt: number;
}

class StationStreamChannel {
  public readonly stationId: StationGenre;
  private readonly spawnEncoder: typeof spawn;
  private activeDeck: PatchSynthDeck;
  private outgoingDeck: PatchSynthDeck | null = null;
  private crossfadeRemaining = 0;

  private voiceQueue: Float32Array[] = [];
  private voiceCursor = 0;
  private musicDuckGain = 1.0;
  private musicQueue: Buffer[] = [];
  private musicCursorBytes = 0;
  private musicQueueBytes = 0;
  private musicGain = 0;
  private static readonly MAX_MUSIC_QUEUE_BYTES = STREAM_SAMPLE_RATE * STREAM_CHANNELS * 2 * 300;

  private ringChunks: Buffer[] = [];
  private ringBytes = 0;
  private totalSamplesRendered = 0;
  private lastComposedAt = Date.now();
  private lastRmsDb = -60;
  private lastPeakDb = -60;
  private silenceMonitor: StationSilenceMonitorState = createStationSilenceMonitorState();
  private droppedWavBlocks = 0;
  private droppedMp3Chunks = 0;
  private droppedOggChunks = 0;
  private skippedEncoderInputBlocks = 0;

  private wavClients = new Set<HttpWavClient>();
  private mp3Clients = new Set<HttpEncodedClient>();
  private mp3Encoder: ChildProcessWithoutNullStreams | null = null;
  private mp3FrameRing: Buffer[] = [];
  private mp3FrameRingBytes = 0;
  private mp3IdleTimer: NodeJS.Timeout | null = null;
  private mp3RestartTimer: NodeJS.Timeout | null = null;
  private mp3RestartAttempts = 0;
  private mp3EncoderRestartCount = 0;
  private mp3EncoderFailureCount = 0;
  private mp3RestartExhausted = false;
  private mp3EncoderStartedAt = 0;

  private oggClients = new Set<OggStreamClient>();
  private oggEncoderRestartCount = 0;
  private oggEncoderFailureCount = 0;
  private oggEncoderRecoveryExhaustedCount = 0;

  constructor(stationId: StationGenre, initialPatch: SynthPatch, spawnEncoder: typeof spawn) {
    this.stationId = stationId;
    this.spawnEncoder = spawnEncoder;
    this.activeDeck = new PatchSynthDeck(stationId, initialPatch, 0);
  }

  public recoverRenderState() {
    // Rebuild only transient synth state from the last known patch. Stream
    // listeners and encoder processes remain attached to this station channel.
    const patch = this.activeDeck.patch;
    const step = this.activeDeck.currentStep64;
    this.activeDeck = new PatchSynthDeck(this.stationId, patch, step);
    this.outgoingDeck = null;
    this.crossfadeRemaining = 0;
    this.voiceQueue = [];
    this.voiceCursor = 0;
    this.musicDuckGain = 1;
    this.lastComposedAt = Date.now();
  }

  public updatePatch(patch: SynthPatch) {
    if (patch.id === this.activeDeck.patch.id) {
      this.activeDeck.hotUpdatePatch(patch);
      return;
    }
    this.outgoingDeck = this.activeDeck;
    this.activeDeck = new PatchSynthDeck(
      this.stationId,
      patch,
      this.outgoingDeck.currentStep64
    );
    this.crossfadeRemaining = CROSSFADE_SAMPLES;
    this.lastComposedAt = Date.now();
  }

  public clearMusicQueue(): void {
    this.musicQueue = [];
    this.musicCursorBytes = 0;
    this.musicQueueBytes = 0;
  }

  public isMusicQueueIdle(): boolean {
    return this.musicQueue.length === 0 && this.musicCursorBytes === 0 && this.musicGain < 0.01;
  }

  public enqueueMusicPcm(pcm: Buffer): boolean {
    if (!Buffer.isBuffer(pcm) || pcm.length < 4 || pcm.length % 4 !== 0) return false;
    if (this.musicQueueBytes + pcm.length > StationStreamChannel.MAX_MUSIC_QUEUE_BYTES) return false;
    this.musicQueue.push(pcm);
    this.musicQueueBytes += pcm.length;
    return true;
  }

  public enqueueHostVoice(audioBase64: string, audioMimeType: string) {
    const decoded = decodeBase64AudioTo44kStereo(audioBase64, audioMimeType);
    if (!decoded || decoded.length === 0) return;
    if (this.voiceQueue.length > 4) {
      this.voiceQueue.shift();
    }
    this.voiceQueue.push(decoded);
  }

  public tickBlock(
    bufA_L: Float32Array,
    bufA_R: Float32Array,
    bufB_L: Float32Array,
    bufB_R: Float32Array
  ) {
    this.activeDeck.renderBlock(bufA_L, bufA_R, BLOCK_FRAMES);

    if (this.outgoingDeck && this.crossfadeRemaining > 0) {
      this.outgoingDeck.renderBlock(bufB_L, bufB_R, BLOCK_FRAMES);
      for (let i = 0; i < BLOCK_FRAMES; i++) {
        if (this.crossfadeRemaining > 0) {
          const t = 1 - this.crossfadeRemaining / CROSSFADE_SAMPLES;
          const gainIn = Math.sin(t * Math.PI * 0.5);
          const gainOut = Math.cos(t * Math.PI * 0.5);
          bufA_L[i] = bufA_L[i] * gainIn + bufB_L[i] * gainOut;
          bufA_R[i] = bufA_R[i] * gainIn + bufB_R[i] * gainOut;
          this.crossfadeRemaining -= 1;
        }
      }
      if (this.crossfadeRemaining <= 0) {
        this.outgoingDeck = null;
      }
    }

    const pcm = Buffer.allocUnsafe(BLOCK_FRAMES * 4);
    let sumSq = 0;
    let peak = 0;

    for (let i = 0; i < BLOCK_FRAMES; i++) {
      let voiceL = 0;
      let voiceR = 0;
      let hasVoice = false;

      if (this.voiceQueue.length > 0) {
        const head = this.voiceQueue[0];
        if (this.voiceCursor + 1 < head.length) {
          voiceL = head[this.voiceCursor];
          voiceR = head[this.voiceCursor + 1];
          this.voiceCursor += 2;
          hasVoice = true;
        } else {
          this.voiceQueue.shift();
          this.voiceCursor = 0;
        }
      }

      let trackL = 0;
      let trackR = 0;
      const musicHead = this.musicQueue[0];
      if (musicHead) {
        if (this.musicCursorBytes + 4 <= musicHead.length) {
          trackL = musicHead.readInt16LE(this.musicCursorBytes) / 32768;
          trackR = musicHead.readInt16LE(this.musicCursorBytes + 2) / 32768;
          this.musicCursorBytes += 4;
        } else {
          this.musicQueue.shift();
          this.musicQueueBytes -= musicHead.length;
          this.musicCursorBytes = 0;
        }
      }
      const hasMusic = this.musicQueue.length > 0;
      const targetMusicGain = hasMusic || (musicHead && this.musicCursorBytes > 0) ? 0.92 : 0;
      this.musicGain += (targetMusicGain - this.musicGain) * (targetMusicGain > this.musicGain ? 0.002 : 0.0008);

      const targetDuck = hasVoice ? 0.32 : 1.0;
      this.musicDuckGain += (targetDuck - this.musicDuckGain) * 0.0025;
      const synthGain = this.musicGain > 0.02 ? 0.22 : 1.0;
      const mixL = Math.tanh((bufA_L[i] * synthGain * this.musicDuckGain + trackL * this.musicGain + voiceL * 0.92) * 0.85);
      const mixR = Math.tanh((bufA_R[i] * synthGain * this.musicDuckGain + trackR * this.musicGain + voiceR * 0.92) * 0.85);

      const sL = Math.max(-32767, Math.min(32767, Math.round(mixL * 32767)));
      const sR = Math.max(-32767, Math.min(32767, Math.round(mixR * 32767)));
      pcm.writeInt16LE(sL, i * 4);
      pcm.writeInt16LE(sR, i * 4 + 2);

      const absL = Math.abs(mixL);
      const absR = Math.abs(mixR);
      if (absL > peak) peak = absL;
      if (absR > peak) peak = absR;
      sumSq += mixL * mixL + mixR * mixR;
    }

    this.totalSamplesRendered += BLOCK_FRAMES;
    const rms = Math.sqrt(sumSq / (BLOCK_FRAMES * 2));
    this.lastRmsDb = Number(Math.max(-60, 20 * Math.log10(Math.max(1e-4, rms))).toFixed(1));
    this.lastPeakDb = Number(Math.max(-60, 20 * Math.log10(Math.max(1e-4, peak))).toFixed(1));
    this.silenceMonitor = updateStationSilenceMonitor(this.silenceMonitor, this.lastRmsDb);

    // Push into rolling PCM pre-roll buffer
    this.ringChunks.push(pcm);
    this.ringBytes += pcm.length;
    while (this.ringBytes > RING_BYTE_CAPACITY && this.ringChunks.length > 1) {
      const removed = this.ringChunks.shift();
      if (removed) this.ringBytes -= removed.length;
    }

    // Fan out to raw WAV HTTP clients
    for (const client of this.wavClients) {
      if (client.closed || client.res.destroyed || client.res.writableEnded) {
        this.wavClients.delete(client);
        continue;
      }
      if (client.res.writableLength < MAX_CLIENT_QUEUE_BYTES) {
        client.res.write(pcm);
      } else {
        this.droppedWavBlocks += 1;
      }
    }

    // Feed shared MP3 encoder if active
    if (this.mp3Encoder && !this.mp3Encoder.killed && this.mp3Encoder.stdin.writable) {
      if (this.mp3Encoder.stdin.writableLength < MAX_CLIENT_QUEUE_BYTES) {
        this.mp3Encoder.stdin.write(pcm);
      } else {
        this.skippedEncoderInputBlocks += 1;
      }
    }

    // Feed Ogg/Opus HTTP clients
    for (const oggClient of this.oggClients) {
      if (oggClient.closed || oggClient.res.destroyed || oggClient.res.writableEnded) {
        this.oggClients.delete(oggClient);
        continue;
      }
      const encoder = oggClient.proc;
      if (!encoder || !encoder.stdin.writable) continue;
      if (encoder.stdin.writableLength < MAX_CLIENT_QUEUE_BYTES) {
        encoder.stdin.write(pcm);
      } else {
        this.skippedEncoderInputBlocks += 1;
      }
    }
  }

  private getPreRollPcm(maxBytes = 176400): Buffer {
    if (this.ringChunks.length === 0) return Buffer.alloc(0);
    const merged = Buffer.concat(this.ringChunks);
    if (merged.length <= maxBytes) return merged;
    return merged.subarray(merged.length - maxBytes);
  }

  private startOggEncoder(client: OggStreamClient) {
    if (client.closed || client.res.destroyed || client.res.writableEnded) return;
    const proc = this.spawnEncoder(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error',
        '-f', 's16le', '-ar', String(STREAM_SAMPLE_RATE),
        '-ac', String(STREAM_CHANNELS), '-i', 'pipe:0',
        '-c:a', 'libopus', '-b:a', '128k',
        '-f', 'ogg', '-page_duration', '40000',
        '-flush_packets', '1', 'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    client.proc = proc;
    client.processStartedAt = Date.now();

    proc.stdout.on('data', (chunk: Buffer) => {
      // Ignore late output from an encoder that has already failed or been replaced.
      if (!isCurrentEncoderProcess(client.proc, proc, client.closed) || client.res.destroyed || client.res.writableEnded) return;
      if (hasEncoderBeenStable(client.processStartedAt, Date.now())) {
        client.restartAttempts = 0;
        client.restartExhausted = false;
      }
      if (client.res.writableLength < MAX_CLIENT_QUEUE_BYTES) {
        client.res.write(chunk);
      } else {
        this.droppedOggChunks += 1;
      }
    });
    proc.stderr.on('data', (buffer: Buffer) => {
      const message = buffer.toString().trim();
      if (message) console.warn(`[Stream OGG ${this.stationId}] ${message.slice(0, 160)}`);
    });
    let failureHandled = false;
    const handleFailure = (reason: string) => {
      if (!shouldHandleEncoderFailure(client.proc === proc, failureHandled, client.closed)) return;
      failureHandled = true;
      client.proc = null;
      try { if (!proc.killed) proc.kill('SIGTERM'); } catch { /* Process may already have exited. */ }
      this.oggEncoderFailureCount += 1;
      const recoveryDecision = decideEncoderRecovery(client.closed ? 0 : 1, client.restartAttempts);
      if (recoveryDecision === 'no-listeners') return;
      if (recoveryDecision === 'exhausted') {
        client.restartExhausted = true;
        this.oggEncoderRecoveryExhaustedCount += 1;
        client.closed = true;
        this.oggClients.delete(client);
        if (!client.res.destroyed && !client.res.writableEnded) client.res.end();
        console.error(`[Stream OGG ${this.stationId}] encoder recovery exhausted: ${reason.slice(0, 160)}`);
        return;
      }
      client.restartAttempts += 1;
      this.oggEncoderRestartCount += 1;
      const delayMs = calculateBroadcastRetryDelay(client.restartAttempts);
      client.restartTimer = setTimeout(() => {
        client.restartTimer = null;
        if (!client.closed && !client.res.destroyed && !client.res.writableEnded) {
          this.startOggEncoder(client);
        }
      }, delayMs);
      console.warn(`[Stream OGG ${this.stationId}] encoder failed; retry ${client.restartAttempts}/5 scheduled in ${delayMs}ms.`);
    };
    proc.on('error', (error: Error) => {
      handleFailure(error.message);
    });
    proc.stdin.on('error', (error: Error) => {
      handleFailure(`encoder input: ${error.message}`);
    });
    proc.stdout.on('error', (error: Error) => {
      handleFailure(`encoder output: ${error.message}`);
    });
    proc.on('exit', (code, signal) => {
      handleFailure(`exit code=${code}, signal=${signal ?? 'none'}`);
    });
    const preRoll = this.getPreRollPcm(STREAM_SAMPLE_RATE * 4 * 1.2);
    if (preRoll.length > 0 && proc.stdin.writable) {
      try {
        proc.stdin.write(preRoll);
      } catch (error) {
        handleFailure(error instanceof Error ? error.message : 'pre-roll input failed');
      }
    }
  }

  private ensureMp3Encoder() {
    if (this.mp3IdleTimer) {
      clearTimeout(this.mp3IdleTimer);
      this.mp3IdleTimer = null;
    }
    if (this.mp3Encoder && !this.mp3Encoder.killed) return;

    const proc = this.spawnEncoder(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        's16le',
        '-ar',
        String(STREAM_SAMPLE_RATE),
        '-ac',
        String(STREAM_CHANNELS),
        '-i',
        'pipe:0',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        '-write_xing',
        '0',
        '-f',
        'mp3',
        '-flush_packets',
        '1',
        'pipe:1',
      ],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );

    this.mp3Encoder = proc;
    this.mp3EncoderStartedAt = Date.now();
    this.mp3FrameRing = [];
    this.mp3FrameRingBytes = 0;

    let failureHandled = false;
    const handleFailure = (reason: string) => {
      if (!shouldHandleEncoderFailure(this.mp3Encoder === proc, failureHandled)) return;
      failureHandled = true;
      this.mp3Encoder = null;
      this.mp3EncoderFailureCount += 1;
      try {
        if (!proc.killed) proc.kill('SIGTERM');
      } catch {
        // Process may already have exited or failed to spawn.
      }
      const recoveryDecision = decideEncoderRecovery(this.mp3Clients.size, this.mp3RestartAttempts);
      if (recoveryDecision === 'no-listeners') return;
      if (recoveryDecision === 'exhausted') {
        this.mp3RestartExhausted = true;
        // Do not leave listeners connected indefinitely to a stream that can no longer recover.
        for (const client of this.mp3Clients) {
          client.closed = true;
          if (!client.res.destroyed && !client.res.writableEnded) client.res.end();
        }
        this.mp3Clients.clear();
        this.mp3FrameRing = [];
        this.mp3FrameRingBytes = 0;
        console.error(`[Stream MP3 ${this.stationId}] encoder recovery exhausted: ${reason.slice(0, 160)}`);
        return;
      }
      this.mp3RestartAttempts += 1;
      this.mp3EncoderRestartCount += 1;
      const delayMs = calculateBroadcastRetryDelay(this.mp3RestartAttempts);
      if (this.mp3RestartTimer) clearTimeout(this.mp3RestartTimer);
      this.mp3RestartTimer = setTimeout(() => {
        this.mp3RestartTimer = null;
        if (this.mp3Clients.size > 0 && !this.mp3Encoder) this.ensureMp3Encoder();
      }, delayMs);
      console.warn(`[Stream MP3 ${this.stationId}] encoder failed; retry ${this.mp3RestartAttempts}/5 scheduled in ${delayMs}ms.`);
    };

    proc.stdout.on('data', (chunk: Buffer) => {
      // A failed process may still flush buffered stdout after recovery has started.
      // Never mix stale encoder frames into the replacement stream.
      if (!isCurrentEncoderProcess(this.mp3Encoder, proc)) return;
      if (hasEncoderBeenStable(this.mp3EncoderStartedAt, Date.now())) {
        this.mp3RestartAttempts = 0;
        this.mp3RestartExhausted = false;
      }
      this.mp3FrameRing.push(chunk);
      this.mp3FrameRingBytes += chunk.length;
      while (this.mp3FrameRingBytes > 24576 && this.mp3FrameRing.length > 1) {
        const dropped = this.mp3FrameRing.shift();
        if (dropped) this.mp3FrameRingBytes -= dropped.length;
      }

      for (const client of this.mp3Clients) {
        if (client.closed || client.res.destroyed || client.res.writableEnded) {
          this.mp3Clients.delete(client);
          continue;
        }
        if (client.res.writableLength < MAX_CLIENT_QUEUE_BYTES) {
          client.res.write(chunk);
        } else {
          this.droppedMp3Chunks += 1;
        }
      }
    });

    proc.stderr.on('data', (errBuf: Buffer) => {
      const msg = errBuf.toString().trim();
      if (msg) console.warn(`[Stream MP3 ${this.stationId}] ${msg.slice(0, 160)}`);
    });
    proc.on('error', (error: Error) => handleFailure(error.message));
    proc.stdin.on('error', (error: Error) => handleFailure(`encoder input: ${error.message}`));
    proc.stdout.on('error', (error: Error) => handleFailure(`encoder output: ${error.message}`));
    proc.on('exit', (code, signal) => {
      handleFailure(`exit code=${code}, signal=${signal ?? 'none'}`);
    });

    // Feed pre-roll only after all process and stream failure handlers are attached.
    const preRoll = this.getPreRollPcm(STREAM_SAMPLE_RATE * 4 * 1.5);
    if (preRoll.length > 0 && proc.stdin.writable) {
      try {
        proc.stdin.write(preRoll);
      } catch (error) {
        handleFailure(error instanceof Error ? error.message : 'pre-roll input failed');
      }
    }
  }

  private scheduleMp3IdleCheck() {
    if (this.mp3Clients.size > 0 || this.mp3IdleTimer) return;
    this.mp3IdleTimer = setTimeout(() => {
      this.mp3IdleTimer = null;
      if (this.mp3Clients.size === 0 && this.mp3Encoder && !this.mp3Encoder.killed) {
        try {
          this.mp3Encoder.stdin.end();
          this.mp3Encoder.kill('SIGTERM');
        } catch {
          // Ignore shutdown errors
        }
        this.mp3Encoder = null;
        this.mp3FrameRing = [];
        this.mp3FrameRingBytes = 0;
      }
    }, 8000);
  }

  public attachHttpClient(
    req: Request,
    res: Response,
    format: StreamFormat,
    stationName: string,
    genreLabel: string
  ) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('icy-name', `${stationName} · Aetheris Hybrid Radio`);
    res.setHeader('icy-genre', genreLabel);
    res.setHeader('icy-sr', String(STREAM_SAMPLE_RATE));
    res.setHeader('X-Aetheris-Station', this.stationId);
    res.setHeader('X-Aetheris-Patch', this.activeDeck.patch.title);

    if (format === 'wav') {
      res.status(200);
      res.setHeader('Content-Type', 'audio/wav');
      res.write(createStreamingWavHeader());
      const preRoll = this.getPreRollPcm(STREAM_SAMPLE_RATE * 4 * 1.2);
      if (preRoll.length > 0) res.write(preRoll);

      const client: HttpWavClient = { res, closed: false };
      this.wavClients.add(client);
      res.on('close', () => {
        client.closed = true;
        this.wavClients.delete(client);
      });
      return;
    }

    if (format === 'ogg') {
      res.status(200);
      res.setHeader('Content-Type', 'audio/ogg');
      res.setHeader('icy-br', '128');
      // Streaming clients must receive headers even if the encoder needs time
      // to start or immediately enters its bounded recovery path.
      res.flushHeaders();

      const oggClient: OggStreamClient = {
        res, proc: null, closed: false, restartAttempts: 0,
        restartTimer: null, restartExhausted: false, processStartedAt: 0,
      };
      this.oggClients.add(oggClient);
      this.startOggEncoder(oggClient);

      const cleanup = () => {
        if (oggClient.closed) return;
        oggClient.closed = true;
        this.oggClients.delete(oggClient);
        if (oggClient.restartTimer) {
          clearTimeout(oggClient.restartTimer);
          oggClient.restartTimer = null;
        }
        const activeProc = oggClient.proc;
        oggClient.proc = null;
        if (activeProc) {
          try {
            if (activeProc.stdin.writable) activeProc.stdin.end();
            if (!activeProc.killed) activeProc.kill('SIGTERM');
          } catch {
            // Ignore process teardown races.
          }
        }
      };

      res.on('close', cleanup);
      return;
    }

    // Default: MP3 (192kbps CBR via shared station ffmpeg encoder)
    res.status(200);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('icy-br', '192');
    // Do not make listener connection depend on the first successful encoder
    // output; send stream headers before starting or recovering the encoder.
    res.flushHeaders();

    if (this.mp3Clients.size === 0 && this.mp3RestartExhausted) {
      this.mp3RestartAttempts = 0;
      this.mp3RestartExhausted = false;
    }
    this.ensureMp3Encoder();
    const client: HttpEncodedClient = { res, closed: false };

    if (this.mp3FrameRing.length > 0) {
      const merged = Buffer.concat(this.mp3FrameRing);
      // Align start to MP3 sync header (0xFF 0xE0+)
      let syncIdx = 0;
      for (let i = 0; i < merged.length - 1; i++) {
        if (merged[i] === 0xff && (merged[i + 1] & 0xe0) === 0xe0) {
          syncIdx = i;
          break;
        }
      }
      if (syncIdx < merged.length) {
        res.write(merged.subarray(syncIdx));
      }
    }

    this.mp3Clients.add(client);
    res.on('close', () => {
      client.closed = true;
      this.mp3Clients.delete(client);
      // A shared encoder has no recovery work to do without listeners. Cancel
      // pending retries now so a later listener starts with a clean retry budget.
      if (this.mp3Clients.size === 0) {
        if (this.mp3RestartTimer) {
          clearTimeout(this.mp3RestartTimer);
          this.mp3RestartTimer = null;
        }
        this.mp3RestartAttempts = 0;
        // Preserve exhaustion telemetry until a fresh listener explicitly
        // starts a new encoder cycle in attachMp3Client().
      }
      this.scheduleMp3IdleCheck();
    });
  }

  public stop() {
    if (this.mp3RestartTimer) {
      clearTimeout(this.mp3RestartTimer);
      this.mp3RestartTimer = null;
    }
    if (this.mp3IdleTimer) {
      clearTimeout(this.mp3IdleTimer);
      this.mp3IdleTimer = null;
    }

    for (const client of this.wavClients) {
      client.closed = true;
      if (!client.res.destroyed && !client.res.writableEnded) client.res.end();
    }
    this.wavClients.clear();

    for (const client of this.mp3Clients) {
      client.closed = true;
      if (!client.res.destroyed && !client.res.writableEnded) client.res.end();
    }
    this.mp3Clients.clear();

    for (const client of this.oggClients) {
      client.closed = true;
      if (client.restartTimer) clearTimeout(client.restartTimer);
      const activeProc = client.proc;
      client.proc = null;
      try {
        if (activeProc?.stdin.writable) activeProc.stdin.end();
        if (activeProc && !activeProc.killed) activeProc.kill('SIGTERM');
      } catch {
        // Ignore process teardown races.
      }
      if (!client.res.destroyed && !client.res.writableEnded) client.res.end();
    }
    this.oggClients.clear();

    if (this.mp3Encoder) {
      try {
        if (this.mp3Encoder.stdin.writable) this.mp3Encoder.stdin.end();
        if (!this.mp3Encoder.killed) this.mp3Encoder.kill('SIGTERM');
      } catch {
        // Ignore process teardown races.
      }
      this.mp3Encoder = null;
    }

    this.mp3FrameRing = [];
    this.mp3FrameRingBytes = 0;
  }

  public getSilenceStatus(): StationSilenceMonitorState {
    return { ...this.silenceMonitor };
  }

  public getHttpListenerCount(): number {
    return this.wavClients.size + this.mp3Clients.size + this.oggClients.size;
  }

  public getDeliveryHealth() {
    return {
      droppedWavBlocks: this.droppedWavBlocks,
      droppedMp3Chunks: this.droppedMp3Chunks,
      droppedOggChunks: this.droppedOggChunks,
      skippedEncoderInputBlocks: this.skippedEncoderInputBlocks,
      mp3EncoderRestartCount: this.mp3EncoderRestartCount,
      mp3EncoderFailureCount: this.mp3EncoderFailureCount,
      mp3RestartAttempts: this.mp3RestartAttempts,
      mp3RestartExhausted: this.mp3RestartExhausted,
      oggEncoderRestartCount: this.oggEncoderRestartCount,
      oggEncoderFailureCount: this.oggEncoderFailureCount,
      oggEncoderRecoveryExhaustedCount: this.oggEncoderRecoveryExhaustedCount,
      sustainedAudioSilence: this.silenceMonitor.sustainedSilence,
      consecutiveSilentBlocks: this.silenceMonitor.silentBlocks,
      consecutiveAudibleBlocks: this.silenceMonitor.audibleBlocks,
      oggEncoderRestartingListeners: [...this.oggClients].filter((client) => !client.closed && client.proc === null && client.restartTimer !== null).length,
    };
  }

  public getTelemetry(): StationStreamTelemetry {
    const step64 = this.activeDeck.currentStep64;
    return {
      stationId: this.stationId,
      sampleRate: STREAM_SAMPLE_RATE,
      channels: STREAM_CHANNELS,
      patchId: this.activeDeck.patch.id,
      patchTitle: this.activeDeck.patch.title,
      bpm: this.activeDeck.patch.bpm,
      rmsDb: this.lastRmsDb,
      peakDb: this.lastPeakDb,
      activeHttpListeners: this.getHttpListenerCount(),
      totalSecondsRendered: Math.floor(this.totalSamplesRendered / STREAM_SAMPLE_RATE),
      crossfading: this.crossfadeRemaining > 0,
      voiceActive: this.voiceQueue.length > 0,
      mp3EncoderActive: Boolean(this.mp3Encoder && !this.mp3Encoder.killed),
      oggEncoderActive: [...this.oggClients].some((client) => Boolean(client.proc && !client.proc.killed)),
      bar: Math.floor(step64 / 16) % 4,
      step: step64 % 16,
      lastComposedAt: this.lastComposedAt,
    };
  }
}

export class AudioStreamPipeline {
  private channels = new Map<StationGenre, StationStreamChannel>();
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private nextTickMs = 0;
  private schedulerTickCount = 0;
  private schedulerMissedTickCount = 0;
  private schedulerLastTickAt = 0;
  private schedulerMaxLagMs = 0;
  private stationTickHealth = new Map<StationGenre, StationRenderHealth>();
  private stationRenderRecoveryAttempts = new Map<StationGenre, number>();
  private stationSilenceRecoveryAttempts = new Set<StationGenre>();

  private readonly scratchAL = new Float32Array(BLOCK_FRAMES);
  private readonly scratchAR = new Float32Array(BLOCK_FRAMES);
  private readonly scratchBL = new Float32Array(BLOCK_FRAMES);
  private readonly scratchBR = new Float32Array(BLOCK_FRAMES);
  private readonly spawnEncoder: typeof spawn;

  constructor(initialPatches: Record<StationGenre, SynthPatch>, spawnEncoder: typeof spawn = spawn) {
    this.spawnEncoder = spawnEncoder;
    for (const [stationId, patch] of Object.entries(initialPatches)) {
      if (patch) {
        this.channels.set(stationId, new StationStreamChannel(stationId, patch, this.spawnEncoder));
      }
    }
  }

  public clearMusicQueue(stationId: StationGenre): void {
    this.channels.get(stationId)?.clearMusicQueue();
  }

  public isMusicQueueIdle(stationId: StationGenre): boolean {
    return this.channels.get(stationId)?.isMusicQueueIdle() ?? false;
  }

  /** Queue already-decoded 44.1kHz stereo signed-16 PCM for the station music mixer. */
  public enqueueMusicPcm(stationId: StationGenre, pcm: Buffer): boolean {
    const channel = this.channels.get(stationId);
    return channel ? channel.enqueueMusicPcm(pcm) : false;
  }

  public hasChannel(stationId: StationGenre): boolean {
    return this.channels.has(stationId);
  }

  public addChannel(stationId: StationGenre, initialPatch: SynthPatch) {
    if (!this.channels.has(stationId)) {
      this.channels.set(stationId, new StationStreamChannel(stationId, initialPatch, this.spawnEncoder));
    } else {
      this.channels.get(stationId)?.updatePatch(initialPatch);
    }
  }

  public start() {
    if (this.running) return;
    this.running = true;
    this.nextTickMs = Date.now();
    this.scheduleNextTick();
  }

  public stop() {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const channel of this.channels.values()) channel.stop();
  }

  private scheduleNextTick() {
    if (!this.running) return;
    const now = Date.now();
    let ticksDue = 0;
    while (this.nextTickMs <= now && ticksDue < 2) {
      const tickLagMs = Math.max(0, now - this.nextTickMs);
      this.schedulerMaxLagMs = Math.max(this.schedulerMaxLagMs, tickLagMs);
      if (tickLagMs > BLOCK_MS) this.schedulerMissedTickCount += 1;
      this.schedulerTickCount += 1;
      this.schedulerLastTickAt = now;
      for (const [stationId, channel] of this.channels.entries()) {
        try {
          channel.tickBlock(
            this.scratchAL,
            this.scratchAR,
            this.scratchBL,
            this.scratchBR
          );
          const deliveryHealth = channel.getDeliveryHealth();
          if (shouldRecoverSilentStation(
            deliveryHealth.sustainedAudioSilence,
            channel.getTelemetry().activeHttpListeners,
            this.stationSilenceRecoveryAttempts.has(stationId),
          )) {
            if (!this.stationSilenceRecoveryAttempts.has(stationId)) {
              this.stationSilenceRecoveryAttempts.add(stationId);
              channel.recoverRenderState();
              console.warn(`[Stream ${stationId}] rebuilt synth state after sustained silent output with active listeners.`);
            }
          } else if (!deliveryHealth.sustainedAudioSilence) {
            this.stationSilenceRecoveryAttempts.delete(stationId);
          }
          const health = this.stationTickHealth.get(stationId);
          if (health) {
            this.stationTickHealth.set(
              stationId,
              recordStationRenderOutcome(health, { type: 'success' }).health,
            );
          }
          this.stationRenderRecoveryAttempts.delete(stationId);
        } catch (error) {
          const outcome = recordStationRenderOutcome(
            this.stationTickHealth.get(stationId) ?? null,
            {
              type: 'failure',
              at: now,
              reason: error instanceof Error ? error.message : 'Unknown station render failure',
            },
          );
          this.stationTickHealth.set(stationId, outcome.health);
          const recoveryAttempts = this.stationRenderRecoveryAttempts.get(stationId) ?? 0;
          if (shouldRecoverStationRender(outcome.health.consecutiveFailures, recoveryAttempts)) {
            this.stationRenderRecoveryAttempts.set(stationId, recoveryAttempts + 1);
            try {
              channel.recoverRenderState();
              console.warn(`[Stream ${stationId}] rebuilt synth state after ${outcome.health.consecutiveFailures} consecutive render failures.`);
            } catch (recoveryError) {
              console.error(`[Stream ${stationId}] synth state recovery failed: ${recoveryError instanceof Error ? recoveryError.message.slice(0, 160) : 'unknown recovery error'}`);
            }
          }
          if (outcome.shouldLog) {
            console.error(`[Stream ${stationId}] station render tick failed (${outcome.health.consecutiveFailures} consecutive): ${outcome.health.lastError}`);
          }
          // A single station fault must not abort the shared scheduler or starve other stations.
          this.scratchAL.fill(0);
          this.scratchAR.fill(0);
          this.scratchBL.fill(0);
          this.scratchBR.fill(0);
        }
      }
      this.nextTickMs += BLOCK_MS;
      ticksDue += 1;
    }

    if (now - this.nextTickMs > BLOCK_MS * 4) {
      this.nextTickMs = now + BLOCK_MS;
    }

    const delayMs = Math.max(4, this.nextTickMs - Date.now());
    this.timer = setTimeout(() => this.scheduleNextTick(), delayMs);
  }

  public updateStationPatch(stationId: StationGenre, patch: SynthPatch) {
    this.channels.get(stationId)?.updatePatch(patch);
  }

  public enqueueHostVoice(
    stationId: StationGenre,
    audioBase64: string,
    audioMimeType: string
  ) {
    this.channels.get(stationId)?.enqueueHostVoice(audioBase64, audioMimeType);
  }

  public attachHttpStream(
    stationId: StationGenre,
    req: Request,
    res: Response,
    format: StreamFormat,
    stationName: string,
    genreLabel: string
  ) {
    const channel = this.channels.get(stationId);
    if (!channel) {
      res.status(404).json({ error: 'Unknown radio station channel.' });
      return;
    }
    channel.attachHttpClient(req, res, format, stationName, genreLabel);
  }

  public getOperationalStatus() {
    const telemetry = this.getTelemetryMap();
    const stationIds = Object.keys(telemetry) as StationGenre[];
    return {
      running: this.running,
      channelCount: this.channels.size,
      scheduler: {
        tickCount: this.schedulerTickCount,
        missedTickCount: this.schedulerMissedTickCount,
        lastTickAt: this.schedulerLastTickAt || null,
        maxObservedLagMs: this.schedulerMaxLagMs,
      },
      totalHttpListeners: this.getTotalHttpListeners(),
      renderedStationCount: stationIds.filter((id) => telemetry[id].totalSecondsRendered > 0).length,
      stations: stationIds.map((stationId) => {
        const station = telemetry[stationId];
        return {
          stationId,
          rendered: station.totalSecondsRendered > 0,
          totalSecondsRendered: station.totalSecondsRendered,
          listeners: station.activeHttpListeners,
          mp3EncoderActive: station.mp3EncoderActive,
          oggEncoderActive: station.oggEncoderActive,
          rmsDb: station.rmsDb,
          peakDb: station.peakDb,
          audioSilent: isStationAudioSilent(station.rmsDb),
          sustainedAudioSilence: this.channels.get(stationId)?.getSilenceStatus().sustainedSilence ?? false,
          consecutiveSilentBlocks: this.channels.get(stationId)?.getSilenceStatus().silentBlocks ?? 0,
          delivery: this.channels.get(stationId)?.getDeliveryHealth() ?? null,
          renderHealth: this.stationTickHealth.get(stationId) ?? {
            totalFailures: 0,
            consecutiveFailures: 0,
            lastFailureAt: null,
            lastLoggedAt: null,
            lastError: null,
          },
        };
      }),
    };
  }

  public getTotalHttpListeners(): number {
    let total = 0;
    for (const channel of this.channels.values()) {
      total += channel.getHttpListenerCount();
    }
    return total;
  }

  public getHttpListenerCounts(): Record<StationGenre, number> {
    const counts: Record<StationGenre, number> = {};
    for (const [id, channel] of this.channels.entries()) {
      counts[id] = channel.getHttpListenerCount();
    }
    return counts;
  }

  public getTelemetryMap(): Record<StationGenre, StationStreamTelemetry> {
    const map: Record<StationGenre, StationStreamTelemetry> = {};
    for (const [id, channel] of this.channels.entries()) {
      map[id] = channel.getTelemetry();
    }
    return map;
  }
}
