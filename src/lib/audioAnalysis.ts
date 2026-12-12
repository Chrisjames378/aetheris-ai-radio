export interface AudioAnalysis {
  durationSeconds: number;
  sampleRate: number;
  channelCount: number;
  peakAmplitude: number;
  rmsAmplitude: number;
  clippedSampleRatio: number;
  nearSilent: boolean;
  warnings: string[];
}

export async function analyzeAudioBlob(
  blob: Blob,
  expectedDurationSeconds?: number | null,
  createContext: () => AudioContext = () => new AudioContext(),
): Promise<AudioAnalysis> {
  if (!(blob instanceof Blob) || blob.size === 0) throw new Error('Audio asset is empty.');
  if (!blob.type.startsWith('audio/')) throw new Error('Asset is not labelled as audio.');
  if (blob.size > 25 * 1024 * 1024) throw new Error('For mobile safety, local analysis is limited to audio files of 25 MiB or smaller. The original file remains available for playback.');
  const context = createContext();
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0 || buffer.numberOfChannels < 1) {
      throw new Error('Decoded audio has invalid duration or channel data.');
    }
    if (buffer.duration > 600) throw new Error('For mobile safety, local analysis is limited to ten-minute tracks.');
    let peakAmplitude = 0;
    let sumSquares = 0;
    let sampleCount = 0;
    let clippedSamples = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      const samples = buffer.getChannelData(channel);
      for (let index = 0; index < samples.length; index += 1) {
        const sample = Number.isFinite(samples[index]) ? samples[index] : 0;
        const magnitude = Math.abs(sample);
        peakAmplitude = Math.max(peakAmplitude, magnitude);
        sumSquares += sample * sample;
        sampleCount += 1;
        if (magnitude >= 0.999) clippedSamples += 1;
      }
    }
    const rmsAmplitude = sampleCount ? Math.sqrt(sumSquares / sampleCount) : 0;
    const clippedSampleRatio = sampleCount ? clippedSamples / sampleCount : 0;
    const nearSilent = rmsAmplitude < 0.0001 || peakAmplitude < 0.001;
    const warnings: string[] = [];
    if (nearSilent) warnings.push('Audio is silent or extremely quiet; check the source.');
    if (clippedSampleRatio > 0.001) warnings.push('Some samples are at or near digital full scale; check for clipping.');
    if (buffer.duration < 5) warnings.push('Very short audio; confirm this is the intended master.');
    if (typeof expectedDurationSeconds === 'number' && Number.isFinite(expectedDurationSeconds) && expectedDurationSeconds > 0) {
      const tolerance = Math.max(2, expectedDurationSeconds * 0.1);
      if (Math.abs(buffer.duration - expectedDurationSeconds) > tolerance) warnings.push('Decoded duration differs materially from the saved track duration metadata.');
    }
    return {
      durationSeconds: buffer.duration,
      sampleRate: buffer.sampleRate,
      channelCount: buffer.numberOfChannels,
      peakAmplitude,
      rmsAmplitude,
      clippedSampleRatio,
      nearSilent,
      warnings,
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}
