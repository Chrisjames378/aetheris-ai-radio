import { StationGenre } from '../types/radio';

export type RgbTuple = [number, number, number];

export interface VisualizerPalette {
  base: RgbTuple;
  mid: RgbTuple;
  crest: RgbTuple;
  peakCore: RgbTuple;
  peakGlow: RgbTuple;
  wave: RgbTuple;
  waveFill: RgbTuple;
}

const STATION_PALETTES: Record<StationGenre, VisualizerPalette> = {
  witchhouse: {
    base: [180, 62, 24],
    mid: [245, 158, 11],
    crest: [251, 113, 133],
    peakCore: [254, 243, 199],
    peakGlow: [251, 146, 60],
    wave: [253, 186, 116],
    waveFill: [245, 158, 11],
  },
  wave: {
    base: [14, 116, 144],
    mid: [56, 189, 248],
    crest: [167, 139, 250],
    peakCore: [224, 242, 254],
    peakGlow: [56, 189, 248],
    wave: [125, 211, 252],
    waveFill: [56, 189, 248],
  },
  future_garage: {
    base: [6, 95, 70],
    mid: [16, 185, 129],
    crest: [251, 191, 36],
    peakCore: [236, 253, 245],
    peakGlow: [52, 211, 153],
    wave: [110, 231, 183],
    waveFill: [16, 185, 129],
  },
  progressive_trance: {
    base: [91, 33, 182],
    mid: [167, 139, 250],
    crest: [56, 189, 248],
    peakCore: [243, 232, 255],
    peakGlow: [192, 132, 252],
    wave: [196, 181, 253],
    waveFill: [167, 139, 250],
  },
};

const STREAM_PALETTE: VisualizerPalette = {
  base: [5, 118, 92],
  mid: [16, 185, 129],
  crest: [56, 189, 248],
  peakCore: [236, 253, 245],
  peakGlow: [52, 211, 153],
  wave: [52, 211, 153],
  waveFill: [16, 185, 129],
};

const STANDBY_PALETTE: VisualizerPalette = {
  base: [51, 65, 85],
  mid: [100, 116, 139],
  crest: [245, 158, 11],
  peakCore: [203, 213, 225],
  peakGlow: [148, 163, 184],
  wave: [148, 163, 184],
  waveFill: [100, 116, 139],
};

const DYNAMIC_PALETTES: VisualizerPalette[] = [
  {
    base: [153, 27, 27],
    mid: [244, 63, 94],
    crest: [251, 191, 36],
    peakCore: [255, 228, 230],
    peakGlow: [251, 113, 133],
    wave: [253, 164, 175],
    waveFill: [244, 63, 94],
  },
  {
    base: [21, 94, 117],
    mid: [34, 211, 238],
    crest: [163, 230, 53],
    peakCore: [236, 254, 255],
    peakGlow: [103, 232, 249],
    wave: [165, 243, 252],
    waveFill: [34, 211, 238],
  },
  {
    base: [63, 98, 18],
    mid: [132, 204, 22],
    crest: [45, 212, 191],
    peakCore: [247, 254, 231],
    peakGlow: [163, 230, 53],
    wave: [190, 242, 100],
    waveFill: [132, 204, 22],
  },
  {
    base: [112, 26, 117],
    mid: [217, 70, 239],
    crest: [56, 189, 248],
    peakCore: [250, 232, 255],
    peakGlow: [232, 121, 249],
    wave: [240, 171, 252],
    waveFill: [217, 70, 239],
  },
  {
    base: [154, 52, 18],
    mid: [249, 115, 22],
    crest: [52, 211, 153],
    peakCore: [255, 237, 213],
    peakGlow: [251, 146, 60],
    wave: [253, 186, 116],
    waveFill: [249, 115, 22],
  },
];

const CORE_HEX_ACCENTS: Record<
  string,
  { primary: string; secondary: string; crest: string; bg0: string; bg1: string }
> = {
  witchhouse: { primary: '#F59E0B', secondary: '#FB7185', crest: '#FEF3C7', bg0: '#070609', bg1: '#1C0D18' },
  wave: { primary: '#22D3EE', secondary: '#F472B6', crest: '#E0F2FE', bg0: '#060A13', bg1: '#0E1C33' },
  future_garage: { primary: '#10B981', secondary: '#FBBF24', crest: '#ECFDF5', bg0: '#070C0B', bg1: '#0D211D' },
  progressive_trance: { primary: '#A78BFA', secondary: '#38BDF8', crest: '#F3E8FF', bg0: '#090714', bg1: '#1B1136' },
};

