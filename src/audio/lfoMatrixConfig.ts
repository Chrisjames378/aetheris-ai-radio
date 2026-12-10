import {
  LfoDestination,
  LfoRoutingMatrix,
  LfoRoutingTargetConfig,
  LfoWaveform,
  StationGenre,
  SynthPatch,
} from '../types/radio';

export interface WavetableFrameMeta {
  index: number;
  name: string;
  harmonicsLabel: string;
}

export const WAVETABLE_FRAMES: WavetableFrameMeta[] = [
  { index: 0, name: 'Pure Sine', harmonicsLabel: 'Fundamental' },
  { index: 1, name: 'Warm Sub', harmonicsLabel: '1st–3rd Odd' },
  { index: 2, name: 'Formant Choir', harmonicsLabel: 'Vocal Peak' },
  { index: 3, name: 'Reese Saw', harmonicsLabel: 'Rich 1/n' },
  { index: 4, name: 'Hollow PWM', harmonicsLabel: 'Odd Pulse' },
  { index: 5, name: 'Metallic Bell', harmonicsLabel: 'FM Partials' },
  { index: 6, name: 'Acid Resonant', harmonicsLabel: 'Filter Spike' },
  { index: 7, name: 'Hyper Super', harmonicsLabel: 'Full Stack' },
];

export const LFO_DESTINATIONS: {
  id: LfoDestination;
  label: string;
  unit: string;
  description: string;
}[] = [
  {
    id: 'filterCutoff',
    label: 'Filter Cutoff',
    unit: 'Hz sweep',
    description: 'Bipolar low/band/high-pass frequency modulation',
  },
  {
    id: 'filterResonance',
    label: 'Resonance (Q)',
    unit: 'Q peaks',
    description: 'Modulates filter emphasis and acid harmonic bite',
  },
  {
    id: 'stereoPan',
    label: 'Stereo Pan',
    unit: 'L ↔ R',
    description: 'Auto-pans harmonic voices across the 3D soundstage',
  },
  {
    id: 'wavetableIndex',
    label: 'Wavetable Index',
    unit: 'WT morph',
    description: 'Crossfades continuously across the 8-frame harmonic table',
  },
];

export const LFO_WAVEFORMS: LfoWaveform[] = [
  'sine',
  'triangle',
  'sawtooth',
  'square',
];

export const DEFAULT_LFO_MATRIX_BY_GENRE: Record<StationGenre, LfoRoutingMatrix> = {
  witchhouse: {
    filterCutoff: {
      enabled: true,
      waveform: 'sine',
      rateHz: 0.32,
      amount: 0.45,
      syncToBpm: true,
    },
    filterResonance: {
      enabled: false,
      waveform: 'triangle',
      rateHz: 0.25,
      amount: 0.28,
      syncToBpm: true,
    },
    stereoPan: {
      enabled: true,
      waveform: 'sine',
      rateHz: 0.18,
      amount: 0.36,
      syncToBpm: false,
    },
    wavetableIndex: {
      enabled: true,
      waveform: 'triangle',
      rateHz: 0.22,
      amount: 0.32,
      syncToBpm: true,
    },
  },
  wave: {
    filterCutoff: {
      enabled: true,
      waveform: 'triangle',
      rateHz: 0.48,
      amount: 0.42,
      syncToBpm: true,
    },
    filterResonance: {
      enabled: false,
      waveform: 'sine',
      rateHz: 0.35,
      amount: 0.2,
      syncToBpm: false,
    },
    stereoPan: {
      enabled: true,
      waveform: 'sine',
      rateHz: 0.38,
      amount: 0.52,
      syncToBpm: true,
    },
    wavetableIndex: {
      enabled: true,
      waveform: 'sine',
      rateHz: 0.28,
      amount: 0.38,
      syncToBpm: true,
    },
  },
  future_garage: {
    filterCutoff: {
      enabled: true,
      waveform: 'sine',
      rateHz: 0.55,
      amount: 0.38,
      syncToBpm: true,
    },
    filterResonance: {
      enabled: true,
      waveform: 'triangle',
      rateHz: 0.42,
      amount: 0.24,
      syncToBpm: true,
    },
    stereoPan: {
      enabled: true,
      waveform: 'triangle',
      rateHz: 0.65,
      amount: 0.44,
      syncToBpm: false,
    },
    wavetableIndex: {
      enabled: false,
      waveform: 'sine',
      rateHz: 0.3,
      amount: 0.25,
      syncToBpm: true,
    },
  },
  progressive_trance: {
    filterCutoff: {
      enabled: true,
      waveform: 'sawtooth',
      rateHz: 0.85,
      amount: 0.58,
      syncToBpm: true,
    },
    filterResonance: {
      enabled: true,
      waveform: 'sine',
      rateHz: 0.45,
      amount: 0.32,
      syncToBpm: true,
    },
    stereoPan: {
      enabled: true,
      waveform: 'sine',
      rateHz: 0.52,
      amount: 0.48,
      syncToBpm: true,
    },
    wavetableIndex: {
      enabled: true,
      waveform: 'triangle',
      rateHz: 0.62,
      amount: 0.44,
      syncToBpm: true,
    },
  },
};

