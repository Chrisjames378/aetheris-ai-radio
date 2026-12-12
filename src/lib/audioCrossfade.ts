export interface CrossfadeOptions { overlapSeconds: number; matchLevels?: boolean; }

export interface RmsMatchResult { channels: Float32Array[]; appliedGainDb: number; rmsDbfs: number; }

const TARGET_RMS_DBFS = -18;

export function matchTrackRms(inputChannels: readonly Float32Array[]): RmsMatchResult {
  if (!inputChannels.length || inputChannels.length > 2 || inputChannels.some((channel) => !channel.length || channel.length !== inputChannels[0].length)) {
    throw new Error('RMS matching requires equal-length mono or stereo audio.');
  }
  let sumSquares = 0;
  let sampleCount = 0;
  let peak = 0;
  for (const channel of inputChannels) for (const sample of channel) {
    const safe = Number.isFinite(sample) ? sample : 0;
    sumSquares += safe * safe;
    peak = Math.max(peak, Math.abs(safe));
    sampleCount += 1;
  }
  const rms = Math.sqrt(sumSquares / sampleCount);
  const rmsDbfs = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
  if (rms < 1e-6) return { channels: inputChannels.map((channel) => new Float32Array(channel)), appliedGainDb: 0, rmsDbfs };
  const desiredDb = TARGET_RMS_DBFS - rmsDbfs;
  let gainDb = Math.max(-12, Math.min(6, desiredDb));
  let gain = 10 ** (gainDb / 20);
  if (peak * gain > 0.95) {
    gain = 0.95 / peak;
    gainDb = 20 * Math.log10(gain);
  }
  return {
    channels: inputChannels.map((channel) => Float32Array.from(channel, (sample) => (Number.isFinite(sample) ? sample : 0) * gain)),
    appliedGainDb: gainDb,
    rmsDbfs,
  };
}

export interface CrossfadePcm {
  channels: Float32Array[];
  sampleRate: number;
  durationSeconds: number;
}

const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_DURATION_SECONDS = 600;
const MAX_OUTPUT_CHANNEL_SAMPLES = 8_000_000;

export function renderCrossfadePcm(
  firstChannels: readonly Float32Array[],
  secondChannels: readonly Float32Array[],
  sampleRate: number,
  overlapSeconds: number,
): CrossfadePcm {
  if (!firstChannels.length || !secondChannels.length ||
      firstChannels.length > 2 || secondChannels.length > 2) {
    throw new Error('Crossfades support mono or stereo source tracks.');
  }
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error('Unsupported crossfade sample rate.');
  }
  const firstLength = firstChannels[0].length;
  const secondLength = secondChannels[0].length;
  if (!firstLength || !secondLength ||
      firstChannels.some((channel) => channel.length !== firstLength) ||
      secondChannels.some((channel) => channel.length !== secondLength)) {
    throw new Error('Crossfade source channels must be non-empty and have matching lengths.');
  }
  const firstDuration = firstLength / sampleRate;
  const secondDuration = secondLength / sampleRate;
  if (firstDuration > MAX_DURATION_SECONDS || secondDuration > MAX_DURATION_SECONDS) {
    throw new Error('Crossfade sources are limited to ten minutes each on mobile.');
  }
  if (!Number.isFinite(overlapSeconds) || overlapSeconds <= 0 || overlapSeconds > 12 ||
      overlapSeconds > firstDuration * 0.25 || overlapSeconds > secondDuration * 0.25) {
    throw new Error('Overlap must be at most 12 seconds and 25% of each track.');
  }
  const overlapFrames = Math.round(overlapSeconds * sampleRate);
  if (overlapFrames < 1 || overlapFrames >= firstLength || overlapFrames >= secondLength) {
    throw new Error('Choose a shorter overlap for these tracks.');
  }
  const outputFrames = firstLength + secondLength - overlapFrames;
  const channelCount = Math.max(firstChannels.length, secondChannels.length);
  if (outputFrames * channelCount > MAX_OUTPUT_CHANNEL_SAMPLES) {
    throw new Error('This mix is too large for the mobile-safe processing limit.');
  }
  const output = Array.from({ length: channelCount }, (_, channelIndex) => {
    const first = firstChannels[Math.min(channelIndex, firstChannels.length - 1)];
    const second = secondChannels[Math.min(channelIndex, secondChannels.length - 1)];
    const result = new Float32Array(outputFrames);
    result.set(first.subarray(0, firstLength - overlapFrames), 0);
    const start = firstLength - overlapFrames;
    for (let frame = 0; frame < overlapFrames; frame += 1) {
      const progress = overlapFrames === 1 ? 1 : frame / (overlapFrames - 1);
      const fadeOut = Math.cos(progress * Math.PI * 0.5);
      const fadeIn = Math.sin(progress * Math.PI * 0.5);
      result[start + frame] = first[start + frame] * fadeOut + second[frame] * fadeIn;
    }
    result.set(second.subarray(overlapFrames), firstLength);
    return result;
  });
  const peak = output.reduce((maximum, channel) => channel.reduce((value, sample) => Math.max(value, Math.abs(sample)), maximum), 0);
  if (peak > 1) {
    const compensation = 1 / peak;
    for (const channel of output) {
      for (let frame = 0; frame < channel.length; frame += 1) channel[frame] *= compensation;
    }
  }
  return { channels: output, sampleRate, durationSeconds: outputFrames / sampleRate };
}

export async function renderCrossfadeBlob(
  firstBlob: Blob,
  secondBlob: Blob,
  options: CrossfadeOptions,
  createContext: () => AudioContext = () => new AudioContext(),
): Promise<Blob> {
  for (const blob of [firstBlob, secondBlob]) {
    if (!(blob instanceof Blob) || blob.size === 0 || blob.size > MAX_SOURCE_BYTES ||
        !blob.type.startsWith('audio/')) {
      throw new Error('Each crossfade source must be a valid audio file no larger than 25 MiB.');
    }
  }
  const context = createContext();
  try {
    const [first, second] = await Promise.all([
      context.decodeAudioData(await firstBlob.arrayBuffer()),
      context.decodeAudioData(await secondBlob.arrayBuffer()),
    ]);
    if (first.sampleRate !== second.sampleRate) {
      throw new Error('The two tracks have different sample rates. Convert them to the same rate before mixing.');
    }
    const channels = (audio: AudioBuffer) => Array.from(
      { length: audio.numberOfChannels },
      (_, index) => new Float32Array(audio.getChannelData(index)),
    );
    const firstChannels = channels(first);
    const secondChannels = channels(second);
    const firstReady = options.matchLevels ? matchTrackRms(firstChannels).channels : firstChannels;
    const secondReady = options.matchLevels ? matchTrackRms(secondChannels).channels : secondChannels;
    const mixed = renderCrossfadePcm(firstReady, secondReady, first.sampleRate, options.overlapSeconds);
    const dataBytes = mixed.channels[0].length * mixed.channels.length * 2;
    if (dataBytes + 44 > 100 * 1024 * 1024) throw new Error('The rendered WAV would exceed the 100 MiB library limit.');
    const { encodePcm16Wav } = await import('./audioProcessing');
    return encodePcm16Wav(mixed.channels, mixed.sampleRate);
  } finally {
    await context.close().catch(() => undefined);
  }
}
