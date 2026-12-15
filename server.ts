import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  INITIAL_PATCHES,
  WORLD_REGION_IDS,
  createCollectiveRegistry,
  createInitialRegionalMood,
  createInitialStationMemory,
  createInitialStations,
} from './server/collectiveRegistry.ts';
import {
  foundNewElectronicStation,
  generateHostDialogueOnly,
  parseGeminiError,
  runSuperintendentCycle,
  synthesizeRadioDialogueAudio,
} from './server/geminiOrchestrator.ts';
import {
  AudioStreamPipeline,
  StreamFormat,
} from './server/audioStreamPipeline.ts';
import {
  loadPersistedCollective,
  savePersistedCollective,
} from './server/persistence.ts';
import { SwarmSuperintendent } from './server/swarmSuperintendent.ts';
import { getAiModelTelemetry } from './server/modelRouter.ts';
import { createIpRateLimiter } from './server/rateLimit.ts';
import { createBroadcastUploadRouter, type BroadcastUploadRouteOptions } from './server/broadcastUploadRouter.ts';
import type { BroadcastPlaybackService } from './server/broadcastPlaybackService.ts';
import {
  generateLyriaTrack,
  LYRIA_PRICE_USD_PER_TRACK,
  MusicGenerationError,
} from './server/musicGeneration.ts';
import { resolvePatchSpatial } from './src/audio/spatialConfig.ts';
import {
  resolvePatchLfoMatrix,
  resolvePatchWavetableIndex,
} from './src/audio/lfoMatrixConfig.ts';
import {
  AiDjQueueItem,
  AiDjTransitionStyle,
  AutoDjConfig,
  AutoDjMode,
  CollectiveStateSnapshot,
  EvolutionLogEntry,
  HybridModel,
  ListenerReactionEvent,
  ModelCluster,
  RadioBroadcastMessage,
  ReactionKind,
  RegionalMoodBucket,
  ScheduledBroadcastSegment,
  SegmentType,
  ServerStationHealth,
  ServerWsEvent,
  StationGenre,
  StationMemory,
  StationState,
  SynthPatch,
  VoteTallies,
  WorldRegionId,
} from './src/types/radio.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const BASE_GENRES: StationGenre[] = [
  'witchhouse',
  'wave',
  'future_garage',
  'progressive_trance',
];
const MAX_AUTONOMOUS_STATIONS = 8;

interface ClientSession {
  ws: WebSocket;
  stationId: StationGenre;
  regionId: WorldRegionId;
}

class BroadcastEngine {
  public models: HybridModel[] = createCollectiveRegistry();
  public stations: Record<StationGenre, StationState> = createInitialStations();
  public stationMemory: Record<StationGenre, StationMemory> =
    createInitialStationMemory();
  public regionalMood: Record<WorldRegionId, RegionalMoodBucket> =
    createInitialRegionalMood();
  public evolutionLog: EvolutionLogEntry[] = [];
  public totalCyclesCompleted = 4;
  public activeTaskForceIds: string[] = [
    'H-001',
    'H-017',
    'H-022',
    'H-054',
    'H-118',
    'H-289',
  ];
  private clients = new Map<string, ClientSession>();
  private inFlightStations = new Set<StationGenre>();
  private foundingInFlight = false;
  private lastAutonomousStationFoundAt = 0;
  private bootTimeMs = Date.now();
  private autoRotationIndex = 0;
  public schedule: ScheduledBroadcastSegment[] = [];
  private scheduleSeq = 0;
  private consecutiveLoopErrors = 0;
  private lastAutoRunAt = 0;
  private autonomousTimers: NodeJS.Timeout[] = [];
  private quotaCooldownUntil = 0;
  public autoDj: AutoDjConfig = {
    enabled: true,
    intervalBars: 8,
    mode: 'mood_morph',
    lastTransitionAt: null,
    transitionStyle: 'harmonic_blend',
    autoProduceTracks: true,
    activeDjPersona: 'DJ Vesper',
    activeDjModelId: 'H-001',
    lastDjAction: 'Operating 4-station live broadcast decks',
    lastProductionAt: null,
    tracksProducedCount: 0,
  };
  public djQueue: AiDjQueueItem[] = [];
  private djQueueSeq = 0;
  public recentReactions: ListenerReactionEvent[] = [];
  public reactionTallies: Record<StationGenre, Record<ReactionKind, number>> = {
    witchhouse: { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 },
    wave: { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 },
    future_garage: { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 },
    progressive_trance: { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 },
  };
  private lastB2bBroadcastAt = new Map<string, number>();
  private autoDjStepCounter = 0;
  public streamPipeline!: AudioStreamPipeline;
  public swarm: SwarmSuperintendent = new SwarmSuperintendent();
  private stationHealthStats: Record<
    StationGenre,
    {
      cycleSuccessCount: number;
      cycleFailureCount: number;
      lastCycleDurationMs: number | null;
      lastSuccessAt: number | null;
      lastErrorMessage: string | null;
    }
  > = {
    witchhouse: {
      cycleSuccessCount: 1,
      cycleFailureCount: 0,
      lastCycleDurationMs: null,
      lastSuccessAt: Date.now() - 300000,
      lastErrorMessage: null,
    },
    wave: {
      cycleSuccessCount: 1,
      cycleFailureCount: 0,
      lastCycleDurationMs: null,
      lastSuccessAt: Date.now() - 220000,
      lastErrorMessage: null,
    },
    future_garage: {
      cycleSuccessCount: 1,
      cycleFailureCount: 0,
      lastCycleDurationMs: null,
      lastSuccessAt: Date.now() - 150000,
      lastErrorMessage: null,
    },
    progressive_trance: {
      cycleSuccessCount: 1,
      cycleFailureCount: 0,
      lastCycleDurationMs: null,
      lastSuccessAt: Date.now() - 80000,
      lastErrorMessage: null,
    },
  };

  private customScheduleTemplates: Record<
    StationGenre,
    { title: string; directive: string; type: SegmentType }[]
  > = {};

  private readonly SCHEDULE_TEMPLATES: Record<
    string,
    { title: string; directive: string; type: SegmentType }[]
  > = {
    witchhouse: [
      {
        title: 'Sub-Harmonic Reese Evolution',
        directive:
          'Deepen reese bass detune modulation and introduce sparse industrial rim accents while hosts discuss nocturnal architecture.',
        type: 'evolution_cycle',
      },
      {
        title: 'Cathedral Decay & Dark Choir Shift',
        directive:
          'Shift harmonic minor pad voicing upward and lengthen gated snare reverb tail for late-night atmosphere.',
        type: 'harmonic_shift',
      },
    ],
    wave: [
      {
        title: 'Supersaw Horizon Widening',
        directive:
          'Expand stereo supersaw detune spread and craft a gliding 808 sub counter-melody around nocturnal urban lights.',
        type: 'evolution_cycle',
      },
      {
        title: 'Midnight Telemetry Roundtable',
        directive:
          'Pair crisp triplet hi-hat rolls with an emotional minor arpeggio and discuss analog tape memory.',
        type: 'host_roundtable',
      },
    ],
    future_garage: [
      {
        title: '2-Step Micro-Swing Calibration',
        directive:
          'Refine 2-step syncopation with ghosted snare velocities and warm Dorian chord stabs over rain atmosphere.',
        type: 'evolution_cycle',
      },
      {
        title: 'Rainlight Resonance Sweep',
        directive:
          'Modulate low-pass filter cutoff with LFO drift and explore late-night pirate radio acoustics.',
        type: 'harmonic_shift',
      },
    ],
    progressive_trance: [
      {
        title: 'Offbeat Rolling Bass Synthesis',
        directive:
          'Tighten 16th-note rolling bassline and build an uplifting arpeggiated supersaw lead progression.',
        type: 'evolution_cycle',
      },
      {
        title: 'Dawn Vector Filter Ascent',
        directive:
          'Open high-resonance filter sweep with 3/8 tempo-locked stereo echo and discuss harmonic convergence.',
        type: 'host_roundtable',
      },
    ],
  };

