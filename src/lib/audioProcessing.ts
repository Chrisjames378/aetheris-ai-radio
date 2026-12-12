export const EQUALIZER_BANDS = [
  { frequency: 31, label: '31 Hz' },
  { frequency: 62, label: '62 Hz' },
  { frequency: 125, label: '125 Hz' },
  { frequency: 250, label: '250 Hz' },
  { frequency: 500, label: '500 Hz' },
  { frequency: 1000, label: '1 kHz' },
  { frequency: 2000, label: '2 kHz' },
  { frequency: 4000, label: '4 kHz' },
  { frequency: 8000, label: '8 kHz' },
  { frequency: 16000, label: '16 kHz' },
] as const;

export type EqualizerGains = number[];

export const EQUALIZER_PRESETS: Record<string, EqualizerGains> = {
  Flat: [0,0,0,0,0,0,0,0,0,0],
  Bass: [4,3,2,1,0,0,0,0,0,0],
  Vocal: [-2,-1,0,1,2,3,2,1,0,-1],
  Bright: [-1,0,0,0,-1,0,2,3,3,2],
  Warm: [2,2,1,0,0,-1,-1,-1,0,0],
};

export interface AudioProcessingOptions {
  gainDb: number;
  equalizerDb?: EqualizerGains;
  fadeInSeconds: number;
  fadeOutSeconds: number;
}

export interface ProcessedPcm {
  channels: Float32Array[];
  sampleRate: number;
}


interface BiquadCoefficients { b0: number; b1: number; b2: number; a1: number; a2: number; }

function peakingCoefficients(frequency: number, sampleRate: number, gainDb: number, q = 1.1): BiquadCoefficients {
  const omega = 2 * Math.PI * frequency / sampleRate;
  const cosine = Math.cos(omega);
  const alpha = Math.sin(omega) / (2 * q);
  const amplitude = 10 ** (gainDb / 40);
  const a0 = 1 + alpha / amplitude;
  return {
    b0: (1 + alpha * amplitude) / a0,
    b1: (-2 * cosine) / a0,
    b2: (1 - alpha * amplitude) / a0,
    a1: (-2 * cosine) / a0,
    a2: (1 - alpha / amplitude) / a0,
  };
}

function applyBiquad(input: Float32Array, coefficients: BiquadCoefficients): Float32Array {
  const output = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let index = 0; index < input.length; index += 1) {
    const x0 = Number.isFinite(input[index]) ? input[index] : 0;
    const y0 = coefficients.b0*x0 + coefficients.b1*x1 + coefficients.b2*x2 -
      coefficients.a1*y1 - coefficients.a2*y2;
    output[index] = Number.isFinite(y0) ? y0 : 0;
    x2=x1; x1=x0; y2=y1; y1=output[index];
  }
  return output;
}

export function applyGraphicEqualizer(
  inputChannels: readonly Float32Array[],
  sampleRate: number,
  gainsDb: readonly number[],
): Float32Array[] {
  if (gainsDb.length !== EQUALIZER_BANDS.length) throw new Error('The graphic equalizer requires exactly ten bands.');
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000) throw new Error('Unsupported equalizer sample rate.');
  if (gainsDb.some((gain) => !Number.isFinite(gain) || gain < -12 || gain > 12)) {
    throw new Error('Each equalizer band must be between -12 dB and +12 dB.');
  }
  let output: Float32Array[] = inputChannels.map((channel) => new Float32Array(channel));
  for (let band = 0; band < EQUALIZER_BANDS.length; band += 1) {
    const gain = gainsDb[band];
    const frequency = EQUALIZER_BANDS[band].frequency;
    if (Math.abs(gain) < 0.001 || frequency >= sampleRate * 0.475) continue;
    const coefficients = peakingCoefficients(frequency, sampleRate, gain);
    output = output.map((channel) => applyBiquad(channel, coefficients));
  }
  return output;
}

