export interface LocalDjTrack {
  id: string;
  title: string;
  audioBlob: Blob;
}

export interface LocalDjScheduleEntry {
  trackId: string;
  startOffsetSeconds: number;
  durationSeconds: number;
  overlapSeconds: number;
  gain: number;
}

export interface LocalDjPlaybackSnapshot {
  status: 'idle' | 'preparing' | 'playing' | 'paused' | 'ended' | 'error';
  currentTrackId: string | null;
  currentTrackTitle: string | null;
  positionSeconds: number;
  durationSeconds: number;
  trackIndex: number;
  trackCount: number;
  message: string;
}

const MAX_QUEUE_TRACKS = 8;
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_TRACK_SECONDS = 300;
const MAX_TOTAL_CHANNEL_SAMPLES = 24_000_000;
const MAX_OVERLAP_SECONDS = 12;
const EQUAL_POWER_OVERLAP_HEADROOM = 1 / Math.SQRT2;

export function normalizeDjMasterVolume(value: number): number {
  if (!Number.isFinite(value)) throw new Error('Master volume must be a finite value.');
  return Math.max(0, Math.min(1, value));
}

export function calculatePlaybackRmsGain(channels: readonly Float32Array[]): number {
  if (!channels.length || channels.length > 2 || channels.some((channel) => !channel.length || channel.length !== channels[0].length)) {
    throw new Error('Playback level matching requires equal-length mono or stereo audio.');
  }
  let sum = 0;
  let count = 0;
  let peak = 0;
  for (const channel of channels) for (const sample of channel) {
    const value = Number.isFinite(sample) ? sample : 0;
    sum += value * value;
    peak = Math.max(peak, Math.abs(value));
    count += 1;
  }
  const rms = Math.sqrt(sum / count);
  if (rms < 1e-6) return 1;
  const desiredDb = Math.max(-12, Math.min(6, -18 - 20 * Math.log10(rms)));
  let gain = 10 ** (desiredDb / 20);
  if (peak * gain > 0.95) gain = 0.95 / peak;
  return gain;
}

export function buildLocalDjSchedule(
  tracks: readonly { id: string; durationSeconds: number; gain: number }[],
  requestedOverlapSeconds = 5,
): LocalDjScheduleEntry[] {
  if (!tracks.length || tracks.length > MAX_QUEUE_TRACKS) throw new Error('Choose between one and eight tracks for a mobile-safe DJ session.');
  if (!Number.isFinite(requestedOverlapSeconds) || requestedOverlapSeconds < 0 || requestedOverlapSeconds > MAX_OVERLAP_SECONDS) {
    throw new Error('Crossfade duration must be between zero and twelve seconds.');
  }
  let startOffsetSeconds = 0;
  return tracks.map((track, index) => {
    if (!track.id || !Number.isFinite(track.durationSeconds) || track.durationSeconds <= 0 || track.durationSeconds > MAX_TRACK_SECONDS) {
      throw new Error('Each DJ track must have a valid duration no longer than five minutes.');
    }
    if (!Number.isFinite(track.gain) || track.gain <= 0 || track.gain > 16) throw new Error('Invalid playback gain.');
    const overlapSeconds = index === 0 ? 0 : Math.min(requestedOverlapSeconds, tracks[index - 1].durationSeconds * 0.25, track.durationSeconds * 0.25);
    if (index > 0) startOffsetSeconds -= overlapSeconds;
    const entry = { trackId: track.id, startOffsetSeconds, durationSeconds: track.durationSeconds, overlapSeconds, gain: track.gain };
    startOffsetSeconds += track.durationSeconds;
    return entry;
  });
}


