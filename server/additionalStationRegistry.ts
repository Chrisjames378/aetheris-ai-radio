import type { StationMemory, StationState, SynthPatch } from '../src/types/radio.ts';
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

function buildStationPatch(seed: SynthPatch, id: AdditionalStationId, title: string, bpm: number, swing: number, note: string): SynthPatch {
  return {
    ...seed,
    id: `aetheris-${id}-initial`,
    title,
    bpm,
    swing,
    authorModels: ['H-289 · Pulse', 'H-118 · Lumen'],
    evolutionNote: note,
    steps: {
      kick: [...seed.steps.kick],
      snare: [...seed.steps.snare],
      hat: [...seed.steps.hat],
      bass: [...seed.steps.bass],
      lead: [...seed.steps.lead],
      padChords: seed.steps.padChords.map((chord) => [...chord]),
    },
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
