import { encodePcm16Wav } from './audioProcessing';

export interface MasteringAnalysis {
  rmsDbfs: number;
  samplePeakDbfs: number;
  crestFactorDb: number;
  frameCount: number;
  channelCount: number;
  sampleRate: number;
}

export interface CompressorSettings {
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  kneeDb: number;
  makeupGainDb: number;
}

export interface CompressorAnalysis {
  maximumGainReductionDb: number;
  averageGainReductionDb: number;
}

export interface RmsMasteringOptions {
  targetRmsDbfs?: number;
  peakCeilingDbfs?: number;
  maxGainDb?: number;
  compressor?: Partial<CompressorSettings>;
}

export interface RmsMasteringResult {
  channels: Float32Array[];
  analysisBefore: MasteringAnalysis;
  analysisAfter: MasteringAnalysis;
  appliedGainDb: number;
  peakLimited: boolean;
  compressor: CompressorAnalysis | null;
}

const MIN_TARGET_DBFS = -36;
const MAX_TARGET_DBFS = -9;
const MIN_CEILING_DBFS = -6;
const MAX_CEILING_DBFS = -0.5;
const MAX_GAIN_DB = 12;
const MAX_FRAMES = 192000 * 600;
const MAX_OUTPUT_BYTES = 100 * 1024 * 1024;

function toDb(value: number): number {
  return value <= 1e-12 ? -120 : 20 * Math.log10(value);
}

export function analyzeMasteringPcm(channels: readonly Float32Array[], sampleRate: number): MasteringAnalysis {
  if (!channels.length || channels.length > 2 || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) {
    throw new Error('Mastering analysis requires mono or stereo PCM at a supported sample rate.');
  }
  const frameCount = channels[0].length;
  if (!frameCount || frameCount > MAX_FRAMES || channels.some((channel) => channel.length !== frameCount)) {
    throw new Error('Mastering channels must have matching, non-empty lengths within the ten-minute limit.');
  }
  let sumSquares = 0;
  let peak = 0;
  let count = 0;
  for (const channel of channels) for (const sample of channel) {
    if (!Number.isFinite(sample)) throw new Error('Mastering input contains a non-finite sample.');
    sumSquares += sample * sample;
    peak = Math.max(peak, Math.abs(sample));
    count += 1;
  }
  const rms = Math.sqrt(sumSquares / count);
  const rmsDbfs = toDb(rms);
  const samplePeakDbfs = toDb(peak);
  return {
    rmsDbfs,
    samplePeakDbfs,
    crestFactorDb: rms > 0 ? samplePeakDbfs - rmsDbfs : 0,
    frameCount,
    channelCount: channels.length,
    sampleRate,
  };
}

const DEFAULT_COMPRESSOR: CompressorSettings = {
  thresholdDb: -24,
  ratio: 2.5,
  attackMs: 10,
  releaseMs: 120,
  kneeDb: 6,
  makeupGainDb: 0,
};

export function compressPcm(
  inputChannels: readonly Float32Array[],
  sampleRate: number,
  settings: Partial<CompressorSettings> = {},
): { channels: Float32Array[]; analysis: CompressorAnalysis } {
  const config = { ...DEFAULT_COMPRESSOR, ...settings };
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000 ||
      !inputChannels.length || inputChannels.length > 2 ||
      !inputChannels[0].length || inputChannels.some((channel) => channel.length !== inputChannels[0].length)) {
    throw new Error('Compression requires matching mono/stereo PCM at a supported sample rate.');
  }
  if (!Number.isFinite(config.thresholdDb) || config.thresholdDb < -48 || config.thresholdDb > -6 ||
      !Number.isFinite(config.ratio) || config.ratio < 1 || config.ratio > 12 ||
      !Number.isFinite(config.attackMs) || config.attackMs < 1 || config.attackMs > 100 ||
      !Number.isFinite(config.releaseMs) || config.releaseMs < 10 || config.releaseMs > 1000 ||
      !Number.isFinite(config.kneeDb) || config.kneeDb < 0 || config.kneeDb > 24 ||
      !Number.isFinite(config.makeupGainDb) || config.makeupGainDb < -6 || config.makeupGainDb > 12) {
    throw new Error('Compressor settings are outside the supported safe ranges.');
  }
  const attackCoefficient = Math.exp(-1 / (sampleRate * config.attackMs / 1000));
  const releaseCoefficient = Math.exp(-1 / (sampleRate * config.releaseMs / 1000));
  const makeup = 10 ** (config.makeupGainDb / 20);
  const output = inputChannels.map((channel) => new Float32Array(channel.length));
  let envelope = 0;
  let totalReduction = 0;
  let maximumReduction = 0;
  const kneeHalf = config.kneeDb / 2;
  for (let frame = 0; frame < inputChannels[0].length; frame += 1) {
    let detector = 0;
    for (const channel of inputChannels) {
      const sample = channel[frame];
      if (!Number.isFinite(sample)) throw new Error('Compressor input contains a non-finite sample.');
      detector = Math.max(detector, Math.abs(sample));
    }
    const coefficient = detector > envelope ? attackCoefficient : releaseCoefficient;
    envelope = coefficient * envelope + (1 - coefficient) * detector;
    const levelDb = toDb(envelope);
    const over = levelDb - config.thresholdDb;
    let reductionDb = 0;
    if (config.kneeDb > 0 && over > -kneeHalf && over < kneeHalf) {
      const kneeCurve = ((over + kneeHalf) ** 2 / (2 * config.kneeDb)) * (1 - 1 / config.ratio);
      reductionDb = -kneeCurve;
    } else if (over >= kneeHalf) {
      reductionDb = -(over * (1 - 1 / config.ratio));
    }
    const gain = 10 ** (reductionDb / 20) * makeup;
    for (let channel = 0; channel < inputChannels.length; channel += 1) {
      output[channel][frame] = inputChannels[channel][frame] * gain;
    }
    const positiveReduction = Math.max(0, -reductionDb);
    maximumReduction = Math.max(maximumReduction, positiveReduction);
    totalReduction += positiveReduction;
  }
  return {
    channels: output,
    analysis: {
      maximumGainReductionDb: maximumReduction,
      averageGainReductionDb: totalReduction / inputChannels[0].length,
    },
  };
}

