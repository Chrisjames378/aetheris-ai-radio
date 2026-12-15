import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalDjPlaybackEngine, buildLocalDjAppendSchedule, buildLocalDjSchedule, calculatePlaybackRmsGain, normalizeDjMasterVolume } from '../src/lib/localDjPlayback.ts';

test('schedules continuous playback with bounded equal-power overlap offsets', () => {
  const schedule = buildLocalDjSchedule([
    { id: 'one', durationSeconds: 100, gain: 1 },
    { id: 'two', durationSeconds: 80, gain: 0.8 },
    { id: 'three', durationSeconds: 60, gain: 1.2 },
  ], 8);
  assert.equal(schedule[0].startOffsetSeconds, 0);
  assert.equal(schedule[1].startOffsetSeconds, 92);
  assert.equal(schedule[2].startOffsetSeconds, 164);
  assert.equal(schedule[1].overlapSeconds, 8);
  assert.equal(schedule[2].overlapSeconds, 8);
});

test('limits overlap to one quarter of the shorter adjacent track', () => {
  const schedule = buildLocalDjSchedule([
    { id: 'one', durationSeconds: 12, gain: 1 },
    { id: 'two', durationSeconds: 20, gain: 1 },
  ], 12);
  assert.equal(schedule[1].overlapSeconds, 3);
  assert.equal(schedule[1].startOffsetSeconds, 9);
});

test('rejects unsafe queue sizes, duration, overlap and gain', () => {
  assert.throws(() => buildLocalDjSchedule([], 5));
  assert.throws(() => buildLocalDjSchedule(Array.from({length:9},(_,i)=>({id:String(i),durationSeconds:10,gain:1})),5));
  assert.throws(() => buildLocalDjSchedule([{id:'long',durationSeconds:301,gain:1}],5));
  assert.throws(() => buildLocalDjSchedule([{id:'bad',durationSeconds:10,gain:20}],5));
  assert.throws(() => buildLocalDjSchedule([{id:'one',durationSeconds:10,gain:1}],13));
});

test('RMS gain targets are bounded and silence remains unchanged', () => {
  const quiet = new Float32Array(1024).fill(0.01);
  const gain = calculatePlaybackRmsGain([quiet]);
  assert.ok(gain > 1);
  assert.ok(gain <= 10 ** (6/20));
  assert.equal(calculatePlaybackRmsGain([new Float32Array(32)]),1);
});

test('peak protection overrides a requested boost', () => {
  const loud = new Float32Array(1024).fill(0.8);
  const gain = calculatePlaybackRmsGain([loud]);
  assert.ok(gain < 1);
  assert.ok(0.8 * gain <= 0.950001);
});

test('master volume is clamped to safe range and rejects non-finite values', () => {
  assert.equal(normalizeDjMasterVolume(-1),0);
  assert.equal(normalizeDjMasterVolume(0.45),0.45);
  assert.equal(normalizeDjMasterVolume(2),1);
  assert.throws(()=>normalizeDjMasterVolume(Number.NaN));
});


test('appends tracks after the current tail with a bounded crossfade', () => {
  const current = buildLocalDjSchedule([
    { id: 'one', durationSeconds: 100, gain: 1 },
    { id: 'two', durationSeconds: 80, gain: 0.8 },
  ], 8);
  const appended = buildLocalDjAppendSchedule(current, [
    { id: 'three', durationSeconds: 60, gain: 1.1 },
    { id: 'four', durationSeconds: 90, gain: 0.9 },
  ], 8);
  assert.equal(appended[0].startOffsetSeconds, 164);
  assert.equal(appended[0].overlapSeconds, 8);
  assert.equal(appended[1].startOffsetSeconds, 216);
  assert.equal(appended[1].overlapSeconds, 8);
});

test('append schedule rejects duplicates, oversized sessions and missing active schedules', () => {
  const current = buildLocalDjSchedule([{ id: 'one', durationSeconds: 60, gain: 1 }]);
  assert.throws(() => buildLocalDjAppendSchedule([], [{ id: 'two', durationSeconds: 60, gain: 1 }]));
  assert.throws(() => buildLocalDjAppendSchedule(current, [{ id: 'one', durationSeconds: 60, gain: 1 }]));
  const full = buildLocalDjSchedule(Array.from({ length: 8 }, (_, index) => ({ id: String(index), durationSeconds: 60, gain: 1 })));
  assert.throws(() => buildLocalDjAppendSchedule(full, [{ id: 'ninth', durationSeconds: 60, gain: 1 }]));
  assert.deepEqual(buildLocalDjAppendSchedule(current, []), []);
});


class FakeAudioParam {
  value = 1;
  setValueAtTime(value: number) { this.value = value; }
  setTargetAtTime(value: number) { this.value = value; }
  setValueCurveAtTime() {}
  linearRampToValueAtTime(value: number) { this.value = value; }
}
class FakeAudioGain {
  gain = new FakeAudioParam();
  connect() {}
  disconnect() {}
}
class FakeAudioSource {
  buffer: unknown;
  startedAt = -1;
  private listeners = new Map<string, (() => void)[]>();
  connect() {}
  disconnect() {}
  start(at: number) { this.startedAt = at; }
  addEventListener(name: string, callback: () => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), callback]); }
  finish() { for (const callback of this.listeners.get('ended') ?? []) callback(); }
}
class FakeAudioContext {
  currentTime = 0;
  state: AudioContextState = 'running';
  destination = {};
  sources: FakeAudioSource[] = [];
  async resume() { this.state = 'running'; }
  async suspend() { this.state = 'suspended'; }
  async close() { this.state = 'closed'; }
  async decodeAudioData() {
    return {
      numberOfChannels: 2,
      duration: 60,
      sampleRate: 44100,
      length: 44100 * 60,
      getChannelData: () => new Float32Array(128).fill(0.1),
    } as unknown as AudioBuffer;
  }
  createGain() { return new FakeAudioGain() as unknown as GainNode; }
  createBufferSource() {
    const source = new FakeAudioSource();
    this.sources.push(source);
    return source as unknown as AudioBufferSourceNode;
  }
  addEventListener() {}
  removeEventListener() {}
}

test('live engine appends decoded tracks to the active audio graph without restarting it', async () => {
  const context = new FakeAudioContext();
  const engine = new LocalDjPlaybackEngine(() => {}, () => context as unknown as AudioContext);
  const track = (id: string) => ({ id, title: id, audioBlob: new Blob([new Uint8Array([1])], { type: 'audio/mpeg' }) });
  await engine.start([track('first')], 5, false);
  const originalSource = context.sources[0];
  await engine.appendTracks([track('second')], 5, false);
  assert.equal(context.sources.length, 2);
  assert.equal(context.sources[0], originalSource);
  assert.equal(context.sources[1].startedAt, 55.15);
  assert.equal(engine.getSnapshot().trackCount, 2);
  assert.equal(engine.getSnapshot().durationSeconds, 115);
  context.sources[0].finish();
  assert.equal(engine.getSnapshot().trackCount, 1);
  await engine.appendTracks([track('third')], 5, false);
  assert.equal(engine.getSnapshot().trackCount, 2);
  assert.equal(context.sources.length, 3);
  await engine.stop();
});