/** Calculate absolute queue offsets for tracks appended after an existing schedule. */
export function buildLocalDjAppendSchedule(
  existing: readonly LocalDjScheduleEntry[],
  tracks: readonly { id: string; durationSeconds: number; gain: number }[],
  requestedOverlapSeconds = 5,
): LocalDjScheduleEntry[] {
  if (!existing.length) throw new Error('An active DJ schedule is required before appending tracks.');
  if (!tracks.length) return [];
  if (existing.length + tracks.length > MAX_QUEUE_TRACKS) throw new Error('A live DJ queue cannot exceed eight tracks.');
  if (!Number.isFinite(requestedOverlapSeconds) || requestedOverlapSeconds < 0 || requestedOverlapSeconds > MAX_OVERLAP_SECONDS) {
    throw new Error('Crossfade duration must be between zero and twelve seconds.');
  }
  const ids = new Set(existing.map((entry) => entry.trackId));
  let previous = existing[existing.length - 1];
  return tracks.map((track) => {
    if (!track.id || ids.has(track.id)) throw new Error('Appended DJ tracks must have unique IDs.');
    if (!Number.isFinite(track.durationSeconds) || track.durationSeconds <= 0 || track.durationSeconds > MAX_TRACK_SECONDS) {
      throw new Error('Each appended DJ track must be no longer than five minutes.');
    }
    if (!Number.isFinite(track.gain) || track.gain <= 0 || track.gain > 16) throw new Error('Invalid playback gain.');
    const overlapSeconds = Math.min(requestedOverlapSeconds, previous.durationSeconds * 0.25, track.durationSeconds * 0.25);
    const entry = {
      trackId: track.id,
      startOffsetSeconds: previous.startOffsetSeconds + previous.durationSeconds - overlapSeconds,
      durationSeconds: track.durationSeconds,
      overlapSeconds,
      gain: track.gain,
    };
    ids.add(track.id);
    previous = entry;
    return entry;
  });
}

type PlaybackCallback = (snapshot: LocalDjPlaybackSnapshot) => void;

export class LocalDjPlaybackEngine {
  private context: AudioContext | null = null;
  private sources: AudioBufferSourceNode[] = [];
  private gains: GainNode[] = [];
  private masterGain: GainNode | null = null;
  private outputGain: GainNode | null = null;
  private contextStateHandler: (() => void) | null = null;
  private intentionalPause = false;
  private masterVolume = 0.8;
  private timer: ReturnType<typeof setInterval> | null = null;
  private baseTime = 0;
  private schedule: LocalDjScheduleEntry[] = [];
  private tracks: LocalDjTrack[] = [];
  private decodedSampleCount = 0;
  private decodedSampleCounts: number[] = [];
  private appendInProgress = false;
  private callback: PlaybackCallback;
  private listeners = new Set<PlaybackCallback>();
  private snapshot: LocalDjPlaybackSnapshot = {
    status: 'idle', currentTrackId: null, currentTrackTitle: null,
    positionSeconds: 0, durationSeconds: 0, trackIndex: 0, trackCount: 0, message: 'Ready to play local library tracks.',
  };

  constructor(callback: PlaybackCallback, private readonly createContext: () => AudioContext = () => new AudioContext()) {
    this.callback = callback;
  }

  private emit(next: Partial<LocalDjPlaybackSnapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    this.callback(this.snapshot);
    for (const listener of this.listeners) listener(this.snapshot);
  }