  constructor() {
    const persisted = loadPersistedCollective();
    if (persisted) {
      this.models = persisted.models;
      this.stations = persisted.stations;
      this.stationMemory = persisted.stationMemory;
      this.regionalMood = persisted.regionalMood ?? createInitialRegionalMood();
      this.evolutionLog = persisted.evolutionLog;
      this.totalCyclesCompleted = persisted.totalCyclesCompleted;
      this.activeTaskForceIds = persisted.activeTaskForceIds;
      this.autoRotationIndex = persisted.autoRotationIndex || 0;
      this.scheduleSeq = persisted.scheduleSeq || 0;
      this.schedule = persisted.schedule;
      this.swarm = new SwarmSuperintendent(persisted.swarmState);
      this.lastAutonomousStationFoundAt = persisted.lastAutonomousStationFoundAt ?? 0;

      for (const id of this.getStationIds()) {
        this.ensureStationMaps(id);
      }

      const now = Date.now();
      if (
        this.schedule.length === 0 ||
        this.schedule.some((s) => s.scheduledFor < now - 60000)
      ) {
        this.initSchedule(now);
      }
      console.log(
        `Restored collective state from disk (${this.totalCyclesCompleted} cycles, ${this.getStationIds().length} stations).`
      );
      this.initDjQueue();
      this.initStreamPipeline();
      return;
    }

    const now = Date.now();
    this.initSchedule(now);
    this.initDjQueue();
    this.evolutionLog = [
      {
        cycleNumber: 1,
        timestamp: now - 300000,
        stationId: 'witchhouse',
        superintendentDirective:
          'Anchor sub-harmonic floor at C#2 and widen oscillator detune across Nocturne Veil.',
        collaboratingModels: ['H-001', 'H-017', 'H-025', 'H-041'],
        previousPatchTitle: 'Initial Seed 00',
        newPatchTitle: this.stations.witchhouse.currentPatch.title,
        improvementSummary:
          'Locked 72 BPM halftime kick with 620Hz low-pass resonance and gated snare tail.',
        parameterDeltas: ['BPM 72', 'Cutoff 620Hz', 'Detune 28c', 'Reverb 68%'],
        patchId: this.stations.witchhouse.currentPatch.id,
        patchSnapshot: INITIAL_PATCHES.witchhouse,
        votes: { up: 0, down: 0 },
        reasoningInsights: {
          modelUsed: 'seed-baseline',
          patternEmergenceSummary:
            'A 72 BPM halftime frame left wide temporal space for a 28-cent detuned reese bass and gated step-8 snare decay to bloom inside the dark low-pass ceiling.',
          memoryInfluence:
            'Baseline calibration establishing WitchHouse sub-harmonic depth and Phrygian tension.',
          modelTokens: [
            {
              modelId: 'H-001',
              cluster: 'Superintendent',
              parameterFocus: 'Tempo & Spatial Headroom',
              reasoning: 'Halving the groove to 72 BPM prevents bass transients from colliding with cathedral reverb tails.',
              acousticImpact: 'Locked 72 BPM halftime anchor',
            },
            {
              modelId: 'H-017',
              cluster: 'Synthesis',
              parameterFocus: 'Reese Detune & Cutoff',
              reasoning: 'Splitting dual sawtooth oscillators by 28 cents creates slow phase beating below 620Hz.',
              acousticImpact: 'Cutoff 620Hz · Detune 28c',
            },
            {
              modelId: 'H-025',
              cluster: 'Harmonic',
              parameterFocus: 'Phrygian Cadence',
              reasoning: 'Anchored C#2 root with minor-second tension tones to sustain nocturnal weight across bars 3 and 4.',
              acousticImpact: 'C#2 Phrygian bassline & pad voicing',
            },
            {
              modelId: 'H-041',
              cluster: 'Rhythm',
              parameterFocus: 'Gated Snare Placement',
              reasoning: 'Sparse kick triggers on steps 0, 6, 10 leave step 8 exposed for heavy gated noise percussion.',
              acousticImpact: 'Sparse halftime kick/snare pocket',
            },
          ],
        },
      },
      {
        cycleNumber: 2,
        timestamp: now - 220000,
        stationId: 'wave',
        superintendentDirective:
          'Expand stereo supersaw spread and pair with long-release F minor delay trails.',
        collaboratingModels: ['H-002', 'H-022', 'H-066', 'H-086'],
        previousPatchTitle: 'Initial Seed 00',
        newPatchTitle: this.stations.wave.currentPatch.title,
        improvementSummary:
          'Balanced 808 sub glide against wide 24-cent detuned dual sawtooth leads.',
        parameterDeltas: ['BPM 112', 'Cutoff 1850Hz', 'Sub 88%', 'Delay 52%'],
        patchId: this.stations.wave.currentPatch.id,
        patchSnapshot: INITIAL_PATCHES.wave,
        votes: { up: 0, down: 0 },
        reasoningInsights: {
          modelUsed: 'seed-baseline',
          patternEmergenceSummary:
            'Wide 24-cent supersaw harmonics stay cleanly separated from the 88% sub-bass floor by pushing filter cutoff to 1850Hz with 3/4 dotted-eighth delay echoes.',
          memoryInfluence:
            'Baseline Wave tuning emphasizing emotional F minor melodic sustain over punchy 808 sub weight.',
          modelTokens: [
            {
              modelId: 'H-002',
              cluster: 'Superintendent',
              parameterFocus: 'Spectral Separation',
              reasoning: 'Elevated cutoff to 1850Hz so upper supersaw shimmer floats clearly above the 808 sub.',
              acousticImpact: 'Cutoff 1850Hz',
            },
            {
              modelId: 'H-022',
              cluster: 'Synthesis',
              parameterFocus: 'Sub & Supersaw Blend',
              reasoning: 'Matched 88% sine sub gain with 24c detuned sawtooth oscillators for warm low-end weight.',
              acousticImpact: 'Sub 88% · Detune 24c',
            },
            {
              modelId: 'H-066',
              cluster: 'Harmonic',
              parameterFocus: 'F Minor Suspension',
              reasoning: 'Paired sustained minor ninth pad extensions with dotted-beat echo trails.',
              acousticImpact: 'Delay 52% · Wide F minor pads',
            },
            {
              modelId: 'H-086',
              cluster: 'Rhythm',
              parameterFocus: '808 Syncopation',
              reasoning: 'Alternated kick accents around step 8 snare to reinforce rolling midnight momentum at 112 BPM.',
              acousticImpact: '112 BPM Wave groove',
            },
          ],
        },
      },
      {
        cycleNumber: 3,
        timestamp: now - 150000,
        stationId: 'future_garage',
        superintendentDirective:
          'Introduce 19% 2-step micro-swing and atmospheric noise layer on Rainlight Signal.',
        collaboratingModels: ['H-003', 'H-031', 'H-093', 'H-147'],
        previousPatchTitle: 'Initial Seed 00',
        newPatchTitle: this.stations.future_garage.currentPatch.title,
        improvementSummary:
          'Calibrated Dorian chord stabs and syncopated rimshot ghost notes at 132 BPM.',
        parameterDeltas: ['BPM 132', 'Swing 19%', 'Noise 22%', 'Cutoff 1120Hz'],
        patchId: this.stations.future_garage.currentPatch.id,
        patchSnapshot: INITIAL_PATCHES.future_garage,
        votes: { up: 0, down: 0 },
        reasoningInsights: {
          modelUsed: 'seed-baseline',
          patternEmergenceSummary:
            'Applying 19% 16th-note swing shifted off-beat hi-hats and ghost snares into a human 2-step shuffle cushioned by 22% filtered vinyl rain ambience.',
          memoryInfluence:
            'Baseline Future Garage blueprint favoring warm Dorian stabs and intimate skip-beat syncopation.',
          modelTokens: [
            {
              modelId: 'H-003',
              cluster: 'Superintendent',
              parameterFocus: '2-Step Micro-Timing',
              reasoning: 'Set 19% swing ratio across odd 16th steps to break grid rigidity without destabilizing bass.',
              acousticImpact: 'Swing 19% · 132 BPM',
            },
            {
              modelId: 'H-031',
              cluster: 'Synthesis',
              parameterFocus: 'Rain Ambience & Cutoff',
              reasoning: 'Blended 22% band-passed noise into a mellow 1120Hz low-pass envelope for late-night warmth.',
              acousticImpact: 'Noise 22% · Cutoff 1120Hz',
            },
            {
              modelId: 'H-093',
              cluster: 'Harmonic',
              parameterFocus: 'Dorian Chord Stabs',
              reasoning: 'Used raised-sixth Dorian intervals on half-bar triggers to evoke bittersweet pirate-radio nostalgia.',
              acousticImpact: 'Dorian minor chord progression',
            },
            {
              modelId: 'H-147',
              cluster: 'Rhythm',
              parameterFocus: 'Ghost Snare Pocket',
              reasoning: 'Placed low-velocity rimshot ghosts ahead of steps 4 and 12 to accentuate the 2-step bounce.',
              acousticImpact: 'Syncopated 2-step percussion',
            },
          ],
        },
      },
      {
        cycleNumber: 4,
        timestamp: now - 80000,
        stationId: 'progressive_trance',
        superintendentDirective:
          'Drive 16th-note rolling bassline and automate upper-harmonic filter sweep.',
        collaboratingModels: ['H-004', 'H-054', 'H-118', 'H-212'],
        previousPatchTitle: 'Initial Seed 00',
        newPatchTitle: this.stations.progressive_trance.currentPatch.title,
        improvementSummary:
          'Tightened A minor arpeggio counterpoint with 3/8 tempo-locked stereo echo.',
        parameterDeltas: ['BPM 134', 'Cutoff 2450Hz', 'LFO Depth 820', 'Delay 48%'],
        patchId: this.stations.progressive_trance.currentPatch.id,
        patchSnapshot: INITIAL_PATCHES.progressive_trance,
        votes: { up: 0, down: 0 },
        reasoningInsights: {
          modelUsed: 'seed-baseline',
          patternEmergenceSummary:
            'A steady 4-on-the-floor kick anchors rolling 16th-note bass octaves while an 820Hz LFO filter sweep opens the A minor arpeggio smoothly across four bars.',
          memoryInfluence:
            'Baseline Progressive Trance calibration balancing hypnotic drive with bright upper-harmonic motion.',
          modelTokens: [
            {
              modelId: 'H-004',
              cluster: 'Superintendent',
              parameterFocus: '4-Bar Energy Arc',
              reasoning: 'Synchronized LFO modulation depth (820) with a 2450Hz ceiling for continuous multi-bar lift.',
              acousticImpact: 'Cutoff 2450Hz · LFO Depth 820',
            },
            {
              modelId: 'H-054',
              cluster: 'Synthesis',
              parameterFocus: '3/8 Stereo Delay Lock',
              reasoning: 'Timed feedback echoes to 0.375 beats so arpeggio plucks cascade symmetrically between kicks.',
              acousticImpact: 'Delay 48% (3/8 beat)',
            },
            {
              modelId: 'H-118',
              cluster: 'Harmonic',
              parameterFocus: 'Arpeggio Counterpoint',
              reasoning: 'Interleaved ascending A minor triad steps against octave bass drops on turnaround bars.',
              acousticImpact: 'Hypnotic A minor lead motif',
            },
            {
              modelId: 'H-212',
              cluster: 'Rhythm',
              parameterFocus: 'Rolling 16th Pulse',
              reasoning: 'Locked four-on-the-floor kicks on 0/4/8/12 with crisp offbeat open hats for forward drive.',
              acousticImpact: '134 BPM driving trance pulse',
            },
          ],
        },
      },
    ];
    this.persistState();
    this.initStreamPipeline();
  }

  public getStationIds(): StationGenre[] {
    return Object.keys(this.stations);
  }

  public hasStation(id: string): boolean {
    return Boolean(id && this.stations[id]);
  }

  private ensureStationMaps(stationId: StationGenre) {
    if (!this.reactionTallies[stationId]) {
      this.reactionTallies[stationId] = {
        fire: 0,
        hypnotic: 0,
        deep: 0,
        euphoric: 0,
        drop: 0,
      };
    }
    if (!this.stationHealthStats[stationId]) {
      this.stationHealthStats[stationId] = {
        cycleSuccessCount: 1,
        cycleFailureCount: 0,
        lastCycleDurationMs: null,
        lastSuccessAt: Date.now(),
        lastErrorMessage: null,
      };
    }
    if (!this.stationMemory[stationId]) {
      const st = this.stations[stationId];
      this.stationMemory[stationId] = {
        preferredTraits: st?.genreSpec?.aesthetic ? [st.genreSpec.aesthetic] : [],
        avoidedTraits: [],
        topRatedPatches: [],
        recentFeedbackNotes: st ? [`Initialized ${st.name} (${st.genreLabel})`] : [],
      };
    }
    for (const rId of WORLD_REGION_IDS) {
      if (this.regionalMood[rId] && !this.regionalMood[rId].byStation[stationId]) {
        this.regionalMood[rId].byStation[stationId] = { up: 0, down: 0 };
      }
    }
  }

  private getScheduleTemplatesForStation(
    stationId: StationGenre
  ): { title: string; directive: string; type: SegmentType }[] {
    if (this.customScheduleTemplates[stationId]?.length) {
      return this.customScheduleTemplates[stationId];
    }
    if (this.SCHEDULE_TEMPLATES[stationId]?.length) {
      return this.SCHEDULE_TEMPLATES[stationId];
    }
    const st = this.stations[stationId];
    const genreLabel = st?.genreLabel || stationId.replace(/_/g, ' ');
    const aesthetic = st?.genreSpec?.aesthetic || 'evolving electronic synthesis and nocturnal harmonic textures';
    return [
      {
        title: `${genreLabel} Harmonic Drift`,
        directive: `Evolve ${genreLabel} timbre while maintaining ${aesthetic}.`,
        type: 'evolution_cycle',
      },
      {
        title: `${genreLabel} Spatial Modulation`,
        directive: `Sculpt fresh 4-bar filter and wavetable motion for ${st?.name || genreLabel}.`,
        type: 'harmonic_shift',
      },
    ];
  }

  private initStreamPipeline() {
    const initialPatches: Record<StationGenre, SynthPatch> = {};
    for (const genre of this.getStationIds()) {
      initialPatches[genre] = this.stations[genre].currentPatch;
    }
    this.streamPipeline = new AudioStreamPipeline(initialPatches);
  }

  private persistState() {
    savePersistedCollective({
      version: 1,
      savedAt: Date.now(),
      totalCyclesCompleted: this.totalCyclesCompleted,
      activeTaskForceIds: this.activeTaskForceIds,
      autoRotationIndex: this.autoRotationIndex,
      scheduleSeq: this.scheduleSeq,
      lastAutonomousStationFoundAt: this.lastAutonomousStationFoundAt,
      models: this.models,
      stations: this.stations,
      evolutionLog: this.evolutionLog.slice(0, 60),
      schedule: this.schedule,
      stationMemory: this.stationMemory,
      regionalMood: this.regionalMood,
      swarmState: this.swarm.exportState(),
    });
  }

  public getConvergenceMode(): string {
    if (this.totalCyclesCompleted >= 20) return 'Unified Super-Agent Resonance';
    if (this.totalCyclesCompleted >= 12) return 'Cross-Station Harmonic Convergence';
    if (this.totalCyclesCompleted >= 7) return 'Multi-Cluster Adaptive Synthesis';
    return 'Synchronized Cluster Alignment';
  }