export const DEFAULT_WAVETABLE_INDEX_BY_GENRE: Record<StationGenre, number> = {
  witchhouse: 0.44,
  wave: 0.62,
  future_garage: 0.32,
  progressive_trance: 0.78,
};

function sanitizeSlot(
  raw: Partial<LfoRoutingTargetConfig> | undefined,
  fallback: LfoRoutingTargetConfig
): LfoRoutingTargetConfig {
  const wf = raw?.waveform;
  const waveform: LfoWaveform =
    wf && LFO_WAVEFORMS.includes(wf) ? wf : fallback.waveform;
  const rateRaw = Number(raw?.rateHz ?? fallback.rateHz);
  const amtRaw = Number(raw?.amount ?? fallback.amount);
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : fallback.enabled,
    waveform,
    rateHz: Number(
      (Number.isFinite(rateRaw) ? Math.min(12, Math.max(0.05, rateRaw)) : fallback.rateHz).toFixed(2)
    ),
    amount: Number(
      (Number.isFinite(amtRaw) ? Math.min(1, Math.max(-1, amtRaw)) : fallback.amount).toFixed(2)
    ),
    syncToBpm:
      typeof raw?.syncToBpm === 'boolean' ? raw.syncToBpm : fallback.syncToBpm,
  };
}

const LFO_PROFILES: LfoRoutingMatrix[] = [
  DEFAULT_LFO_MATRIX_BY_GENRE.witchhouse,
  DEFAULT_LFO_MATRIX_BY_GENRE.wave,
  DEFAULT_LFO_MATRIX_BY_GENRE.future_garage,
  DEFAULT_LFO_MATRIX_BY_GENRE.progressive_trance,
];

const WT_PROFILES: number[] = [0.44, 0.62, 0.32, 0.78];

function hashGenreIdx(genre: string): number {
  let hash = 0;
  for (let i = 0; i < genre.length; i++) {
    hash = (hash * 31 + genre.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function getDefaultLfoMatrixForGenre(
  genre: StationGenre = 'witchhouse'
): LfoRoutingMatrix {
  if (DEFAULT_LFO_MATRIX_BY_GENRE[genre]) {
    return DEFAULT_LFO_MATRIX_BY_GENRE[genre];
  }
  return LFO_PROFILES[hashGenreIdx(genre) % LFO_PROFILES.length];
}

export function getDefaultWavetableIndexForGenre(
  genre: StationGenre = 'witchhouse'
): number {
  if (typeof DEFAULT_WAVETABLE_INDEX_BY_GENRE[genre] === 'number') {
    return DEFAULT_WAVETABLE_INDEX_BY_GENRE[genre];
  }
  return WT_PROFILES[hashGenreIdx(genre) % WT_PROFILES.length];
}

export function resolvePatchLfoMatrix(
  patch: SynthPatch | null | undefined,
  genre: StationGenre = 'witchhouse'
): LfoRoutingMatrix {
  const defaults = getDefaultLfoMatrixForGenre(genre);
  const raw = patch?.lfoMatrix;
  return {
    filterCutoff: sanitizeSlot(raw?.filterCutoff, defaults.filterCutoff),
    filterResonance: sanitizeSlot(raw?.filterResonance, defaults.filterResonance),
    stereoPan: sanitizeSlot(raw?.stereoPan, defaults.stereoPan),
    wavetableIndex: sanitizeSlot(raw?.wavetableIndex, defaults.wavetableIndex),
  };
}

export function resolvePatchWavetableIndex(
  patch: SynthPatch | null | undefined,
  genre: StationGenre = 'witchhouse'
): number {
  const val = patch?.wavetableIndex;
  if (typeof val === 'number' && Number.isFinite(val)) {
    return Math.min(1, Math.max(0, val));
  }
  return getDefaultWavetableIndexForGenre(genre);
}

export function sampleLfoWaveform(waveform: LfoWaveform, phase01: number): number {
  const p = ((phase01 % 1) + 1) % 1;
  switch (waveform) {
    case 'triangle':
      return p < 0.25 ? p * 4 : p < 0.75 ? 2 - p * 4 : p * 4 - 4;
    case 'sawtooth':
      return p * 2 - 1;
    case 'square':
      return p < 0.5 ? 1 : -1;
    case 'sine':
    default:
      return Math.sin(p * Math.PI * 2);
  }
}

export function computeSyncedLfoHz(slot: LfoRoutingTargetConfig, bpm: number): number {
  if (!slot.syncToBpm) return slot.rateHz;
  // Scale rate smoothly relative to 120 BPM quarter-note grid
  const bpmFactor = Math.max(55, Math.min(165, bpm)) / 120;
  return Math.min(12, Math.max(0.05, slot.rateHz * bpmFactor));
}

export function describeWavetableFrame(norm01: number): WavetableFrameMeta {
  const clamped = Math.min(1, Math.max(0, norm01));
  const idx = Math.min(
    WAVETABLE_FRAMES.length - 1,
    Math.round(clamped * (WAVETABLE_FRAMES.length - 1))
  );
  return WAVETABLE_FRAMES[idx];
}