export function masterPcmToRmsTarget(
  inputChannels: readonly Float32Array[],
  sampleRate: number,
  options: RmsMasteringOptions = {},
): RmsMasteringResult {
  const target = options.targetRmsDbfs ?? -18;
  const ceiling = options.peakCeilingDbfs ?? -1;
  const maxGain = options.maxGainDb ?? MAX_GAIN_DB;
  if (!Number.isFinite(target) || target < MIN_TARGET_DBFS || target > MAX_TARGET_DBFS) {
    throw new Error('RMS target must be between -36 and -9 dBFS.');
  }
  if (!Number.isFinite(ceiling) || ceiling < MIN_CEILING_DBFS || ceiling > MAX_CEILING_DBFS) {
    throw new Error('Sample-peak ceiling must be between -6 and -0.5 dBFS.');
  }
  if (!Number.isFinite(maxGain) || maxGain < 0 || maxGain > MAX_GAIN_DB) {
    throw new Error('Mastering gain limit must be between 0 and +12 dB.');
  }
  const analysisBefore = analyzeMasteringPcm(inputChannels, sampleRate);
  if (analysisBefore.rmsDbfs <= -119) {
    throw new Error('Cannot RMS-normalise digital silence. Add or select a non-silent source.');
  }
  const compressed = options.compressor ? compressPcm(inputChannels, sampleRate, options.compressor) : null;
  const workingChannels = compressed?.channels ?? inputChannels.map((channel) => channel.slice());
  const workingAnalysis = analyzeMasteringPcm(workingChannels, sampleRate);
  const requestedGainDb = Math.min(maxGain, target - workingAnalysis.rmsDbfs);
  const ceilingDb = ceiling - workingAnalysis.samplePeakDbfs;
  const appliedGainDb = Math.min(requestedGainDb, ceilingDb);
  const gain = 10 ** (appliedGainDb / 20);
  const channels = workingChannels.map((channel) => Float32Array.from(channel, (sample) => sample * gain));
  const analysisAfter = analyzeMasteringPcm(channels, sampleRate);
  return {
    channels,
    analysisBefore,
    analysisAfter,
    appliedGainDb,
    peakLimited: appliedGainDb < requestedGainDb - 1e-6,
    compressor: compressed?.analysis ?? null,
  };
}

export async function masterAudioBlobToRmsTarget(
  blob: Blob,
  options: RmsMasteringOptions = {},
  createContext: () => AudioContext = () => new AudioContext(),
): Promise<{ blob: Blob; result: RmsMasteringResult }> {
  if (blob.size === 0 || blob.size > 25 * 1024 * 1024 || !blob.type.startsWith('audio/')) {
    throw new Error('Choose a non-empty audio asset no larger than 25 MiB.');
  }
  const context = createContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    if (decoded.duration > 600 || decoded.numberOfChannels < 1 || decoded.numberOfChannels > 2) {
      throw new Error('Mobile-safe mastering supports mono/stereo tracks up to ten minutes.');
    }
    const outputBytes = decoded.length * decoded.numberOfChannels * 2 + 44;
    if (outputBytes > MAX_OUTPUT_BYTES) throw new Error('Mastered WAV exceeds the 100 MiB library limit.');
    const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index));
    const result = masterPcmToRmsTarget(channels, decoded.sampleRate, options);
    return { blob: encodePcm16Wav(result.channels, decoded.sampleRate), result };
  } finally {
    await context.close().catch(() => undefined);
  }
}