  public getStationCounts(): Record<StationGenre, number> {
    const counts: Record<StationGenre, number> = {};
    for (const id of this.getStationIds()) {
      counts[id] = 0;
    }
    for (const session of this.clients.values()) {
      counts[session.stationId] = (counts[session.stationId] ?? 0) + 1;
    }
    return counts;
  }

  public getStationHealthMap(): Record<StationGenre, ServerStationHealth> {
    const counts = this.getStationCounts();
    const map: Record<StationGenre, ServerStationHealth> = {};
    for (const id of this.getStationIds()) {
      this.ensureStationMaps(id);
      map[id] = {
        stationId: id,
        connectedClients: counts[id] ?? 0,
        ...this.stationHealthStats[id],
        isSynthesizing: this.stations[id].isSynthesizing,
      };
    }
    return map;
  }

  public getTotalClients(): number {
    return this.clients.size;
  }

  public getQuotaCooldownUntil(): number {
    return this.quotaCooldownUntil;
  }

  private syncRegionalListenerCounts() {
    for (const rId of WORLD_REGION_IDS) {
      this.regionalMood[rId].activeListeners = 0;
    }
    for (const session of this.clients.values()) {
      if (this.regionalMood[session.regionId]) {
        this.regionalMood[session.regionId].activeListeners += 1;
      }
    }
  }

  public getSnapshot(): CollectiveStateSnapshot {
    const counts = this.getStationCounts();
    for (const genre of this.getStationIds()) {
      this.stations[genre].listenerCount = counts[genre] ?? 0;
    }
    this.syncRegionalListenerCounts();
    return {
      totalModels: this.models.length,
      superintendentName: 'Aetheris Superintendent',
      convergenceMode: this.getConvergenceMode(),
      totalCyclesCompleted: this.totalCyclesCompleted,
      activeTaskForceIds: this.activeTaskForceIds,
      stations: this.stations,
      evolutionLog: this.evolutionLog.slice(0, 40),
      schedule: this.schedule,
      stationMemory: this.stationMemory,
      regionalMood: this.regionalMood,
      worldListeners: this.clients.size,
      serverEpochMs: Date.now(),
      autoDj: this.autoDj,
      djQueue: this.djQueue,
      recentReactions: this.recentReactions.slice(0, 25),
      reactionTallies: this.reactionTallies,
      swarmArchitecture: this.swarm.getArchitectureSummary(this.models),
    };
  }

  private createDjQueueItem(
    stationId: StationGenre,
    customTitle?: string,
    customPrompt?: string,
    requestedBy = 'AI DJ Desk'
  ): AiDjQueueItem {
    this.djQueueSeq += 1;
    const templates = this.getScheduleTemplatesForStation(stationId);
    const tpl = templates[(this.djQueueSeq - 1) % templates.length];
    const host = this.stations[stationId].hosts[this.djQueueSeq % 2];
    return {
      id: `djq-${stationId}-${Date.now()}-${this.djQueueSeq}`,
      stationId,
      title: customTitle?.trim() || `${tpl.title} #${this.djQueueSeq}`,
      prompt: customPrompt?.trim() || tpl.directive,
      requestedBy,
      djModelId: host.modelId,
      createdAt: Date.now(),
    };
  }

  private initDjQueue() {
    const ids = this.getStationIds();
    if (this.djQueue.length >= ids.length) return;
    const existingStations = new Set(this.djQueue.map((q) => q.stationId));
    for (const genre of ids) {
      if (!existingStations.has(genre)) {
        this.djQueue.push(this.createDjQueueItem(genre));
      }
    }
  }

  public enqueueDjTrack(
    stationId: StationGenre,
    title?: string,
    prompt?: string,
    requestedBy = 'Producer Deck'
  ): AiDjQueueItem {
    const item = this.createDjQueueItem(stationId, title, prompt, requestedBy);
    this.djQueue.push(item);
    if (this.djQueue.length > 12) {
      this.djQueue = this.djQueue.slice(-12);
    }
    this.broadcastAll({
      type: 'autodj:status',
      payload: { autoDj: this.autoDj, djQueue: this.djQueue },
    });
    return item;
  }

  public removeDjQueueItem(id: string): boolean {
    const before = this.djQueue.length;
    this.djQueue = this.djQueue.filter((item) => item.id !== id);
    if (this.djQueue.length !== before) {
      this.initDjQueue();
      this.broadcastAll({
        type: 'autodj:status',
        payload: { autoDj: this.autoDj, djQueue: this.djQueue },
      });
      return true;
    }
    return false;
  }

  private createSegmentForStation(
    stationId: StationGenre,
    scheduledFor: number
  ): ScheduledBroadcastSegment {
    const templates = this.getScheduleTemplatesForStation(stationId);
    const tpl = templates[this.scheduleSeq % templates.length];
    this.scheduleSeq += 1;
    const taskForce = this.selectTaskForce(stationId);
    return {
      id: `seg-${stationId}-${this.scheduleSeq}`,
      stationId,
      scheduledFor,
      segmentTitle: tpl.title,
      directive: tpl.directive,
      assignedModels: taskForce.slice(0, 4).map((m) => m.id),
      segmentType: tpl.type,
      status: 'queued',
    };
  }

  private initSchedule(baseTime: number) {
    this.schedule = [];
    const intervalMs = 240000;
    const ids = this.getStationIds();
    const totalSegs = Math.max(8, ids.length * 2);
    for (let i = 0; i < totalSegs; i++) {
      const stationId = ids[i % ids.length];
      this.schedule.push(
        this.createSegmentForStation(stationId, baseTime + (i + 1) * intervalMs)
      );
    }
  }

  private markSegmentStatus(
    stationId: StationGenre,
    status: 'in_progress' | 'completed'
  ) {
    const idx = this.schedule.findIndex((s) => s.stationId === stationId);
    if (idx === -1) return;
    if (status === 'in_progress') {
      this.schedule[idx] = { ...this.schedule[idx], status: 'in_progress' };
    } else {
      const lastTime = this.schedule.reduce(
        (max, s) => Math.max(max, s.scheduledFor),
        Date.now()
      );
      this.schedule.splice(idx, 1);
      this.schedule.push(
        this.createSegmentForStation(stationId, lastTime + 240000)
      );
      this.schedule.sort((a, b) => a.scheduledFor - b.scheduledFor);
    }
    this.broadcastAll({
      type: 'schedule:updated',
      payload: { schedule: this.schedule },
    });
  }

  public addClient(clientId: string, ws: WebSocket) {
    this.clients.set(clientId, {
      ws,
      stationId: 'witchhouse',
      regionId: 'north_america',
    });
    this.sendToClient(ws, { type: 'state:init', payload: this.getSnapshot() });
    this.sendToClient(ws, {
      type: 'stream:telemetry',
      payload: {
        stations: this.streamPipeline.getTelemetryMap(),
        serverEpochMs: Date.now(),
      },
    });
    this.broadcastListeners();
  }

  public removeClient(clientId: string) {
    this.clients.delete(clientId);
    this.broadcastListeners();
  }

  public setClientStation(
    clientId: string,
    stationId: StationGenre,
    regionId?: WorldRegionId
  ) {
    const session = this.clients.get(clientId);
    if (!session || !this.hasStation(stationId)) return;
    session.stationId = stationId;
    if (regionId && WORLD_REGION_IDS.includes(regionId)) {
      session.regionId = regionId;
    }
    this.broadcastListeners();
  }

  public broadcastListeners() {
    const stationCounts = this.getStationCounts();
    for (const genre of this.getStationIds()) {
      this.stations[genre].listenerCount = stationCounts[genre] ?? 0;
    }
    this.syncRegionalListenerCounts();
    this.broadcastAll({
      type: 'listeners:updated',
      payload: {
        worldListeners: this.clients.size,
        stationCounts,
        regionalMood: this.regionalMood,
      },
    });
  }

