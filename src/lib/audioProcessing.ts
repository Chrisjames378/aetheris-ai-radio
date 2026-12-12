export interface AudioProcessingOptions {
  gainDb: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
}

export interface ProcessedPcm {
  channels: Float32Array[];
  sampleRate: number;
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
  const requestedGain = 10 ** (options.gainDb / 20);
  const sourcePeak = inputChannels.reduce((peak, channel) =>
    channel.reduce((maximum, sample) => Math.max(maximum, Math.abs(Number.isFinite(sample) ? sample : 0)), peak), 0);
  const gain = sourcePeak > 0 ? Math.min(requestedGain, 1 / sourcePeak) : requestedGain;
  const fadeInFrames = Math.round(options.fadeInSeconds * sampleRate);
  const fadeOutFrames = Math.round(options.fadeOutSeconds * sampleRate);
  const output = inputChannels.map((source) => {
    const target = new Float32Array(frameCount);
    for (let index = 0; index < frameCount; index += 1) {
      let envelope = 1;
      if (fadeInFrames > 0 && index < fadeInFrames) {
        envelope = Math.min(envelope, index / fadeInFrames);
      }
      const remaining = frameCount - 1 - index;
      if (fadeOutFrames > 0 && remaining < fadeOutFrames) {
        envelope = Math.min(envelope, remaining / fadeOutFrames);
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
    if (estimatedWavBytes > 100 * 1024 * 1024) throw new Error('The processed WAV would exceed the Music Library 100 MiB limit.');
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) =>
      new Float32Array(decoded.getChannelData(index))
    );
    const processed = processPcmAudio(channels, decoded.sampleRate, options);
    return encodePcm16Wav(processed.channels, processed.sampleRate);
  } finally {
    await context.close().catch(() => undefined);
  }
}
