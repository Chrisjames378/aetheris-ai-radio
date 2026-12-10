import {
  FilterType,
  OscWaveform,
  StationGenre,
  SynthPatch,
} from '../types/radio';

export const PRESETS_STORAGE_KEY = 'aetheris_synth_presets_v1';
export const PRESETS_UPDATED_EVENT = 'aetheris:presets-updated';

export interface SavedSynthPreset {
  id: string;
  name: string;
  genre: StationGenre;
  savedAt: number;
  patch: SynthPatch;
}

const VALID_WAVES: OscWaveform[] = ['sawtooth', 'square', 'triangle', 'sine'];
const VALID_FILTERS: FilterType[] = ['lowpass', 'bandpass', 'highpass'];

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function sanitizeNumberArray(
  arr: unknown,
  fallback: number[],
  min: number,
  max: number
): number[] {
  if (!Array.isArray(arr) || arr.length !== 16) return [...fallback];
  return arr.map((v, i) => {
    const num = Number(v);
    return Number.isFinite(num) ? clamp(num, min, max) : fallback[i];
  });
}

function sanitizeNoteArray(
  arr: unknown,
  fallback: (number | null)[]
): (number | null)[] {
  if (!Array.isArray(arr) || arr.length !== 16) return [...fallback];
  return arr.map((v) => {
    if (v === null || v === undefined || Number(v) < 0) return null;
    const num = Math.round(Number(v));
    return Number.isFinite(num) ? clamp(num, 0, 15) : null;
  });
}

export function slugifyPresetName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'custom-patch'
  );
}