const DYNAMIC_HEX_ACCENTS = [
  { primary: '#F43F5E', secondary: '#FBBF24', crest: '#FFE4E6', bg0: '#10060A', bg1: '#260C16' },
  { primary: '#22D3EE', secondary: '#A3E635', crest: '#ECFEFF', bg0: '#060E12', bg1: '#0C242B' },
  { primary: '#84CC16', secondary: '#2DD4BF', crest: '#F7FEE7', bg0: '#080E06', bg1: '#14240D' },
  { primary: '#D946EF', secondary: '#38BDF8', crest: '#FAE8FF', bg0: '#100614', bg1: '#260D30' },
  { primary: '#F97316', secondary: '#34D399', crest: '#FFEDD5', bg0: '#120905', bg1: '#261409' },
];

function hashStationKey(stationId: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < stationId.length; i++) {
    h ^= stationId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function getStationVisualAccent(
  stationId: StationGenre | undefined
): { primary: string; secondary: string; crest: string; bg0: string; bg1: string } {
  const key = stationId || 'witchhouse';
  if (CORE_HEX_ACCENTS[key]) return CORE_HEX_ACCENTS[key];
  return DYNAMIC_HEX_ACCENTS[hashStationKey(key) % DYNAMIC_HEX_ACCENTS.length];
}

export function getTargetVisualizerPalette(
  stationId: StationGenre | undefined,
  isStreamActive: boolean,
  isLive: boolean
): VisualizerPalette {
  if (!isLive) {
    return STANDBY_PALETTE;
  }
  if (isStreamActive) {
    return STREAM_PALETTE;
  }
  if (stationId && STATION_PALETTES[stationId]) {
    return STATION_PALETTES[stationId];
  }
  if (stationId) {
    return DYNAMIC_PALETTES[hashStationKey(stationId) % DYNAMIC_PALETTES.length];
  }
  return STATION_PALETTES.witchhouse;
}

export function clonePalette(src: VisualizerPalette): VisualizerPalette {
  return {
    base: [...src.base],
    mid: [...src.mid],
    crest: [...src.crest],
    peakCore: [...src.peakCore],
    peakGlow: [...src.peakGlow],
    wave: [...src.wave],
    waveFill: [...src.waveFill],
  };
}

function lerpTuple(current: RgbTuple, target: RgbTuple, t: number): void {
  current[0] += (target[0] - current[0]) * t;
  current[1] += (target[1] - current[1]) * t;
  current[2] += (target[2] - current[2]) * t;
}

export function lerpVisualizerPalette(
  current: VisualizerPalette,
  target: VisualizerPalette,
  t: number
): void {
  lerpTuple(current.base, target.base, t);
  lerpTuple(current.mid, target.mid, t);
  lerpTuple(current.crest, target.crest, t);
  lerpTuple(current.peakCore, target.peakCore, t);
  lerpTuple(current.peakGlow, target.peakGlow, t);
  lerpTuple(current.wave, target.wave, t);
  lerpTuple(current.waveFill, target.waveFill, t);
}

export function rgbMix(
  a: RgbTuple,
  b: RgbTuple,
  t: number,
  out: RgbTuple
): RgbTuple {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  out[0] = a[0] + (b[0] - a[0]) * k;
  out[1] = a[1] + (b[1] - a[1]) * k;
  out[2] = a[2] + (b[2] - a[2]) * k;
  return out;
}

export function rgbaStr(rgb: RgbTuple, alpha: number): string {
  const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha;
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${a.toFixed(3)})`;
}

const OBSIDIAN_RGB: RgbTuple = [9, 11, 14];

/**
 * Continuous 5-stop gradient sampler for waterfall & per-band fluid color interpolation.
 * t in [0, 1] maps smoothly from obsidian -> base -> mid -> crest -> peakCore.
 */
export function sampleFluidSpectrumColor(
  palette: VisualizerPalette,
  t: number,
  out: RgbTuple
): RgbTuple {
  const v = t < 0 ? 0 : t > 1 ? 1 : t;
  if (v < 0.18) {
    return rgbMix(OBSIDIAN_RGB, palette.base, v / 0.18, out);
  }
  if (v < 0.48) {
    return rgbMix(palette.base, palette.mid, (v - 0.18) / 0.3, out);
  }
  if (v < 0.78) {
    return rgbMix(palette.mid, palette.crest, (v - 0.48) / 0.3, out);
  }
  return rgbMix(palette.crest, palette.peakCore, (v - 0.78) / 0.22, out);
}