export function processPcmAudio(
  inputChannels: readonly Float32Array[],
  sampleRate: number,
  options: AudioProcessingOptions,
): ProcessedPcm {
  if (!inputChannels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error('Audio channel data and sample rate are required.');
  }
  const frameCount = inputChannels[0].length;
  if (!frameCount || inputChannels.some((channel) => channel.length !== frameCount)) {
    throw new Error('Audio channels must have equal, non-zero lengths.');
  }
  const duration = frameCount / sampleRate;
  if (!Number.isFinite(options.gainDb) || options.gainDb < -24 || options.gainDb > 12) {
    throw new Error('Gain must be between -24 dB and +12 dB.');
  }
  if (![options.fadeInSeconds, options.fadeOutSeconds].every(Number.isFinite) ||
      options.fadeInSeconds < 0 || options.fadeOutSeconds < 0 ||
      options.fadeInSeconds + options.fadeOutSeconds > duration) {
    throw new Error('Fade durations must be non-negative and fit inside the track.');
  }
  const equalizedChannels = options.equalizerDb
    ? applyGraphicEqualizer(inputChannels, sampleRate, options.equalizerDb)
    : inputChannels.map((channel) => new Float32Array(channel));
  const requestedGain = 10 ** (options.gainDb / 20);
  const sourcePeak = equalizedChannels.reduce((peak, channel) =>
    channel.reduce((maximum, sample) => Math.max(maximum, Math.abs(Number.isFinite(sample) ? sample : 0)), peak), 0);
  const gain = sourcePeak > 0 ? Math.min(requestedGain, 1 / sourcePeak) : requestedGain;
  const fadeInFrames = Math.round(options.fadeInSeconds * sampleRate);
  const fadeOutFrames = Math.round(options.fadeOutSeconds * sampleRate);
  const output = equalizedChannels.map((source) => {
    const target = new Float32Array(frameCount);
    for (let index = 0; index < frameCount; index += 1) {
      let envelope = 1;
      if (fadeInFrames > 0 && index < fadeInFrames) {
        envelope = Math.min(envelope, fadeInFrames <= 1 ? 1 : index / (fadeInFrames - 1));
      }
      const remaining = frameCount - 1 - index;
      if (fadeOutFrames > 0 && remaining < fadeOutFrames) {
        envelope = Math.min(envelope, fadeOutFrames <= 1 ? 1 : remaining / (fadeOutFrames - 1));
      }
      const sample = Number.isFinite(source[index]) ? source[index] : 0;
      target[index] = Math.max(-1, Math.min(1, sample * gain * envelope));
    }
    return target;
  });
  return { channels: output, sampleRate };
}

export function encodePcm16Wav(channels: readonly Float32Array[], sampleRate: number): Blob {
  if (!channels.length || !channels[0].length || channels.some((channel) => channel.length !== channels[0].length)) {
    throw new Error('Cannot encode empty or mismatched audio channels.');
  }
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error('Unsupported WAV sample rate.');
  }
  const channelCount = channels.length;
  const frameCount = channels[0].length;
  const dataBytes = frameCount * channelCount * 2;
  if (dataBytes > 100 * 1024 * 1024) throw new Error('Processed WAV exceeds the 100 MiB library limit.');
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeText = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeText(8, 'WAVE');
  writeText(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * 2, true);
  view.setUint16(32, channelCount * 2, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let frame = 0; frame < frameCount; frame += 1) {
    for (let channel = 0; channel < channelCount; channel += 1) {
      const sample = Math.max(-1, Math.min(1, channels[channel][frame]));
      const integer = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
      view.setInt16(offset, integer, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export async function processAudioBlob(
  blob: Blob,
  options: AudioProcessingOptions,
  createContext: () => AudioContext = () => new AudioContext(),
): Promise<Blob> {
  if (blob.size === 0 || blob.size > 25 * 1024 * 1024 || !blob.type.startsWith('audio/')) {
    throw new Error('Choose a non-empty audio asset no larger than 25 MiB.');
  }
  const context = createContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    if (decoded.duration > 600) throw new Error('Mobile-safe processing is limited to ten-minute tracks.');
    const estimatedWavBytes = decoded.length * decoded.numberOfChannels * 2;
    if (estimatedWavBytes + 44 > 100 * 1024 * 1024) throw new Error('The processed WAV would exceed the Music Library 100 MiB limit.');
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) =>
      new Float32Array(decoded.getChannelData(index))
    );
    const processed = processPcmAudio(channels, decoded.sampleRate, options);
    return encodePcm16Wav(processed.channels, processed.sampleRate);
  } finally {
    await context.close().catch(() => undefined);
  }
}