export function triggerPresetJsonDownload(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function exportSynthPatchJson(
  name: string,
  genre: StationGenre,
  patch: SynthPatch
) {
  const cleanName = name.trim() || patch.title;
  const payload = {
    schema: 'aetheris.synthpatch.v1',
    name: cleanName,
    genre,
    exportedAt: new Date().toISOString(),
    patch: { ...patch, title: cleanName },
  };
  triggerPresetJsonDownload(`${slugifyPresetName(cleanName)}.synthpatch.json`, payload);
  return cleanName;
}

export function readStoredPresets(): SavedSynthPreset[] {
  try {
    const raw = window.localStorage.getItem(PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeStoredPresets(presets: SavedSynthPreset[]) {
  window.localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets));
  window.dispatchEvent(new CustomEvent(PRESETS_UPDATED_EVENT));
}

export function savePresetLocally(
  name: string,
  genre: StationGenre,
  patch: SynthPatch
): { presets: SavedSynthPreset[]; saved: SavedSynthPreset } {
  const existing = readStoredPresets();
  const cleanName = name.trim() || patch.title;
  const savedPatch: SynthPatch = {
    ...patch,
    title: cleanName,
  };
  const existingIdx = existing.findIndex(
    (p) => p.name.toLowerCase() === cleanName.toLowerCase()
  );
  const newEntry: SavedSynthPreset = {
    id: existingIdx >= 0 ? existing[existingIdx].id : `preset-${Date.now()}`,
    name: cleanName,
    genre,
    savedAt: Date.now(),
    patch: savedPatch,
  };
  const next =
    existingIdx >= 0
      ? existing.map((p, i) => (i === existingIdx ? newEntry : p))
      : [newEntry, ...existing];
  writeStoredPresets(next);
  return { presets: next, saved: newEntry };
}

export function parseImportedPatch(
  raw: unknown,
  fallback: SynthPatch
): { patch: SynthPatch; presetName: string; genre?: StationGenre } {
  if (!raw || typeof raw !== 'object') {
    throw new Error('JSON root must be an object.');
  }

  const record = raw as Record<string, unknown>;
  const candidate =
    record.patch && typeof record.patch === 'object'
      ? (record.patch as Record<string, unknown>)
      : record;

  if (
    typeof candidate.bpm !== 'number' &&
    typeof candidate.filterCutoff !== 'number' &&
    !candidate.steps
  ) {
    throw new Error(
      'File does not match the SynthPatch schema (missing synthesis parameters).'
    );
  }

  const stepsRaw =
    candidate.steps && typeof candidate.steps === 'object'
      ? (candidate.steps as Record<string, unknown>)
      : {};

  const osc1 = VALID_WAVES.includes(candidate.osc1Wave as OscWaveform)
    ? (candidate.osc1Wave as OscWaveform)
    : fallback.osc1Wave;
  const osc2 = VALID_WAVES.includes(candidate.osc2Wave as OscWaveform)
    ? (candidate.osc2Wave as OscWaveform)
    : fallback.osc2Wave;
  const filterType = VALID_FILTERS.includes(candidate.filterType as FilterType)
    ? (candidate.filterType as FilterType)
    : fallback.filterType;

  const title =
    typeof candidate.title === 'string' && candidate.title.trim()
      ? candidate.title.trim()
      : typeof record.name === 'string' && record.name.trim()
        ? record.name.trim()
        : 'Imported Custom Patch';

  const patch: SynthPatch = {
    id: `custom-${Date.now()}`,
    title,
    authorModels: Array.isArray(candidate.authorModels)
      ? candidate.authorModels.map(String).slice(0, 6)
      : ['Custom User Preset'],
    evolutionNote:
      typeof candidate.evolutionNote === 'string' &&
      candidate.evolutionNote.trim()
        ? candidate.evolutionNote
        : 'Loaded from user SynthPatch JSON.',
    bpm: Math.round(clamp(Number(candidate.bpm ?? fallback.bpm), 55, 160)),
    swing: Number(clamp(Number(candidate.swing ?? fallback.swing), 0, 0.35).toFixed(2)),
    rootMidi: Math.round(
      clamp(Number(candidate.rootMidi ?? fallback.rootMidi), 28, 64)
    ),
    scaleIntervals:
      Array.isArray(candidate.scaleIntervals) &&
      candidate.scaleIntervals.length >= 5
        ? candidate.scaleIntervals
            .slice(0, 7)
            .map((n) => clamp(Math.round(Number(n) || 0), 0, 11))
        : [...fallback.scaleIntervals],
    osc1Wave: osc1,
    osc2Wave: osc2,
    detuneCents: Math.round(
      clamp(Number(candidate.detuneCents ?? fallback.detuneCents), 0, 50)
    ),
    subLevel: Number(
      clamp(Number(candidate.subLevel ?? fallback.subLevel), 0, 1).toFixed(2)
    ),
    noiseLevel: Number(
      clamp(Number(candidate.noiseLevel ?? fallback.noiseLevel), 0, 0.4).toFixed(
        2
      )
    ),
    filterType,
    filterCutoff: Math.round(
      clamp(Number(candidate.filterCutoff ?? fallback.filterCutoff), 180, 8000)
    ),
    filterResonance: Number(
      clamp(
        Number(candidate.filterResonance ?? fallback.filterResonance),
        0.5,
        14
      ).toFixed(1)
    ),
    lfoRate: Number(
      clamp(Number(candidate.lfoRate ?? fallback.lfoRate), 0.05, 6).toFixed(2)
    ),
    lfoDepth: Math.round(
      clamp(Number(candidate.lfoDepth ?? fallback.lfoDepth), 0, 2000)
    ),
    attack: Number(
      clamp(Number(candidate.attack ?? fallback.attack), 0.005, 0.5).toFixed(3)
    ),
    decay: Number(
      clamp(Number(candidate.decay ?? fallback.decay), 0.05, 1.2).toFixed(2)
    ),
    sustain: Number(
      clamp(Number(candidate.sustain ?? fallback.sustain), 0.05, 1).toFixed(2)
    ),
    release: Number(
      clamp(Number(candidate.release ?? fallback.release), 0.1, 2).toFixed(2)
    ),
    drive: Number(
      clamp(Number(candidate.drive ?? fallback.drive), 0, 0.9).toFixed(2)
    ),
    reverbMix: Number(
      clamp(Number(candidate.reverbMix ?? fallback.reverbMix), 0, 0.9).toFixed(2)
    ),
    delayMix: Number(
      clamp(Number(candidate.delayMix ?? fallback.delayMix), 0, 0.85).toFixed(2)
    ),
    delayTimeBeats: Number(
      clamp(
        Number(candidate.delayTimeBeats ?? fallback.delayTimeBeats),
        0.125,
        1.5
      ).toFixed(3)
    ),
    steps: {
      kick: sanitizeNumberArray(stepsRaw.kick, fallback.steps.kick, 0, 1),
      snare: sanitizeNumberArray(stepsRaw.snare, fallback.steps.snare, 0, 1),
      hat: sanitizeNumberArray(stepsRaw.hat, fallback.steps.hat, 0, 1),
      bass: sanitizeNoteArray(stepsRaw.bass, fallback.steps.bass),
      lead: sanitizeNoteArray(stepsRaw.lead, fallback.steps.lead),
      padChords: Array.isArray(stepsRaw.padChords)
        ? (stepsRaw.padChords as number[][]).slice(0, 8)
        : fallback.steps.padChords,
    },
    ...(candidate.automation && typeof candidate.automation === 'object'
      ? { automation: candidate.automation as SynthPatch['automation'] }
      : {}),
    ...(candidate.spatial && typeof candidate.spatial === 'object'
      ? { spatial: candidate.spatial as SynthPatch['spatial'] }
      : {}),
  };

  const presetName =
    typeof record.name === 'string' && record.name.trim()
      ? record.name.trim()
      : title;

  const rawGenre =
    typeof record.genre === 'string' ? record.genre.trim().toLowerCase() : '';
  const genre =
    rawGenre && /^[a-z0-9_-]{2,48}$/.test(rawGenre) ? (rawGenre as StationGenre) : undefined;

  return { patch, presetName, genre };
}
