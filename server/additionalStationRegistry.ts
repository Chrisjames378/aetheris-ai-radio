import type { SegmentType, StationMemory, StationState, SynthPatch } from '../src/types/radio.ts';
import { ADDITIONAL_STATION_PROFILES } from '../src/lib/stationProfiles.ts';

export type AdditionalStationId = (typeof ADDITIONAL_STATION_PROFILES)[number]['id'];
export type StationReactionTallies = Record<'fire' | 'hypnotic' | 'deep' | 'euphoric' | 'drop', number>;

export interface AdditionalStationBootstrap {
  stations: Record<AdditionalStationId, StationState>;
  memories: Record<AdditionalStationId, StationMemory>;
  reactions: Record<AdditionalStationId, StationReactionTallies>;
  health: Record<AdditionalStationId, {
    cycleSuccessCount: number;
    cycleFailureCount: number;
    lastCycleDurationMs: number | null;
    lastSuccessAt: number | null;
    lastErrorMessage: string | null;
  }>;
}

const HOSTS = [
  { modelId: 'H-289', name: 'Pulse', role: 'AI Radio Host', voiceName: 'Fenrir' as const, voiceStyle: 'Clear, engaging specialist radio presenter' },
  { modelId: 'H-118', name: 'Lumen', role: 'Music Curator and Co-host', voiceName: 'Kore' as const, voiceStyle: 'Warm, expressive music-focused co-host' },
] as const;

function buildGenreSteps(seed: SynthPatch, id: AdditionalStationId): SynthPatch['steps'] {
  const patterns: Record<AdditionalStationId, Pick<SynthPatch['steps'], 'kick' | 'snare' | 'hat' | 'bass' | 'lead'>> = {
    drum_and_bass: {
      kick: [1, 0, 0.45, 0, 0, 0.65, 0, 0.3, 1, 0, 0.45, 0, 0, 0.65, 0, 0.3],
      snare: [0, 0, 0, 0, 1, 0, 0, 0.35, 0, 0, 0, 0, 1, 0, 0, 0.35],
      hat: [0.7, 0.3, 0.85, 0.35, 0.65, 0.4, 0.9, 0.35, 0.7, 0.3, 0.85, 0.35, 0.65, 0.4, 0.9, 0.35],
      bass: [0, null, 3, null, 5, null, 3, null, 0, null, 7, null, 5, null, 3, null],
      lead: [7, null, 9, 11, null, 9, null, 7, 5, null, 7, 9, null, 7, null, 5],
    },
    dubstep: {
      kick: [1, 0, 0, 0.25, 0, 0, 0.55, 0, 1, 0, 0, 0.25, 0, 0, 0.55, 0],
      snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      hat: [0.65, 0, 0.35, 0, 0.75, 0, 0.4, 0, 0.65, 0, 0.35, 0, 0.75, 0, 0.4, 0],
      bass: [0, null, null, 3, null, 5, null, null, 0, null, 7, null, null, 5, null, 3],
      lead: [7, null, null, 9, null, 11, null, 9, 7, null, null, 5, null, 7, null, 5],
    },
    chillstep: {
      kick: [0.8, 0, 0, 0, 0, 0, 0.35, 0, 0.75, 0, 0, 0, 0, 0, 0.3, 0],
      snare: [0, 0, 0, 0, 0.7, 0, 0, 0, 0, 0, 0, 0, 0.65, 0, 0, 0],
      hat: [0.35, 0, 0.25, 0, 0.4, 0, 0.25, 0, 0.35, 0, 0.25, 0, 0.4, 0, 0.25, 0],
      bass: [0, null, null, null, 3, null, null, null, 5, null, null, null, 4, null, null, null],
      lead: [7, null, 9, null, null, 11, null, 9, 7, null, 5, null, null, 7, null, 5],
    },
    chill: {
      kick: [0.45, 0, 0, 0, 0, 0, 0.2, 0, 0.4, 0, 0, 0, 0, 0, 0.2, 0],
      snare: [0, 0, 0, 0, 0.25, 0, 0, 0, 0, 0, 0, 0, 0.25, 0, 0, 0],
      hat: [0.18, 0, 0.12, 0, 0.18, 0, 0.12, 0, 0.18, 0, 0.12, 0, 0.18, 0, 0.12, 0],
      bass: [0, null, null, null, null, null, 3, null, 5, null, null, null, null, null, 4, null],
      lead: [7, null, null, 9, null, null, null, null, 5, null, null, 7, null, null, null, null],
    },
  };
  const selected = patterns[id];
  return {
    ...seed.steps,
    kick: [...selected.kick],
    snare: [...selected.snare],
    hat: [...selected.hat],
    bass: [...selected.bass],
    lead: [...selected.lead],
    padChords: seed.steps.padChords.map((chord) => [...chord]),
  };
}