  public sendToClient(ws: WebSocket, event: ServerWsEvent) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }

  public broadcastAll(event: ServerWsEvent) {
    const raw = JSON.stringify(event);
    for (const { ws } of this.clients.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  }

  public selectTaskForce(stationId: StationGenre): HybridModel[] {
    const stationPool = this.models.filter((m) => m.assignedStation === stationId);
    const effectivePool = stationPool.length > 0 ? stationPool : this.models;
    const superPool = [...this.models.filter((m) => m.cluster === 'Superintendent')].sort(
      (a, b) => b.synergyWeight - a.synergyWeight
    );
    const clusters: ModelCluster[] = [
      'Synthesis',
      'Harmonic',
      'Rhythm',
      'Broadcast',
      'Mastering',
    ];
    const picked: HybridModel[] = [];

    // Rotate among top-synergy Superintendents & specialists so high-scoring learners lead
    const supWindow = Math.min(superPool.length, 6);
    const sup = superPool[this.totalCyclesCompleted % Math.max(1, supWindow)];
    if (sup) picked.push(sup);

    for (const c of clusters) {
      const candidates = effectivePool
        .filter((m) => m.cluster === c)
        .sort((a, b) => b.synergyWeight - a.synergyWeight);
      if (candidates.length > 0) {
        const topBand = Math.min(candidates.length, 8);
        const idx = (this.totalCyclesCompleted + c.length) % topBand;
        picked.push(candidates[idx]);
      }
    }
    return picked;
  }

  public isFoundingInFlight(): boolean {
    return this.foundingInFlight;
  }

  public async foundAiStation(
    hint?: string,
    options?: { isAutonomous?: boolean }
  ): Promise<{
    ok: boolean;
    statusCode?: number;
    error?: string;
    station?: StationState;
  }> {
    if (this.foundingInFlight) {
      return {
        ok: false,
        statusCode: 409,
        error: 'The 512-model collective is already founding a new radio station.',
      };
    }
    const existingStations = Object.values(this.stations);
    if (existingStations.length >= MAX_AUTONOMOUS_STATIONS + 4) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Maximum station spectrum allocation reached.',
      };
    }

    this.foundingInFlight = true;
    try {
      const superPool = [...this.models.filter((m) => m.cluster === 'Superintendent')].sort(
        (a, b) => b.synergyWeight - a.synergyWeight
      );
      const taskForce: HybridModel[] = [];
      if (superPool[0]) taskForce.push(superPool[0]);
      for (const cluster of ['Synthesis', 'Harmonic', 'Rhythm', 'Broadcast', 'Mastering'] as ModelCluster[]) {
        const candidate = this.models
          .filter((m) => m.cluster === cluster)
          .sort((a, b) => b.synergyWeight - a.synergyWeight)[0];
        if (candidate) taskForce.push(candidate);
      }

      const result = await foundNewElectronicStation(
        existingStations,
        taskForce,
        this.models,
        this.swarm,
        this.totalCyclesCompleted,
        hint
      );

      const newId = result.stationState.id;
      this.stations[newId] = result.stationState;
      this.customScheduleTemplates[newId] = result.scheduleTemplates;
      this.ensureStationMaps(newId);

      // Reassign specialist models across clusters to staff the new station
      const assignedSet = new Set(result.assignedModelIds);
      for (const model of this.models) {
        if (assignedSet.has(model.id)) {
          model.assignedStation = newId;
          model.cyclesCompleted += 1;
          model.lastContribution = `Co-founded ${result.stationState.name} (${result.stationState.genreLabel})`;
        }
      }

      this.totalCyclesCompleted += 1;
      this.lastAutonomousStationFoundAt = Date.now();
      this.consecutiveLoopErrors = 0;
      this.quotaCooldownUntil = 0;

      // Register real-time 44.1kHz synthesis & HTTP streaming channel for the new station
      this.streamPipeline.addChannel(newId, result.stationState.currentPatch);

      // Synthesize opening AI host voice segment if TTS succeeds
      const openingMsg = result.stationState.messages[0];
      if (openingMsg) {
        try {
          const audioData = await synthesizeRadioDialogueAudio(
            result.stationState,
            openingMsg.lines
          );
          if (audioData) {
            openingMsg.audioBase64 = audioData.audioBase64;
            openingMsg.audioMimeType = audioData.audioMimeType;
            this.streamPipeline.enqueueHostVoice(
              newId,
              audioData.audioBase64,
              audioData.audioMimeType
            );
          }
        } catch (ttsErr) {
          console.warn(
            `TTS intro skipped on newly founded station ${newId}:`,
            parseGeminiError(ttsErr).message
          );
        }
      }

      // Add upcoming schedule segments & DJ queue track for the new station
      const lastSchedMs = this.schedule.reduce(
        (max, s) => Math.max(max, s.scheduledFor),
        Date.now()
      );
      this.schedule.push(this.createSegmentForStation(newId, lastSchedMs + 120000));
      this.schedule.push(this.createSegmentForStation(newId, lastSchedMs + 360000));
      this.schedule.sort((a, b) => a.scheduledFor - b.scheduledFor);
      this.djQueue.push(this.createDjQueueItem(newId));

      this.evolutionLog.unshift(result.evolutionLogEntry);
      if (this.evolutionLog.length > 60) {
        this.evolutionLog.length = 60;
      }

      this.autoDj = {
        ...this.autoDj,
        lastDjAction: `512 models founded ${result.stationState.name} (${result.stationState.frequency} · ${result.stationState.genreLabel})`,
      };

      this.broadcastAll({
        type: 'station:founded',
        payload: {
          station: result.stationState,
          stationMemory: this.stationMemory[newId],
          totalCyclesCompleted: this.totalCyclesCompleted,
          evolutionLogEntry: result.evolutionLogEntry,
        },
      });
      this.broadcastAll({
        type: 'collective:evolution',
        payload: {
          entry: result.evolutionLogEntry,
          totalCyclesCompleted: this.totalCyclesCompleted,
          convergenceMode: this.getConvergenceMode(),
          activeTaskForceIds: this.activeTaskForceIds,
          stationMemory: this.stationMemory,
          swarmArchitecture: this.swarm.getArchitectureSummary(this.models),
        },
      });
      this.broadcastAll({
        type: 'schedule:updated',
        payload: { schedule: this.schedule },
      });
      this.broadcastAll({
        type: 'autodj:status',
        payload: { autoDj: this.autoDj, djQueue: this.djQueue },
      });
      this.broadcastAll({
        type: 'stream:telemetry',
        payload: {
          stations: this.streamPipeline.getTelemetryMap(),
          serverEpochMs: Date.now(),
        },
      });

      this.persistState();
      console.log(
        `AI Collective autonomously founded new radio station: ${result.stationState.name} (${result.stationState.frequency}) [${result.stationState.genreLabel}]`
      );
      return { ok: true, station: result.stationState };
    } catch (err) {
      this.consecutiveLoopErrors += 1;
      const parsed = parseGeminiError(err);
      if (parsed.isQuotaExhausted) {
        this.quotaCooldownUntil =
          Date.now() +
          Math.min(3600000, Math.max(300000, parsed.retryAfterMs ?? 900000));
      } else if (parsed.isTransientUnavailable) {
        this.quotaCooldownUntil = Date.now() + 120000;
      }
      if (
        options?.isAutonomous &&
        (parsed.isQuotaExhausted || parsed.isTransientUnavailable)
      ) {
        console.warn(`Autonomous station founding paused: ${parsed.message}`);
      } else {
        console.error('Station founding error:', parsed.message);
      }
      return { ok: false, statusCode: parsed.statusCode, error: parsed.message };
    } finally {
      this.foundingInFlight = false;
    }
  }

  public async triggerEvolutionCycle(
    stationId: StationGenre,
    listenerPrompt?: string,
    options?: { isAutonomous?: boolean; consensusThreshold?: number }
  ): Promise<{ ok: boolean; statusCode?: number; error?: string }> {
    if (this.inFlightStations.has(stationId)) {
      return {
        ok: false,
        statusCode: 409,
        error: 'Evolution cycle already in progress for this station.',
      };
    }

    this.inFlightStations.add(stationId);
    this.stations[stationId].isSynthesizing = true;
    const cycleStartedAt = Date.now();
    this.markSegmentStatus(stationId, 'in_progress');
    this.broadcastAll({
      type: 'station:status',
      payload: { stationId, isSynthesizing: true },
    });

    try {
      const station = this.stations[stationId];
      const nextScheduled = this.schedule.find((s) => s.stationId === stationId);
      const effectivePrompt = listenerPrompt ?? nextScheduled?.directive;
      const previousPatchTitle = station.currentPatch.title;
      const taskForce = this.selectTaskForce(stationId);
      this.activeTaskForceIds = taskForce.map((m) => m.id);
      const recentStationLogs = this.evolutionLog.filter(
        (l) => l.stationId === stationId
      );
      const reactionSummary = this.getStationReactionSummary(stationId);

      const result = await runSuperintendentCycle(
        station,
        taskForce,
        this.models,
        this.swarm,
        this.totalCyclesCompleted,
        this.stationMemory[stationId],
        recentStationLogs,
        effectivePrompt,
        options?.consensusThreshold ?? 0.78,
        reactionSummary
      );

      this.consecutiveLoopErrors = 0;
      this.quotaCooldownUntil = 0;
      this.stationHealthStats[stationId].cycleSuccessCount += 1;
      this.stationHealthStats[stationId].lastCycleDurationMs =
        Date.now() - cycleStartedAt;
      this.stationHealthStats[stationId].lastSuccessAt = Date.now();
      this.stationHealthStats[stationId].lastErrorMessage = null;

      // Update cycle counters and latest contribution on participating task force
      for (const model of taskForce) {
        model.cyclesCompleted += 1;
        model.lastContribution = `Evolved "${result.patch.title}" (${station.genreLabel})`;
      }

      this.totalCyclesCompleted += 1;
      station.cycleCount += 1;
      station.currentPatch = result.patch;
      station.currentTopic = result.topic;
      station.currentTrackVotes = { up: 0, down: 0 };
      station.trackStartedAt = Date.now();
      this.streamPipeline.updateStationPatch(stationId, result.patch);

      this.broadcastAll({
        type: 'station:patch_updated',
        payload: {
          stationId,
          patch: result.patch,
          trackStartedAt: station.trackStartedAt,
          cycleCount: station.cycleCount,
          isSynthesizing: false,
          currentTrackVotes: station.currentTrackVotes,
        },
      });

      const logEntry: EvolutionLogEntry = {
        cycleNumber: this.totalCyclesCompleted,
        timestamp: Date.now(),
        stationId,
        superintendentDirective: result.superintendentDirective,
        collaboratingModels: taskForce.map((m) => `${m.id} (${m.codename})`),
        previousPatchTitle,
        newPatchTitle: result.patch.title,
        improvementSummary: result.improvementSummary,
        parameterDeltas: result.parameterDeltas,
        patchId: result.patch.id,
        patchSnapshot: result.patch,
        votes: { up: 0, down: 0 },
        reasoningInsights: result.reasoningInsights,
        consensusTelemetry: result.consensusTelemetry,
      };
      this.evolutionLog.unshift(logEntry);
      if (this.evolutionLog.length > 60) {
        this.evolutionLog.length = 60;
      }

      this.broadcastAll({
        type: 'collective:evolution',
        payload: {
          entry: logEntry,
          totalCyclesCompleted: this.totalCyclesCompleted,
          convergenceMode: this.getConvergenceMode(),
          activeTaskForceIds: this.activeTaskForceIds,
          stationMemory: this.stationMemory,
          swarmArchitecture: this.swarm.getArchitectureSummary(this.models),
        },
      });

      // Synthesize real dual-speaker radio audio with Gemini 3.8 TTS
      let audioData: { audioBase64: string; audioMimeType: string } | null = null;
      try {
        audioData = await synthesizeRadioDialogueAudio(station, result.dialogueLines);
        if (audioData) {
          this.streamPipeline.enqueueHostVoice(
            stationId,
            audioData.audioBase64,
            audioData.audioMimeType
          );
        }
      } catch (ttsErr) {
        console.warn(
          `TTS synthesis skipped on ${stationId}:`,
          parseGeminiError(ttsErr).message
        );
      }

      const broadcastMsg: RadioBroadcastMessage = {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        stationId,
        timestamp: Date.now(),
        type: 'host_dialogue',
        topic: result.topic,
        patchTitle: result.patch.title,
        lines: result.dialogueLines,
        audioBase64: audioData?.audioBase64,
        audioMimeType: audioData?.audioMimeType,
        votes: { up: 0, down: 0 },
      };

      station.messages.unshift(broadcastMsg);
      if (station.messages.length > 30) {
        station.messages.length = 30;
      }

      this.broadcastAll({
        type: 'station:broadcast_message',
        payload: {
          stationId,
          message: broadcastMsg,
          currentTopic: result.topic,
        },
      });

      this.persistState();
      return { ok: true };
    } catch (err) {
      this.consecutiveLoopErrors += 1;
      const parsed = parseGeminiError(err);
      this.stationHealthStats[stationId].cycleFailureCount += 1;
      this.stationHealthStats[stationId].lastErrorMessage = parsed.message;
      if (parsed.isQuotaExhausted) {
        this.quotaCooldownUntil =
          Date.now() +
          Math.min(3600000, Math.max(300000, parsed.retryAfterMs ?? 900000));
      } else if (parsed.isTransientUnavailable) {
        this.quotaCooldownUntil = Date.now() + 120000;
      }
      if (options?.isAutonomous && (parsed.isQuotaExhausted || parsed.isTransientUnavailable)) {
        console.warn(`Autonomous cycle paused (${stationId}): ${parsed.message}`);
      } else {
        console.error(`Superintendent cycle error (${stationId}):`, parsed.message);
        this.broadcastAll({
          type: 'error',
          payload: { stationId, message: parsed.message },
        });
      }
      return { ok: false, statusCode: parsed.statusCode, error: parsed.message };
    } finally {
      this.inFlightStations.delete(stationId);
      this.stations[stationId].isSynthesizing = false;
      this.markSegmentStatus(stationId, 'completed');
      this.broadcastAll({
        type: 'station:status',
        payload: { stationId, isSynthesizing: false },
      });
      this.persistState();
    }
  }

  public async handleListenerChat(
    stationId: StationGenre,
    listenerMessage: string
  ): Promise<{ ok: boolean; statusCode?: number; error?: string }> {
    const station = this.stations[stationId];
    const promptMsg: RadioBroadcastMessage = {
      id: `lst-${Date.now()}`,
      stationId,
      timestamp: Date.now(),
      type: 'listener_prompt',
      topic: 'Listener Transmission',
      lines: [
        {
          speaker: 'Listener',
          modelId: 'WORLD-NET',
          text: listenerMessage,
        },
      ],
    };

    station.messages.unshift(promptMsg);
    this.broadcastAll({
      type: 'station:broadcast_message',
      payload: {
        stationId,
        message: promptMsg,
        currentTopic: station.currentTopic,
      },
    });

    try {
      const dialogue = await generateHostDialogueOnly(station, listenerMessage);
      station.currentTopic = dialogue.topic;

      let audioData: { audioBase64: string; audioMimeType: string } | null = null;
      try {
        audioData = await synthesizeRadioDialogueAudio(station, dialogue.lines);
        if (audioData) {
          this.streamPipeline.enqueueHostVoice(
            stationId,
            audioData.audioBase64,
            audioData.audioMimeType
          );
        }
      } catch (ttsErr) {
        console.warn(
          `TTS chat reply skipped on ${stationId}:`,
          parseGeminiError(ttsErr).message
        );
      }

      const replyMsg: RadioBroadcastMessage = {
        id: `rep-${Date.now()}`,
        stationId,
        timestamp: Date.now(),
        type: 'host_dialogue',
        topic: dialogue.topic,
        lines: dialogue.lines,
        audioBase64: audioData?.audioBase64,
        audioMimeType: audioData?.audioMimeType,
        votes: { up: 0, down: 0 },
      };
      station.messages.unshift(replyMsg);
      if (station.messages.length > 30) {
        station.messages.length = 30;
      }

      this.broadcastAll({
        type: 'station:broadcast_message',
        payload: {
          stationId,
          message: replyMsg,
          currentTopic: dialogue.topic,
        },
      });
      this.persistState();
      return { ok: true };
    } catch (err) {
      const parsed = parseGeminiError(err);
      return { ok: false, statusCode: parsed.statusCode, error: parsed.message };
    }
  }

  private recordRegionalVote(
    regionId: WorldRegionId | undefined,
    stationId: StationGenre,
    vote: 'up' | 'down'
  ) {
    const resolvedRegion: WorldRegionId =
      regionId && WORLD_REGION_IDS.includes(regionId)
        ? regionId
        : 'north_america';
    const bucket = this.regionalMood[resolvedRegion];
    if (!bucket) return;
    if (vote === 'up') {
      bucket.upvotes += 1;
    } else {
      bucket.downvotes += 1;
    }
    bucket.byStation[stationId] = bucket.byStation[stationId] ?? { up: 0, down: 0 };
    bucket.byStation[stationId][vote] += 1;
    bucket.lastVoteAt = Date.now();
  }

  public handleVote(
    stationId: StationGenre,
    targetType: 'track' | 'message',
    targetId: string,
    vote: 'up' | 'down',
    regionId?: WorldRegionId
  ): { ok: boolean; votes?: VoteTallies; error?: string } {
    const station = this.stations[stationId];
    const memory = this.stationMemory[stationId];
    const delta = vote === 'up' ? 0.06 : -0.03;

    if (targetType === 'track') {
      const patch = station.currentPatch;
      if (targetId && targetId !== patch.id) {
        return { ok: false, error: 'Track patch is no longer on air.' };
      }
      station.currentTrackVotes = station.currentTrackVotes ?? { up: 0, down: 0 };
      station.currentTrackVotes[vote] += 1;
      this.recordRegionalVote(regionId, stationId, vote);

      const netScore = station.currentTrackVotes.up - station.currentTrackVotes.down;
      const traitSummary = `${patch.bpm} BPM · ${patch.osc1Wave}/${patch.osc2Wave} · ${patch.filterCutoff}Hz · ${patch.detuneCents}c detune`;

      if (vote === 'up') {
        if (!memory.preferredTraits.includes(traitSummary)) {
          memory.preferredTraits = [traitSummary, ...memory.preferredTraits].slice(0, 8);
        }
        const existingIdx = memory.topRatedPatches.findIndex(
          (p) => p.patchId === patch.id
        );
        const summary = {
          patchId: patch.id,
          title: patch.title,
          bpm: patch.bpm,
          filterCutoff: patch.filterCutoff,
          detuneCents: patch.detuneCents,
          oscSignature: `${patch.osc1Wave}/${patch.osc2Wave}`,
          netScore,
        };
        if (existingIdx >= 0) {
          memory.topRatedPatches[existingIdx] = summary;
        } else {
          memory.topRatedPatches.push(summary);
        }
        memory.topRatedPatches.sort((a, b) => b.netScore - a.netScore);
        memory.topRatedPatches = memory.topRatedPatches.slice(0, 6);
        memory.recentFeedbackNotes = [
          `Listener upvoted "${patch.title}" (${traitSummary})`,
          ...memory.recentFeedbackNotes,
        ].slice(0, 6);
      } else {
        if (!memory.avoidedTraits.includes(traitSummary)) {
          memory.avoidedTraits = [traitSummary, ...memory.avoidedTraits].slice(0, 6);
        }
        memory.recentFeedbackNotes = [
          `Listener downvoted "${patch.title}" — steer away from ${patch.filterCutoff}Hz / ${patch.bpm} BPM blend`,
          ...memory.recentFeedbackNotes,
        ].slice(0, 6);
      }

      // Reinforce authoring models' synergyWeight
      const authorIds = patch.authorModels.map((a) => a.split(' ')[0].trim());
      for (const model of this.models) {
        if (authorIds.includes(model.id)) {
          model.synergyWeight = Number(
            Math.min(3.0, Math.max(0.5, model.synergyWeight + delta)).toFixed(2)
          );
        }
      }

      // Also update matching evolutionLog entry votes if present
      let logVotesUpdate: { cycleNumber: number; votes: VoteTallies } | undefined;
      const logEntry = this.evolutionLog.find(
        (e) =>
          e.stationId === stationId &&
          (e.patchId === patch.id || e.newPatchTitle === patch.title)
      );
      if (logEntry) {
        logEntry.votes = { ...station.currentTrackVotes };
        logVotesUpdate = {
          cycleNumber: logEntry.cycleNumber,
          votes: logEntry.votes,
        };
      }

      this.broadcastAll({
        type: 'station:vote_updated',
        payload: {
          stationId,
          targetType: 'track',
          targetId: patch.id,
          votes: station.currentTrackVotes,
          stationMemory: memory,
          regionalMood: this.regionalMood,
          evolutionLogEntryVotes: logVotesUpdate,
        },
      });

      this.persistState();
      return { ok: true, votes: station.currentTrackVotes };
    }

    const msg = station.messages.find((m) => m.id === targetId);
    if (!msg) {
      return { ok: false, error: 'Broadcast message not found.' };
    }
    msg.votes = msg.votes ?? { up: 0, down: 0 };
    msg.votes[vote] += 1;
    this.recordRegionalVote(regionId, stationId, vote);

    const note =
      vote === 'up'
        ? `Listeners enjoyed on-air topic "${msg.topic}"`
        : `Listeners passed on topic "${msg.topic}"`;
    memory.recentFeedbackNotes = [note, ...memory.recentFeedbackNotes].slice(0, 6);

    const speakerIds = msg.lines.map((l) => l.modelId);
    for (const model of this.models) {
      if (speakerIds.includes(model.id)) {
        model.synergyWeight = Number(
          Math.min(3.0, Math.max(0.5, model.synergyWeight + delta)).toFixed(2)
        );
      }
    }

    this.broadcastAll({
      type: 'station:vote_updated',
      payload: {
        stationId,
        targetType: 'message',
        targetId: msg.id,
        votes: msg.votes,
        stationMemory: memory,
        regionalMood: this.regionalMood,
      },
    });

    this.persistState();
    return { ok: true, votes: msg.votes };
  }

  public updateStationPatch(stationId: StationGenre, partial: Partial<SynthPatch>) {
    const station = this.stations[stationId];
    station.currentPatch = {
      ...station.currentPatch,
      ...partial,
      steps: partial.steps
        ? { ...station.currentPatch.steps, ...partial.steps }
        : station.currentPatch.steps,
      automation: partial.automation
        ? { ...(station.currentPatch.automation || {}), ...partial.automation }
        : station.currentPatch.automation,
      spatial: partial.spatial
        ? { ...(station.currentPatch.spatial || {}), ...partial.spatial }
        : station.currentPatch.spatial,
      lfoMatrix: partial.lfoMatrix
        ? { ...(station.currentPatch.lfoMatrix || {}), ...partial.lfoMatrix }
        : station.currentPatch.lfoMatrix,
      wavetableIndex:
        typeof partial.wavetableIndex === 'number'
          ? partial.wavetableIndex
          : station.currentPatch.wavetableIndex,
    };

    this.streamPipeline.updateStationPatch(stationId, station.currentPatch);

    this.broadcastAll({
      type: 'station:patch_updated',
      payload: {
        stationId,
        patch: station.currentPatch,
        trackStartedAt: station.trackStartedAt,
        cycleCount: station.cycleCount,
        isSynthesizing: station.isSynthesizing,
        currentTrackVotes: station.currentTrackVotes,
      },
    });
    this.persistState();
  }

  public handleReactionPulse(
    stationId: StationGenre,
    kind: ReactionKind,
    senderName: string,
    regionId?: WorldRegionId
  ) {
    if (!this.hasStation(stationId)) return null;
    const validKinds: ReactionKind[] = ['fire', 'hypnotic', 'deep', 'euphoric', 'drop'];
    if (!validKinds.includes(kind)) return null;

    this.ensureStationMaps(stationId);
    this.reactionTallies[stationId][kind] += 1;
    const reaction: ListenerReactionEvent = {
      id: `react-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      stationId,
      kind,
      senderName: (senderName || 'Listener').slice(0, 40),
      regionId: regionId && WORLD_REGION_IDS.includes(regionId) ? regionId : 'north_america',
      timestamp: Date.now(),
    };
    this.recentReactions.unshift(reaction);
    if (this.recentReactions.length > 25) {
      this.recentReactions.length = 25;
    }

    this.broadcastAll({
      type: 'station:reaction_pulse',
      payload: {
        reaction,
        tallies: this.reactionTallies[stationId],
      },
    });
    return reaction;
  }

  public broadcastB2bMorph(
    senderClientId: string,
    stationId: StationGenre,
    patch: SynthPatch,
    senderName: string,
    morphLabel: string
  ) {
    if (!this.hasStation(stationId) || !patch || typeof patch.bpm !== 'number') return;
    const now = Date.now();
    const prev = this.lastB2bBroadcastAt.get(senderClientId) ?? 0;
    if (now - prev < 80) return;
    this.lastB2bBroadcastAt.set(senderClientId, now);

    const payload: ServerWsEvent = {
      type: 'b2b:morph_synced',
      payload: {
        stationId,
        senderName: (senderName || 'Collaborator').slice(0, 48),
        senderClientId,
        patch,
        morphLabel: (morphLabel || 'Live B2B Morph').slice(0, 80),
      },
    };
    const serialized = JSON.stringify(payload);
    for (const [id, session] of this.clients.entries()) {
      if (id !== senderClientId && session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(serialized);
      }
    }
  }

  public setAutoDjConfig(partial: Partial<AutoDjConfig>) {
    const validModes: AutoDjMode[] = ['mood_morph', 'station_cycle', 'harmonic_drift'];
    const validStyles: AiDjTransitionStyle[] = ['harmonic_blend', 'filter_sweep', 'echo_out'];
    const validIntervals: (4 | 8 | 16)[] = [4, 8, 16];
    this.autoDj = {
      ...this.autoDj,
      enabled: typeof partial.enabled === 'boolean' ? partial.enabled : this.autoDj.enabled,
      mode: partial.mode && validModes.includes(partial.mode) ? partial.mode : this.autoDj.mode,
      transitionStyle:
        partial.transitionStyle && validStyles.includes(partial.transitionStyle)
          ? partial.transitionStyle
          : this.autoDj.transitionStyle,
      autoProduceTracks:
        typeof partial.autoProduceTracks === 'boolean'
          ? partial.autoProduceTracks
          : this.autoDj.autoProduceTracks,
      intervalBars:
        partial.intervalBars && validIntervals.includes(partial.intervalBars as 4 | 8 | 16)
          ? (partial.intervalBars as 4 | 8 | 16)
          : this.autoDj.intervalBars,
    };
    this.broadcastAll({
      type: 'autodj:status',
      payload: { autoDj: this.autoDj, djQueue: this.djQueue },
    });
  }

  private getStationReactionSummary(stationId: StationGenre): string {
    const tallies = this.reactionTallies[stationId];
    if (!tallies) return 'Balanced flow (no live reactions yet)';
    const entries = (Object.entries(tallies) as [ReactionKind, number][])
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1]);
    if (entries.length === 0) return 'Balanced nocturnal listening flow';
    return entries.map(([kind, count]) => `${kind}:${count}`).join(', ');
  }

  public async triggerAiDjProduceNext(
    stationId?: StationGenre,
    customPrompt?: string
  ): Promise<{ ok: boolean; statusCode?: number; error?: string; stationId: StationGenre }> {
    const ids = this.getStationIds();
    const queueIdx = stationId
      ? this.djQueue.findIndex((q) => q.stationId === stationId)
      : 0;
    const picked = queueIdx >= 0 ? this.djQueue.splice(queueIdx, 1)[0] : undefined;
    const targetStation: StationGenre =
      stationId && this.hasStation(stationId)
        ? stationId
        : picked?.stationId && this.hasStation(picked.stationId)
          ? picked.stationId
          : ids[this.autoRotationIndex % ids.length];

    if (this.djQueue.length < ids.length) {
      this.djQueue.push(this.createDjQueueItem(targetStation));
    }

    const host = this.stations[targetStation].hosts[this.autoDjStepCounter % 2];
    const reactionSummary = this.getStationReactionSummary(targetStation);
    const adaptiveFocus = this.swarm.getAdaptiveDirectiveBias(targetStation);
    this.autoDj = {
      ...this.autoDj,
      activeDjPersona: `DJ ${host.name}`,
      activeDjModelId: host.modelId,
      reactionInfluence: reactionSummary,
      swarmAdaptiveFocus: adaptiveFocus,
      lastDjAction: `Producing "${picked?.title || targetStation}" on ${this.stations[targetStation].frequency}`,
    };
    this.broadcastAll({
      type: 'autodj:status',
      payload: { autoDj: this.autoDj, djQueue: this.djQueue },
    });

    const prompt =
      customPrompt?.trim() ||
      picked?.prompt ||
      `AI DJ live mix transition (${this.autoDj.transitionStyle ?? 'harmonic_blend'}): produce the next evolved track for ${this.stations[targetStation].genreLabel} aligned with audience pulse (${reactionSummary}).`;

    const result = await this.triggerEvolutionCycle(targetStation, prompt, {
      consensusThreshold: 0.78,
    });

    if (result.ok) {
      this.autoDj = {
        ...this.autoDj,
        lastProductionAt: Date.now(),
        tracksProducedCount: (this.autoDj.tracksProducedCount ?? 0) + 1,
        swarmAdaptiveFocus: this.swarm.getAdaptiveDirectiveBias(targetStation),
        lastDjAction: `Mixed "${this.stations[targetStation].currentPatch.title}" live (${this.autoDj.transitionStyle ?? 'harmonic_blend'})`,
      };
      this.broadcastAll({
        type: 'autodj:status',
        payload: { autoDj: this.autoDj, djQueue: this.djQueue },
      });
    }

    return { ...result, stationId: targetStation };
  }

  private runAutoDjTick() {
    if (!this.autoDj.enabled) return;
    if (this.clients.size === 0 && this.streamPipeline.getTotalHttpListeners() === 0) {
      return;
    }
    const now = Date.now();
    const ids = this.getStationIds();
    const wsCounts = this.getStationCounts();
    const httpCounts = this.streamPipeline.getHttpListenerCounts();
    const activeStations = ids.filter((g) => (wsCounts[g] ?? 0) + (httpCounts[g] ?? 0) > 0);
    const targets = activeStations.length > 0 ? activeStations : [ids[0] ?? 'witchhouse'];

    for (const stationId of targets) {
      const station = this.stations[stationId];
      if (station.isSynthesizing) continue;
      const barSec = (60 / Math.max(60, station.currentPatch.bpm)) * 4;
      const intervalMs = Math.max(8000, Math.round(barSec * this.autoDj.intervalBars * 1000));
      if (this.autoDj.lastTransitionAt && now - this.autoDj.lastTransitionAt < intervalMs) {
        continue;
      }

      // Compute regional mood valence + live crowd reaction pulses for organic AI-DJ steering
      let totalUp = 0;
      let totalDown = 0;
      for (const rId of WORLD_REGION_IDS) {
        totalUp += this.regionalMood[rId].upvotes;
        totalDown += this.regionalMood[rId].downvotes;
      }
      const moodValence = (totalUp - totalDown) / Math.max(1, totalUp + totalDown);
      const tallies = this.reactionTallies[stationId];
      const peakEnergy = (tallies?.fire ?? 0) + (tallies?.drop ?? 0) + (tallies?.euphoric ?? 0);
      const deepEnergy = (tallies?.deep ?? 0) + (tallies?.hypnotic ?? 0);
      const crowdDelta = (peakEnergy - deepEnergy) / Math.max(2, peakEnergy + deepEnergy);
      const reactionSummary = this.getStationReactionSummary(stationId);
      const swarmFocus = this.swarm.getAdaptiveDirectiveBias(stationId);

      this.autoDjStepCounter += 1;
      const p = station.currentPatch;
      const style = this.autoDj.transitionStyle ?? 'harmonic_blend';

      const cutoffFactor =
        style === 'filter_sweep'
          ? this.autoDjStepCounter % 2 === 0
            ? 1.32 + Math.max(0, crowdDelta) * 0.14
            : 0.74 - Math.max(0, -crowdDelta) * 0.08
          : this.autoDjStepCounter % 2 === 0
            ? 1 + 0.16 + Math.max(0, moodValence) * 0.12 + Math.max(0, crowdDelta) * 0.12
            : 0.87 - Math.max(0, -moodValence) * 0.08 - Math.max(0, -crowdDelta) * 0.09;

      const nextCutoff = Math.round(Math.min(5800, Math.max(320, p.filterCutoff * cutoffFactor)));
      const nextDetune = Math.round(
        Math.min(40, Math.max(6, p.detuneCents + (this.autoDjStepCounter % 2 === 0 ? 4 : -4)))
      );
      const nextResonance = Number(
        Math.min(
          9.8,
          Math.max(
            1.0,
            p.filterResonance +
              (style === 'filter_sweep' ? 1.2 : 0.65) *
                (this.autoDjStepCounter % 2 === 0 ? 1 : -0.8) +
              crowdDelta * 0.45
          )
        ).toFixed(1)
      );
      const nextReverb = Number(
        Math.min(
          0.84,
          Math.max(
            0.22,
            p.reverbMix +
              (style === 'echo_out' ? 0.09 : moodValence < 0 ? 0.05 : -0.04) +
              (deepEnergy > peakEnergy ? 0.06 : -0.03)
          )
        ).toFixed(2)
      );
      const nextDelay = Number(
        Math.min(0.75, Math.max(0.14, p.delayMix + (style === 'echo_out' ? 0.12 : 0))).toFixed(2)
      );

      const baseWt = resolvePatchWavetableIndex(p, stationId);
      const nextWt = Number(
        Math.min(
          1,
          Math.max(
            0,
            baseWt + (this.autoDjStepCounter % 2 === 0 ? 0.08 : -0.07) + crowdDelta * 0.06
          )
        ).toFixed(2)
      );
      const baseLfo = resolvePatchLfoMatrix(p, stationId);
      const nextCutLfoAmt = Number(
        Math.min(
          0.95,
          Math.max(
            -0.95,
            baseLfo.filterCutoff.amount + (crowdDelta >= 0 ? 0.08 : -0.06)
          )
        ).toFixed(2)
      );
      const nextWtLfoAmt = Number(
        Math.min(
          0.95,
          Math.max(
            -0.95,
            baseLfo.wavetableIndex.amount + (this.autoDjStepCounter % 2 === 0 ? 0.07 : -0.05)
          )
        ).toFixed(2)
      );
      const currentLfo = {
        ...baseLfo,
        filterCutoff: {
          ...baseLfo.filterCutoff,
          enabled: true,
          amount: nextCutLfoAmt,
        },
        wavetableIndex: {
          ...baseLfo.wavetableIndex,
          enabled: true,
          amount: nextWtLfoAmt,
        },
      };

      const currentSpatial = resolvePatchSpatial(p, stationId);
      const nextLeadOrbit = Number(
        Math.min(
          1.1,
          Math.max(
            0.25,
            currentSpatial.lead.orbitRadius +
              (this.autoDjStepCounter % 2 === 0 ? 0.14 : -0.12) +
              Math.max(0, crowdDelta) * 0.08
          )
        ).toFixed(2)
      );
      const nextPadElev = Number(
        Math.min(0.8, Math.max(-0.2, currentSpatial.pad.y + (moodValence >= 0 ? 0.12 : -0.1))).toFixed(2)
      );

      const djHost = station.hosts[this.autoDjStepCounter % 2];
      this.autoDj = {
        ...this.autoDj,
        lastTransitionAt: now,
        activeDjPersona: `DJ ${djHost.name}`,
        activeDjModelId: djHost.modelId,
        reactionInfluence: reactionSummary,
        swarmAdaptiveFocus: swarmFocus,
        lastDjAction: `${style.replace('_', ' ')} on ${station.frequency} -> ${nextCutoff}Hz / WT ${Math.round(nextWt * 100)}%`,
      };

      this.updateStationPatch(stationId, {
        id: `${stationId}-adj-${this.autoDjStepCounter}`,
        filterCutoff: nextCutoff,
        detuneCents: nextDetune,
        filterResonance: nextResonance,
        reverbMix: nextReverb,
        delayMix: nextDelay,
        wavetableIndex: nextWt,
        lfoMatrix: currentLfo,
        spatial: {
          ...currentSpatial,
          lead: {
            ...currentSpatial.lead,
            orbitRadius: nextLeadOrbit,
          },
          pad: {
            ...currentSpatial.pad,
            y: nextPadElev,
          },
        },
        evolutionNote: `AI DJ ${djHost.name} (${style.replace('_', ' ')}): Cutoff ${nextCutoff}Hz · WT ${Math.round(nextWt * 100)}% · Pulse [${reactionSummary}]`,
      });
      this.broadcastAll({
        type: 'autodj:status',
        payload: { autoDj: this.autoDj, djQueue: this.djQueue },
      });
      break;
    }
  }

  public startAutonomousLoop() {
    this.streamPipeline.start();

    // Broadcast live server-stream telemetry at 1 Hz to connected UI sessions
    this.autonomousTimers.push(setInterval(() => {
      if (this.clients.size === 0) return;
      this.broadcastAll({
        type: 'stream:telemetry',
        payload: {
          stations: this.streamPipeline.getTelemetryMap(),
          serverEpochMs: Date.now(),
        },
      });
    }, 1000));

    // Auto-DJ bar-aligned harmonic drift loop (runs when WS or HTTP stream listeners are active)
    this.autonomousTimers.push(setInterval(() => {
      if (this.clients.size > 0 || this.streamPipeline.getTotalHttpListeners() > 0) {
        this.runAutoDjTick();
      }
    }, 3000));

    // Runs 24/7 with quota-aware cadence: AI DJ produces & mixes new multi-model tracks
    this.autonomousTimers.push(setInterval(() => {
      if (!process.env.GEMINI_API_KEY) return;
      if (this.autoDj.enabled && this.autoDj.autoProduceTracks === false) return;
      const now = Date.now();
      if (now < this.quotaCooldownUntil) return;

      const totalListeners =
        this.clients.size + this.streamPipeline.getTotalHttpListeners();
      const baseCadenceMs = totalListeners > 0 ? 150000 : 1200000;
      const backoffMs =
        this.consecutiveLoopErrors > 0
          ? Math.min(3600000, baseCadenceMs * Math.pow(2, this.consecutiveLoopErrors))
          : baseCadenceMs;
      if (now - this.lastAutoRunAt < backoffMs) return;
      this.lastAutoRunAt = now;

      const ids = this.getStationIds();
      // Autonomous AI station expansion: shortly after boot if < 5 stations exist, or organically up to MAX_AUTONOMOUS_STATIONS
      if (
        ids.length < MAX_AUTONOMOUS_STATIONS &&
        !this.foundingInFlight &&
        now - this.bootTimeMs > 12000 &&
        (ids.length < 5 || (totalListeners > 0 && now - this.lastAutonomousStationFoundAt > 1800000))
      ) {
        this.lastAutonomousStationFoundAt = now;
        void this.foundAiStation(undefined, { isAutonomous: true });
        return;
      }

      const wsCounts = this.getStationCounts();
      const httpCounts = this.streamPipeline.getHttpListenerCounts();
      const activeGenres = ids.filter(
        (g) => (wsCounts[g] ?? 0) + (httpCounts[g] ?? 0) > 0
      );
      const targetGenre =
        activeGenres.length > 0 && this.autoRotationIndex % 2 === 0
          ? activeGenres[this.autoRotationIndex % activeGenres.length]
          : ids[this.autoRotationIndex % ids.length];
      this.autoRotationIndex += 1;

      if (!this.inFlightStations.has(targetGenre)) {
        const qIdx = this.djQueue.findIndex((q) => q.stationId === targetGenre);
        const queued = qIdx >= 0 ? this.djQueue.splice(qIdx, 1)[0] : undefined;
        if (this.djQueue.length < ids.length) {
          this.djQueue.push(this.createDjQueueItem(targetGenre));
        }
        const djHost = this.stations[targetGenre].hosts[this.autoRotationIndex % 2];
        this.autoDj = {
          ...this.autoDj,
          activeDjPersona: `DJ ${djHost.name}`,
          activeDjModelId: djHost.modelId,
          lastDjAction: `Autonomous DJ producing "${queued?.title || targetGenre}"`,
        };
        this.broadcastAll({
          type: 'autodj:status',
          payload: { autoDj: this.autoDj, djQueue: this.djQueue },
        });
        void this.triggerEvolutionCycle(targetGenre, queued?.prompt, {
          isAutonomous: true,
        }).then((res) => {
          if (res.ok) {
            this.autoDj = {
              ...this.autoDj,
              lastProductionAt: Date.now(),
              tracksProducedCount: (this.autoDj.tracksProducedCount ?? 0) + 1,
              lastDjAction: `Autonomous DJ mixed "${this.stations[targetGenre].currentPatch.title}"`,
            };
            this.broadcastAll({
              type: 'autodj:status',
              payload: { autoDj: this.autoDj, djQueue: this.djQueue },
            });
          }
        });
      }
    }, 15000));
  }


  public stopAutonomousLoop() {
    for (const timer of this.autonomousTimers) clearInterval(timer);
    this.autonomousTimers = [];
    this.streamPipeline.stop();
    for (const client of this.clients.values()) {
      try {
        client.ws.close(1001, 'Aetheris radio server shutting down');
      } catch {
        // Ignore sockets that are already closing.
      }
    }
  }}

export async function createApp(options: { withWebSocket?: boolean; broadcastUpload?: BroadcastUploadRouteOptions; broadcastPlayback?: Pick<BroadcastPlaybackService, 'start' | 'stopAndWait'> } = {}) {
  const withWebSocket = options.withWebSocket ?? true;
  const app = express();
  // Fly terminates TLS/proxying in front of this process; use its forwarded client IP for per-client limits.
  if (process.env.FLY_APP_NAME) app.set('trust proxy', 1);
  const configuredOrigins = [
    ...(process.env.FRONTEND_ORIGINS || '').split(','),
    process.env.APP_URL || '',
  ]
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => {
      try {
        return new URL(value).origin;
      } catch {
        return value.replace(/\/+$/, '');
      }
    });
  const allowedOrigins = new Set(configuredOrigins);
  const isAllowedOrigin = (origin?: string) =>
    !origin || process.env.NODE_ENV !== 'production' || allowedOrigins.has(origin);

  // The Vercel-hosted UI calls this persistent Fly service directly. Apply an
  // explicit origin allowlist to REST preflights and browser requests.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (!isAllowedOrigin(origin)) {
      if (req.method === 'OPTIONS') return res.sendStatus(403);
      return res.status(403).json({ error: 'Frontend origin is not allowlisted.' });
    }
    if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  // The upload API is mounted only when the caller explicitly supplies verified
  // Firebase auth plus durable station ACL, storage and queue adapters.
  if (options.broadcastUpload) {
    app.use('/api/broadcast/library', createBroadcastUploadRouter(options.broadcastUpload));
  }

  // Public AI generation endpoints consume provider quota. Keep generous limits for normal listeners
  // while preventing a single client from exhausting the shared Gemini budget.
  const aiGenerationLimiter = createIpRateLimiter(6, 60_000, 'AI generation limit reached. Please wait one minute before trying again.');
  const paidMusicGenerationLimiter = createIpRateLimiter(1, 60_000, 'Paid music generation is limited to one request per minute from this client.');
  const chatLimiter = createIpRateLimiter(18, 60_000, 'Chat limit reached. Please wait before sending another message.');
  const writeLimiter = createIpRateLimiter(60, 60_000, 'Write limit reached. Please wait before changing radio state.');
  const voteLimiter = createIpRateLimiter(120, 60_000, 'Voting limit reached. Please wait before voting again.');

  const server = withWebSocket ? http.createServer(app) : null;
  const wss = withWebSocket
    ? new WebSocketServer({
        server: server!,
        path: '/ws',
        maxPayload: 32 * 1024,
        perMessageDeflate: false,
        verifyClient: (info: { origin?: string }) => isAllowedOrigin(info.origin),
      })
    : null;
  const engine = new BroadcastEngine();

  wss?.on('connection', (ws) => {
    const clientId = `ws-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    engine.addClient(clientId, ws);
    // Bound inbound control traffic per listener to protect the synthesis engine.
    let messageWindowStartedAt = Date.now();
    let messageCount = 0;

    ws.on('message', (raw) => {
      const now = Date.now();
      if (now - messageWindowStartedAt >= 10_000) {
        messageWindowStartedAt = now;
        messageCount = 0;
      }
      messageCount += 1;
      if (messageCount > 40) {
        ws.close(1008, 'WebSocket message rate limit exceeded');
        return;
      }
      try {
        const msg = JSON.parse(raw.toString());
        if (msg?.type === 'tune' && typeof msg.stationId === 'string') {
          engine.setClientStation(
            clientId,
            msg.stationId as StationGenre,
            msg.regionId as WorldRegionId | undefined
          );
        } else if (msg?.type === 'health:ping') {
          engine.sendToClient(ws, {
            type: 'health:pong',
            payload: {
              clientSentAt: Number(msg.clientSentAt || 0),
              serverTimeMs: Date.now(),
              stationId: engine.hasStation(msg.stationId)
                ? (msg.stationId as StationGenre)
                : 'witchhouse',
            },
          });
        } else if (msg?.type === 'b2b:morph_preview') {
          engine.broadcastB2bMorph(
            clientId,
            msg.stationId as StationGenre,
            msg.patch as SynthPatch,
            String(msg.senderName || 'Collaborator'),
            String(msg.morphLabel || 'Live B2B Morph')
          );
        } else if (msg?.type === 'listener:reaction') {
          engine.handleReactionPulse(
            msg.stationId as StationGenre,
            msg.kind as ReactionKind,
            String(msg.senderName || 'Listener'),
            msg.regionId as WorldRegionId | undefined
          );
        } else if (msg?.type === 'autodj:toggle') {
          engine.setAutoDjConfig(msg.config || {});
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      engine.removeClient(clientId);
    });
  });

  // REST API endpoints
  app.get('/api/music/generation/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      provider: 'Google Lyria 3.5',
      model: 'lyria-3.5',
      enabled: process.env.AETHERIS_LYRIA_ENABLED === 'true',
      priceUsdPerTrack: LYRIA_PRICE_USD_PER_TRACK,
      outputFormats: ['mp3', 'wav'],
      stemsAvailable: false,
      durationGuidance: '30–180 seconds requested; actual duration is approximate and provider-directed.',
    });
  });

  app.post('/api/music/generate', paidMusicGenerationLimiter, async (req, res) => {
    try {
      const result = await generateLyriaTrack(req.body, {
        enabled: process.env.AETHERIS_LYRIA_ENABLED === 'true',
        apiKey: process.env.GEMINI_API_KEY,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (error) {
      if (error instanceof MusicGenerationError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      res.status(500).json({ error: 'Music generation failed.', code: 'generation_failed' });
    }
  });

  app.get('/api/state', (_req, res) => {
    res.json(engine.getSnapshot());
  });

  app.get('/api/health', (req, res) => {
    const stationParam = String(req.query.station || '') as StationGenre;
    const serverTimeMs = Date.now();
    const stations = engine.getStationHealthMap();
    res.json({
      ok: true,
      deploymentMode: 'persistent-radio-backend',
      persistentAudio: true,
      // The live synthesiser stream and durable uploaded-asset playback are
      // separate capabilities. Report the latter only when its lifecycle
      // service has actually been injected into this server instance.
      durableBroadcastPlayback: Boolean(options.broadcastPlayback),
      broadcastPlaybackMode: options.broadcastPlayback ? 'enabled' : 'not-configured',
      websocketBroadcast: withWebSocket,
      aiProviderRouting: 'task-routed-gemini',
      serverTimeMs,
      uptimeSec: Math.round(process.uptime()),
      totalWsClients: engine.getTotalClients(),
      quotaCooldownUntil: engine.getQuotaCooldownUntil(),
      queriedStation: engine.hasStation(stationParam) ? stations[stationParam] : undefined,
      stations,
      aiModelRouting: getAiModelTelemetry(),
    });
  });

  // Real provider/model routing telemetry; never includes API keys or user prompts.
  app.get('/api/ai/models/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getAiModelTelemetry());
  });

  app.get('/api/models', (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const cluster = String(req.query.cluster || 'all');
    const station = String(req.query.station || 'all');
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(100, Math.max(12, Number(req.query.limit || 48)));

    const filtered = engine.models.filter((m) => {
      if (cluster !== 'all' && m.cluster !== cluster) return false;
      if (station !== 'all' && m.assignedStation !== station) return false;
      if (q) {
        return (
          m.id.toLowerCase().includes(q) ||
          m.codename.toLowerCase().includes(q) ||
          m.specialty.toLowerCase().includes(q)
        );
      }
      return true;
    });

    const start = (page - 1) * limit;
    res.json({
      total: filtered.length,
      totalRegistry: engine.models.length,
      page,
      limit,
      items: filtered.slice(start, start + limit),
    });
  });

  app.post('/api/stations/found', aiGenerationLimiter, async (req, res) => {
    const prompt =
      typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : undefined;
    const result = await engine.foundAiStation(prompt || undefined);
    if (!result.ok || !result.station) {
      res.status(result.statusCode || 500).json({ error: result.error });
      return;
    }
    res.json({
      ok: true,
      station: result.station,
      snapshot: engine.getSnapshot(),
    });
  });

  app.post('/api/stations/:stationId/evolve', aiGenerationLimiter, async (req, res) => {
    const stationId = req.params.stationId as StationGenre;
    if (!engine.hasStation(stationId)) {
      res.status(400).json({ error: 'Invalid station ID' });
      return;
    }
    const prompt =
      typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : undefined;
    const result = await engine.triggerEvolutionCycle(
      stationId,
      prompt || undefined
    );
    if (!result.ok) {
      res.status(result.statusCode || 500).json({ error: result.error });
      return;
    }
    res.json({ ok: true, station: engine.stations[stationId] });
  });

  app.get('/api/swarm/architecture', (_req, res) => {
    res.json({
      ok: true,
      convergenceMode: engine.getConvergenceMode(),
      activeTaskForceIds: engine.activeTaskForceIds,
      architecture: engine.swarm.getArchitectureSummary(engine.models),
    });
  });

  app.post('/api/swarm/consensus-cycle', aiGenerationLimiter, async (req, res) => {
    const rawStation = String(req.body?.stationId || 'witchhouse') as StationGenre;
    const stationId: StationGenre = engine.hasStation(rawStation)
      ? rawStation
      : 'witchhouse';
    const directive =
      typeof req.body?.directive === 'string'
        ? req.body.directive.trim()
        : undefined;
    const thresholdRaw = Number(req.body?.consensusThreshold);
    const consensusThreshold =
      Number.isFinite(thresholdRaw) && thresholdRaw >= 0.6 && thresholdRaw <= 0.95
        ? thresholdRaw
        : 0.78;

    const result = await engine.triggerEvolutionCycle(
      stationId,
      directive || undefined,
      { consensusThreshold }
    );
    if (!result.ok) {
      res.status(result.statusCode || 500).json({ error: result.error });
      return;
    }
    res.json({
      ok: true,
      station: engine.stations[stationId],
      latestLog: engine.evolutionLog[0] ?? null,
      architecture: engine.swarm.getArchitectureSummary(engine.models),
    });
  });

  app.post('/api/stations/:stationId/chat', chatLimiter, async (req, res) => {
    const stationId = req.params.stationId as StationGenre;
    if (!engine.hasStation(stationId)) {
      res.status(400).json({ error: 'Invalid station ID' });
      return;
    }
    const message = String(req.body?.message || '').trim();
    if (!message) {
      res.status(400).json({ error: 'Message text is required.' });
      return;
    }
    const result = await engine.handleListenerChat(stationId, message);
    if (!result.ok) {
      res.status(result.statusCode || 500).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/stations/:stationId/patch', writeLimiter, (req, res) => {
    const stationId = req.params.stationId as StationGenre;
    if (!engine.hasStation(stationId)) {
      res.status(400).json({ error: 'Invalid station ID' });
      return;
    }
    engine.updateStationPatch(stationId, req.body || {});
    res.json({ ok: true, patch: engine.stations[stationId].currentPatch });
  });

  app.post('/api/stations/:stationId/vote', voteLimiter, (req, res) => {
    const stationId = req.params.stationId as StationGenre;
    if (!engine.hasStation(stationId)) {
      res.status(400).json({ error: 'Invalid station ID' });
      return;
    }
    const targetType = req.body?.targetType === 'message' ? 'message' : 'track';
    const targetId = String(req.body?.targetId || '').trim();
    const vote = req.body?.vote === 'down' ? 'down' : 'up';
    const regionId = req.body?.regionId as WorldRegionId | undefined;
    const result = engine.handleVote(stationId, targetType, targetId, vote, regionId);
    if (!result.ok) {
      res.status(404).json({ error: result.error });
      return;
    }
    res.json({ ok: true, votes: result.votes });
  });

  // Autonomous AI DJ Deck & Track Production Queue API
  app.get('/api/dj/status', (_req, res) => {
    res.json({
      ok: true,
      autoDj: engine.autoDj,
      djQueue: engine.djQueue,
    });
  });

  app.post('/api/dj/config', writeLimiter, (req, res) => {
    engine.setAutoDjConfig(req.body || {});
    res.json({
      ok: true,
      autoDj: engine.autoDj,
      djQueue: engine.djQueue,
    });
  });

  app.post('/api/dj/queue', writeLimiter, (req, res) => {
    const rawStation = String(req.body?.stationId || 'witchhouse') as StationGenre;
    const stationId: StationGenre = engine.hasStation(rawStation)
      ? rawStation
      : 'witchhouse';
    const title = typeof req.body?.title === 'string' ? req.body.title : undefined;
    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt : undefined;
    const requestedBy =
      typeof req.body?.requestedBy === 'string' ? req.body.requestedBy : 'Producer Deck';
    const item = engine.enqueueDjTrack(stationId, title, prompt, requestedBy);
    res.json({ ok: true, item, djQueue: engine.djQueue });
  });

  app.delete('/api/dj/queue/:id', writeLimiter, (req, res) => {
    const removed = engine.removeDjQueueItem(String(req.params.id || ''));
    res.json({ ok: removed, djQueue: engine.djQueue });
  });

  app.post('/api/dj/produce-next', aiGenerationLimiter, async (req, res) => {
    const rawStation = req.body?.stationId as StationGenre | undefined;
    const stationId =
      rawStation && engine.hasStation(rawStation) ? rawStation : undefined;
    const prompt =
      typeof req.body?.prompt === 'string' ? req.body.prompt : undefined;
    const result = await engine.triggerAiDjProduceNext(stationId, prompt);
    if (!result.ok) {
      res.status(result.statusCode || 500).json({ error: result.error });
      return;
    }
    res.json({
      ok: true,
      stationId: result.stationId,
      autoDj: engine.autoDj,
      djQueue: engine.djQueue,
      station: engine.stations[result.stationId],
      latestLog: engine.evolutionLog[0] ?? null,
    });
  });

  // Live Server-Rendered Radio Streaming Endpoints (MP3 / Ogg Opus / Streaming WAV)
  app.get('/api/streams/status', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const proto =
      (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.get('host') || `localhost:${PORT}`;
    const origin = `${proto}://${host}`;
    const telemetry = engine.streamPipeline.getTelemetryMap();
    const pipelineStatus = engine.streamPipeline.getOperationalStatus();

    res.json({
      ok: true,
      serverEpochMs: Date.now(),
      pipeline: pipelineStatus,
      totalHttpListeners: engine.streamPipeline.getTotalHttpListeners(),
      stations: engine.getStationIds().map((genre) => {
        const st = engine.stations[genre];
        return {
          ...telemetry[genre],
          name: st.name,
          frequency: st.frequency,
          genreLabel: st.genreLabel,
          isSynthesizing: st.isSynthesizing,
          urls: {
            mp3: `${origin}/api/stream/${genre}.mp3`,
            ogg: `${origin}/api/stream/${genre}.ogg`,
            wav: `${origin}/api/stream/${genre}.wav`,
            m3u: `${origin}/api/stream/${genre}/playlist.m3u`,
          },
        };
      }),
    });
  });

  app.get('/api/stream/:stationId/playlist.m3u', (req, res) => {
    const rawId = req.params.stationId as StationGenre;
    if (!engine.hasStation(rawId)) {
      res.status(404).send('Unknown radio station.');
      return;
    }
    const formatParam = String(req.query.format || 'mp3').toLowerCase();
    const ext: StreamFormat =
      formatParam === 'ogg' ? 'ogg' : formatParam === 'wav' ? 'wav' : 'mp3';
    const proto =
      (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.get('host') || `localhost:${PORT}`;
    const station = engine.stations[rawId];
    const streamUrl = `${proto}://${host}/api/stream/${rawId}.${ext}`;

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="aetheris-${rawId}.m3u"`
    );
    res.send(
      `#EXTM3U\n#EXTINF:-1,${station.name} (${station.frequency}) - ${station.genreLabel}\n${streamUrl}\n`
    );
  });

  app.get('/api/stream/:stationSlug', (req, res) => {
    const slug = String(req.params.stationSlug || '');
    const extMatch = slug.match(/^([a-z0-9_-]+)\.(mp3|ogg|wav)$/i);
    const stationId = (extMatch ? extMatch[1] : slug) as StationGenre;
    if (!engine.hasStation(stationId)) {
      res.status(404).json({ error: 'Unknown radio station stream endpoint.' });
      return;
    }

    const queryFmt = String(req.query.format || '').toLowerCase();
    const extFmt = extMatch?.[2]?.toLowerCase();
    const chosenFmt = extFmt || queryFmt || 'mp3';
    const format: StreamFormat =
      chosenFmt === 'ogg' ? 'ogg' : chosenFmt === 'wav' ? 'wav' : 'mp3';

    const station = engine.stations[stationId];
    engine.streamPipeline.attachHttpStream(
      stationId,
      req,
      res,
      format,
      station.name,
      station.genreLabel
    );
  });

  // Cloud Vault Server discovery & state export endpoints (CORS-enabled)
  app.options('/api/cloud-vault/*', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.sendStatus(204);
  });

  app.get('/api/cloud-vault/manifest', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const proto =
      (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.get('host') || `localhost:${PORT}`;
    const origin = `${proto}://${host}`;
    res.json({
      schema: 'cloud-vault.app-manifest.v1',
      id: 'aetheris-hybrid-radio',
      name: 'Aetheris Hybrid Radio',
      description:
        'Autonomous 24/7 AI radio network & real-time Web Audio synthesizer powered by 512 collaborative Hybrid models.',
      version: '1.0.0',
      origin,
      capabilities: [
        'live-audio-synth',
        'multi-station-radio',
        'gemini-superintendent',
        'regional-mood',
        '4-bar-automation',
      ],
      totalModels: engine.models.length,
      totalCyclesCompleted: engine.totalCyclesCompleted,
      convergenceMode: engine.getConvergenceMode(),
      stations: engine.getStationIds().map((genre) => {
        const st = engine.stations[genre];
        return {
          id: st.id,
          name: st.name,
          frequency: st.frequency,
          genreLabel: st.genreLabel,
          isAiFounded: Boolean(st.isAiFounded),
          currentPatchTitle: st.currentPatch.title,
          bpm: st.currentPatch.bpm,
          cycleCount: st.cycleCount,
        };
      }),
      endpoints: {
        manifest: `${origin}/api/cloud-vault/manifest`,
        export: `${origin}/api/cloud-vault/export`,
        state: `${origin}/api/state`,
        models: `${origin}/api/models`,
        streamsStatus: `${origin}/api/streams/status`,
        liveStreamMp3: `${origin}/api/stream/:stationId.mp3`,
        liveStreamOgg: `${origin}/api/stream/:stationId.ogg`,
        liveStreamWav: `${origin}/api/stream/:stationId.wav`,
        evolve: `${origin}/api/stations/:stationId/evolve`,
        ws: `${proto === 'https' ? 'wss' : 'ws'}://${host}/ws`,
      },
      generatedAt: new Date().toISOString(),
    });
  });

  app.get('/api/cloud-vault/export', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({
      schema: 'cloud-vault.export.v1',
      appId: 'aetheris-hybrid-radio',
      exportedAt: new Date().toISOString(),
      snapshot: engine.getSnapshot(),
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  if (withWebSocket && server) {
    // Public library playback remains disabled unless a fully configured service is explicitly injected.
    await options.broadcastPlayback?.start();
    engine.startAutonomousLoop();

    let shuttingDown = false;
    const shutdown = async (signal: NodeJS.Signals) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`[shutdown] Received ${signal}; draining broadcast workers, radio streams and WebSocket clients.`);
      engine.stopAutonomousLoop();
      const forceCloseTimer = setTimeout(() => {
        wss?.clients.forEach((client) => client.terminate());
        server.closeAllConnections();
      }, 8000);
      forceCloseTimer.unref();
      try {
        const drained = await options.broadcastPlayback?.stopAndWait(7000);
        if (drained === false) {
          console.error('[shutdown] Broadcast playback did not drain before its deadline.');
          process.exitCode = 1;
        }
      } catch (error) {
        console.error('[shutdown] Broadcast playback shutdown failed:', error);
        process.exitCode = 1;
      }
      server.close((error) => {
        clearTimeout(forceCloseTimer);
        if (error) {
          console.error('[shutdown] HTTP server close failed:', error);
          process.exitCode = 1;
        } else {
          console.log('[shutdown] Aetheris radio server stopped cleanly.');
        }
      });
    };

    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`Aetheris Hybrid Radio listening on http://0.0.0.0:${PORT}`);
    });
  }

  return app;
}

if (!process.env.VERCEL) {
  createApp({ withWebSocket: true }).catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}