  async start(tracks: readonly LocalDjTrack[], overlapSeconds = 5, matchLevels = true): Promise<void> {
    await this.stop();
    if (!tracks.length || tracks.length > MAX_QUEUE_TRACKS) throw new Error('Choose between one and eight saved tracks.');
    this.tracks = [...tracks];
    this.emit({ status: 'preparing', currentTrackId: null, currentTrackTitle: null, positionSeconds: 0, durationSeconds: 0, trackIndex: 0, trackCount: tracks.length, message: 'Checking and decoding local audio…' });
    const context = this.createContext();
    this.context = context;
    try {
      await context.resume();
      const decoded: AudioBuffer[] = [];
      let totalSamples = 0;
      for (let index = 0; index < tracks.length; index += 1) {
        const track = tracks[index];
        if (!(track.audioBlob instanceof Blob) || track.audioBlob.size === 0 || track.audioBlob.size > MAX_SOURCE_BYTES || !track.audioBlob.type.startsWith('audio/')) {
          throw new Error(`“${track.title}” is not a supported audio file or exceeds 25 MiB.`);
        }
        const buffer = await context.decodeAudioData(await track.audioBlob.arrayBuffer());
        if (buffer.numberOfChannels < 1 || buffer.numberOfChannels > 2 || buffer.duration <= 0 || buffer.duration > MAX_TRACK_SECONDS || buffer.sampleRate < 8000 || buffer.sampleRate > 192000) {
          throw new Error(`“${track.title}” exceeds the supported mobile playback format or five-minute limit.`);
        }
        totalSamples += buffer.length * buffer.numberOfChannels;
        if (totalSamples > MAX_TOTAL_CHANNEL_SAMPLES) throw new Error('This queue exceeds the mobile-safe decoded audio memory budget. Play a shorter selection.');
        decoded.push(buffer);
      }
      const gains = decoded.map((buffer) => {
        if (!matchLevels) return 1;
        return calculatePlaybackRmsGain(Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel)));
      });
      const schedule = buildLocalDjSchedule(decoded.map((buffer, index) => ({ id: tracks[index].id, durationSeconds: buffer.duration, gain: gains[index] })), overlapSeconds);
      this.decodedSampleCount = totalSamples;
      this.decodedSampleCounts = decoded.map((buffer) => buffer.length * buffer.numberOfChannels);
      const baseTime = context.currentTime + 0.15;
      const masterGain = context.createGain();
      masterGain.gain.setValueAtTime(1, baseTime);
      const outputGain = context.createGain();
      outputGain.gain.setValueAtTime(this.masterVolume, baseTime);
      masterGain.connect(outputGain);
      outputGain.connect(context.destination);
      this.masterGain = masterGain;
      this.outputGain = outputGain;
      const endTime = schedule[schedule.length - 1].startOffsetSeconds + schedule[schedule.length - 1].durationSeconds;
      this.schedule = schedule;
      this.sources = [];
      this.gains = [];
      decoded.forEach((buffer, index) => {
        const source = context.createBufferSource();
        const gainNode = context.createGain();
        source.buffer = buffer;
        source.connect(gainNode);
        gainNode.connect(masterGain);
        const entry = schedule[index];
        const start = baseTime + entry.startOffsetSeconds;
        gainNode.gain.setValueAtTime(index === 0 || entry.overlapSeconds === 0 ? entry.gain : 0, start);
        if (index > 0 && entry.overlapSeconds > 0) {
          const curve = new Float32Array(64);
          for (let point = 0; point < curve.length; point += 1) curve[point] = Math.sin((point / (curve.length - 1)) * Math.PI * 0.5) * entry.gain;
          gainNode.gain.setValueCurveAtTime(curve, start, entry.overlapSeconds);
          const outgoing = this.gains[index - 1];
          const fadeOut = new Float32Array(64);
          for (let point = 0; point < fadeOut.length; point += 1) fadeOut[point] = Math.cos((point / (fadeOut.length - 1)) * Math.PI * 0.5) * schedule[index - 1].gain;
          outgoing.gain.setValueCurveAtTime(fadeOut, start, entry.overlapSeconds);
          masterGain.gain.setValueAtTime(EQUAL_POWER_OVERLAP_HEADROOM, start);
          masterGain.gain.setValueAtTime(EQUAL_POWER_OVERLAP_HEADROOM, start + entry.overlapSeconds);
          masterGain.gain.linearRampToValueAtTime(1, start + entry.overlapSeconds + 0.01);
        }
        source.start(start);
        this.sources.push(source);
        this.gains.push(gainNode);
      });
      this.baseTime = baseTime;
      this.emit({ status: 'playing', durationSeconds: endTime, message: 'Local DJ session playing. Audio remains on this device.' });
      this.intentionalPause = false;
      this.contextStateHandler = () => {
        if (this.context !== context || context.state !== 'suspended' || this.intentionalPause || this.snapshot.status !== 'playing') return;
        this.updatePosition(this.baseTime);
        this.clearTimer();
        this.emit({ status: 'paused', message: 'Playback was suspended by the browser or device. Tap Resume when audio is available.' });
      };
      context.addEventListener('statechange', this.contextStateHandler);
      this.timer = setInterval(() => this.updatePosition(baseTime), 250);
      for (const source of this.sources) this.attachSourceCleanupHandler(source, context);
      this.attachFinalSourceHandler(this.sources[this.sources.length - 1], context);
    } catch (error) {
      await this.stop();
      this.emit({ status: 'error', message: error instanceof Error ? error.message : 'Could not start local DJ playback.' });
      throw error;
    }
  }



  private attachSourceCleanupHandler(source: AudioBufferSourceNode, context: AudioContext): void {
    source.addEventListener('ended', () => {
      if (this.context !== context) return;
      const index = this.sources.indexOf(source);
      // The final source owns session completion; older sources are pruned
      // once their crossfade has completed to keep the rolling queue bounded.
      if (index < 0 || index === this.sources.length - 1) return;
      this.sources.splice(index, 1);
      try { source.disconnect(); } catch { /* already disconnected */ }
      const gain = this.gains[index];
      if (gain) {
        try { gain.disconnect(); } catch { /* already disconnected */ }
        this.gains.splice(index, 1);
      }
      this.schedule.splice(index, 1);
      this.tracks.splice(index, 1);
      const releasedSamples = this.decodedSampleCounts.splice(index, 1)[0] ?? 0;
      this.decodedSampleCount = Math.max(0, this.decodedSampleCount - releasedSamples);
      this.emit({ trackCount: this.tracks.length });
    }, { once: true });
  }

  private attachFinalSourceHandler(source: AudioBufferSourceNode, context: AudioContext): void {
    source.addEventListener('ended', () => {
      if (this.sources[this.sources.length - 1] !== source) return;
      if (this.snapshot.status === 'playing' && !this.intentionalPause && this.context === context) {
        const endTime = this.schedule[this.schedule.length - 1].startOffsetSeconds + this.schedule[this.schedule.length - 1].durationSeconds;
        this.emit({ status: 'ended', currentTrackId: null, currentTrackTitle: null, positionSeconds: endTime, message: 'DJ queue finished.' });
        void this.releaseEndedPlayback(context);
      }
    }, { once: true });
  }

  /**
   * Decode and schedule another batch before the current final track reaches
   * its crossfade window. This extends the same AudioContext without restarting
   * playback. The mobile-safe session cap remains eight decoded tracks.
   */
  async appendTracks(tracks: readonly LocalDjTrack[], overlapSeconds = 5, matchLevels = true): Promise<void> {
    const context = this.context;
    if (!context || !['playing', 'paused'].includes(this.snapshot.status)) {
      throw new Error('Start a local DJ session before appending tracks.');
    }
    if (this.appendInProgress) throw new Error('A DJ queue append is already being prepared.');
    if (!tracks.length) return;
    if (this.tracks.length + tracks.length > MAX_QUEUE_TRACKS) {
      throw new Error('A live DJ queue cannot exceed eight tracks. Append a smaller batch.');
    }
    const existingIds = new Set(this.tracks.map((track) => track.id));
    if (tracks.some((track) => !track.id || existingIds.has(track.id)) ||
        new Set(tracks.map((track) => track.id)).size !== tracks.length) {
      throw new Error('Appended DJ tracks must have unique IDs and cannot repeat the current queue.');
    }
    if (!Number.isFinite(overlapSeconds) || overlapSeconds < 0 || overlapSeconds > MAX_OVERLAP_SECONDS) {
      throw new Error('Crossfade duration must be between zero and twelve seconds.');
    }
    this.appendInProgress = true;
    try {
      const decoded: AudioBuffer[] = [];
      let addedSamples = 0;
      for (const track of tracks) {
        if (!(track.audioBlob instanceof Blob) || track.audioBlob.size === 0 ||
            track.audioBlob.size > MAX_SOURCE_BYTES || !track.audioBlob.type.startsWith('audio/')) {
          throw new Error(`“${track.title}” is not a supported audio file or exceeds 25 MiB.`);
        }
        const buffer = await context.decodeAudioData(await track.audioBlob.arrayBuffer());
        if (buffer.numberOfChannels < 1 || buffer.numberOfChannels > 2 || buffer.duration <= 0 ||
            buffer.duration > MAX_TRACK_SECONDS || buffer.sampleRate < 8000 || buffer.sampleRate > 192000) {
          throw new Error(`“${track.title}” exceeds the supported mobile playback format or five-minute limit.`);
        }
        addedSamples += buffer.length * buffer.numberOfChannels;
        if (this.decodedSampleCount + addedSamples > MAX_TOTAL_CHANNEL_SAMPLES) {
          throw new Error('Appending these tracks would exceed the mobile-safe decoded audio memory budget.');
        }
        decoded.push(buffer);
      }
      if (this.context !== context || !['playing', 'paused'].includes(this.snapshot.status)) {
        throw new Error('The DJ session changed while the new tracks were decoding. Start a fresh append.');
      }
      const gains = decoded.map((buffer) => matchLevels
        ? calculatePlaybackRmsGain(Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel)))
        : 1);
      const appendedSchedule = buildLocalDjAppendSchedule(
        this.schedule,
        decoded.map((buffer, index) => ({ id: tracks[index].id, durationSeconds: buffer.duration, gain: gains[index] })),
        overlapSeconds,
      );
      const lastEntry = this.schedule[this.schedule.length - 1];
      const firstStartTime = this.baseTime + appendedSchedule[0].startOffsetSeconds;
      if (firstStartTime < context.currentTime + 0.05) {
        throw new Error('Queue append arrived too late for a safe crossfade. Request the next batch earlier.');
      }
      if (!this.masterGain || this.sources.length === 0) throw new Error('The DJ audio graph is not ready to accept tracks.');
      let outgoingGain = this.gains[this.gains.length - 1];
      decoded.forEach((buffer, index) => {
        const entry = appendedSchedule[index];
        const source = context.createBufferSource();
        const gainNode = context.createGain();
        source.buffer = buffer;
        source.connect(gainNode);
        gainNode.connect(this.masterGain!);
        const start = this.baseTime + entry.startOffsetSeconds;
        gainNode.gain.setValueAtTime(entry.overlapSeconds > 0 ? 0 : entry.gain, start);
        if (entry.overlapSeconds > 0) {
          const fadeIn = new Float32Array(64);
          const fadeOut = new Float32Array(64);
          const outgoingTrackGain = index === 0 ? lastEntry.gain : appendedSchedule[index - 1].gain;
          for (let point = 0; point < 64; point += 1) {
            const progress = point / 63;
            fadeIn[point] = Math.sin(progress * Math.PI * 0.5) * entry.gain;
            fadeOut[point] = Math.cos(progress * Math.PI * 0.5) * outgoingTrackGain;
          }
          // The first appended track fades against the previous queue tail.
          const previousGain = index === 0 ? this.gains[this.gains.length - 1] : outgoingGain;
          previousGain.gain.setValueCurveAtTime(fadeOut, start, entry.overlapSeconds);
          gainNode.gain.setValueCurveAtTime(fadeIn, start, entry.overlapSeconds);
          this.masterGain!.gain.setValueAtTime(EQUAL_POWER_OVERLAP_HEADROOM, start);
          this.masterGain!.gain.setValueAtTime(EQUAL_POWER_OVERLAP_HEADROOM, start + entry.overlapSeconds);
          this.masterGain!.gain.linearRampToValueAtTime(1, start + entry.overlapSeconds + 0.01);
        }
        source.start(start);
        this.sources.push(source);
        this.gains.push(gainNode);
        this.tracks.push(tracks[index]);
        this.decodedSampleCounts.push(buffer.length * buffer.numberOfChannels);
        this.attachSourceCleanupHandler(source, context);
        outgoingGain = gainNode;
      });
      this.schedule.push(...appendedSchedule);
      this.decodedSampleCount += addedSamples;
      const end = this.schedule[this.schedule.length - 1];
      const durationSeconds = end.startOffsetSeconds + end.durationSeconds;
      this.emit({
        durationSeconds,
        trackCount: this.tracks.length,
        message: 'New tracks scheduled into the active DJ session.',
      });
      this.attachFinalSourceHandler(this.sources[this.sources.length - 1], context);
    } finally {
      this.appendInProgress = false;
    }
  }

  private async releaseEndedPlayback(context: AudioContext): Promise<void> {
    this.clearTimer();
    for (const source of this.sources) {
      try { source.disconnect(); } catch { /* already disconnected */ }
    }
    for (const gain of this.gains) {
      try { gain.disconnect(); } catch { /* already disconnected */ }
    }
    this.sources = [];
    this.gains = [];
    this.masterGain?.disconnect();
    this.masterGain = null;
    this.outputGain?.disconnect();
    this.outputGain = null;
    if (this.contextStateHandler) context.removeEventListener('statechange', this.contextStateHandler);
    this.contextStateHandler = null;
    this.context = null;
    this.schedule = [];
    this.tracks = [];
    this.decodedSampleCounts = [];
    this.decodedSampleCount = 0;
    if (context.state !== 'closed') await context.close().catch(() => undefined);
  }

  private updatePosition(baseTime: number) {
    const context = this.context;
    if (!context || this.snapshot.status !== 'playing') return;
    const position = Math.max(0, Math.min(this.snapshot.durationSeconds, context.currentTime - baseTime));
    let index = 0;
    for (let candidate = 0; candidate < this.schedule.length; candidate += 1) {
      if (position >= this.schedule[candidate].startOffsetSeconds) index = candidate;
      else break;
    }
    const track = this.tracks[index];
    this.emit({ positionSeconds: position, trackIndex: index, currentTrackId: track.id, currentTrackTitle: track.title });
  }

  setMasterVolume(value: number): void {
    this.masterVolume = normalizeDjMasterVolume(value);
    if (this.context && this.outputGain) this.outputGain.gain.setTargetAtTime(this.masterVolume, this.context.currentTime, 0.02);
  }

  async pause(): Promise<void> {
    if (!this.context || this.snapshot.status !== 'playing') return;
    this.intentionalPause = true;
    this.updatePosition(this.baseTime);
    await this.context.suspend();
    this.clearTimer();
    this.emit({ status: 'paused', message: 'Playback paused.' });
  }

  async resume(): Promise<void> {
    if (!this.context || this.snapshot.status !== 'paused') return;
    await this.context.resume();
    this.intentionalPause = false;
    this.emit({ status: 'playing', message: 'Playback resumed.' });
    this.timer = setInterval(() => this.updatePosition(this.baseTime), 250);
  }

  async stop(): Promise<void> {
    this.intentionalPause = true;
    this.clearTimer();
    for (const source of this.sources) {
      try { source.stop(); } catch { /* source may not have started */ }
      try { source.disconnect(); } catch { /* already disconnected */ }
    }
    for (const gain of this.gains) {
      try { gain.disconnect(); } catch { /* already disconnected */ }
    }
    this.sources = [];
    this.gains = [];
    this.masterGain?.disconnect();
    this.masterGain = null;
    this.outputGain?.disconnect();
    this.outputGain = null;
    this.schedule = [];
    this.tracks = [];
    this.decodedSampleCounts = [];
    this.decodedSampleCount = 0;
    const context = this.context;
    if (context && this.contextStateHandler) context.removeEventListener('statechange', this.contextStateHandler);
    this.contextStateHandler = null;
    this.intentionalPause = false;
    this.context = null;
    if (context && context.state !== 'closed') await context.close().catch(() => undefined);
    if (this.snapshot.status !== 'idle') this.emit({ status: 'idle', currentTrackId: null, currentTrackTitle: null, positionSeconds: 0, durationSeconds: 0, trackIndex: 0, trackCount: 0, message: 'Playback stopped.' });
  }

  private clearTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getSnapshot(): LocalDjPlaybackSnapshot { return this.snapshot; }

  /** Subscribe to playback snapshots; returns an idempotent unsubscribe function. */
  subscribe(listener: PlaybackCallback): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => { this.listeners.delete(listener); };
  }

  /** IDs in the currently decoded rolling queue, in playback order. */
  getQueuedTrackIds(): string[] { return this.tracks.map((track) => track.id); }
}