function buildStationPatch(seed: SynthPatch, id: AdditionalStationId, title: string, bpm: number, swing: number, note: string): SynthPatch {
  return {
    ...seed,
    id: `aetheris-${id}-initial`,
    title,
    bpm,
    swing,
    authorModels: ['H-289 · Pulse', 'H-118 · Lumen'],
    evolutionNote: note,
    steps: buildGenreSteps(seed, id),
    automation: seed.automation ? Object.fromEntries(
      Object.entries(seed.automation).map(([key, lane]) => [key, lane ? { ...lane, points: [...lane.points] } : lane])
    ) : undefined,
  };
}

export function createAdditionalStationBootstrap(seedPatch: SynthPatch, now = Date.now()): AdditionalStationBootstrap {
  if (!Number.isFinite(now) || now < 0) throw new Error('Station bootstrap timestamp must be non-negative.');
  const stations = {} as AdditionalStationBootstrap['stations'];
  const memories = {} as AdditionalStationBootstrap['memories'];
  const reactions = {} as AdditionalStationBootstrap['reactions'];
  const health = {} as AdditionalStationBootstrap['health'];

  for (const profile of ADDITIONAL_STATION_PROFILES) {
    const bpm = Math.round((profile.genreSpec.bpmRange[0] + profile.genreSpec.bpmRange[1]) / 2);
    const patch = buildStationPatch(
      seedPatch,
      profile.id,
      `${profile.genreLabel} — Opening Signal`,
      bpm,
      profile.genreSpec.swingRange[0],
      profile.soundDirection,
    );
    stations[profile.id] = {
      id: profile.id,
      name: profile.name,
      frequency: 'Digital',
      genreLabel: profile.genreLabel,
      coverImage: '',
      description: profile.description,
      hosts: HOSTS.map((host) => ({ ...host })) as unknown as StationState['hosts'],
      currentPatch: patch,
      currentTopic: profile.soundDirection,
      currentTrackVotes: { up: 0, down: 0 },
      messages: [{
        id: `init-${profile.id}`,
        stationId: profile.id,
        timestamp: now,
        type: 'host_dialogue',
        topic: `Welcome to ${profile.name}`,
        patchTitle: patch.title,
        votes: { up: 0, down: 0 },
        lines: [
          { speaker: HOSTS[0].name, modelId: HOSTS[0].modelId, text: `Welcome to ${profile.name}, your ${profile.genreLabel} station.` },
          { speaker: HOSTS[1].name, modelId: HOSTS[1].modelId, text: profile.djPresentation },
        ],
      }],
      listenerCount: 0,
      trackStartedAt: now,
      cycleCount: 0,
      isSynthesizing: false,
      genreSpec: profile.genreSpec,
      isAiFounded: false,
    };
    memories[profile.id] = {
      preferredTraits: [profile.soundDirection],
      avoidedTraits: [],
      topRatedPatches: [],
      recentFeedbackNotes: [],
    };
    reactions[profile.id] = { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 };
    health[profile.id] = {
      cycleSuccessCount: 0,
      cycleFailureCount: 0,
      lastCycleDurationMs: null,
      lastSuccessAt: null,
      lastErrorMessage: null,
    };
  }

  return { stations, memories, reactions, health };
}

export interface AdditionalStationScheduleTemplate {
  title: string;
  directive: string;
  type: SegmentType;
}

export function createAdditionalStationScheduleTemplates(): Record<AdditionalStationId, AdditionalStationScheduleTemplate[]> {
  return {
    drum_and_bass: [
      { title: 'Liquid Breakbeat Architecture', directive: 'Develop rolling 2-step breakbeats, ghost snares and a deep controlled sub line; preserve fast D&B momentum and crisp transient separation.', type: 'evolution_cycle' },
      { title: 'Neuro Bass Texture Lab', directive: 'Explore evolving reese movement and syncopated bass call-and-response while keeping kick and snare readable in a dense mix.', type: 'harmonic_shift' },
    ],
    dubstep: [
      { title: 'Half-Time Pressure Session', directive: 'Shape a spacious half-time groove with weighty but clean sub-bass, syncopated mid-bass phrases and deliberate drop dynamics.', type: 'evolution_cycle' },
      { title: 'Bass Modulation Showcase', directive: 'Introduce controlled wavetable and filter movement, leaving clear low-frequency headroom and strong contrast between sparse and dense sections.', type: 'harmonic_shift' },
    ],
    chillstep: [
      { title: 'Melodic Horizon Session', directive: 'Build a gentle half-time rhythm around emotive lead phrases, warm pads and rounded bass; develop the harmony gradually without abrupt drops.', type: 'evolution_cycle' },
      { title: 'Atmospheric Vocal Space', directive: 'Create spacious melodic textures and restrained percussion with long transitions, soft transients and room for expressive vocal phrases.', type: 'harmonic_shift' },
    ],
    chill: [
      { title: 'Quiet Focus Soundscape', directive: 'Compose a low-intensity lo-fi or ambient passage with soft transients, sparse percussion, warm texture and stable, unobtrusive dynamics.', type: 'evolution_cycle' },
      { title: 'Slow Drift Interlude', directive: 'Evolve gentle harmonic colour and subtle stereo ambience slowly; avoid sharp peaks, sudden drops and distracting rhythmic density.', type: 'harmonic_shift' },
    ],
  };
}
