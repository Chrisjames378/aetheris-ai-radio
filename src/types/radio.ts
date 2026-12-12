export type CoreStationGenre =
  | 'witchhouse'
  | 'wave'
  | 'future_garage'
  | 'progressive_trance';

export type StationGenre = string;

export interface StationCapacitySnapshot {
  current: number;
  core: number;
  autonomous: number;
  total: number;
}

export interface StationGenreSpec {
  bpmRange: [number, number];
  swingRange: [number, number];
  aesthetic: string;
  rhythmHint: string;
  accentHex?: string;
  secondaryHex?: string;
}

export type OscWaveform = 'sawtooth' | 'square' | 'triangle' | 'sine';
export type FilterType = 'lowpass' | 'bandpass' | 'highpass';
export type VisualizerMode =
  | 'fft'
  | 'circular_oscilloscope'
  | 'matrix_waterfall'
  | 'webgl_3d_spectrum';

export type LfoWaveform = 'sine' | 'triangle' | 'sawtooth' | 'square';
export type LfoDestination =
  | 'filterCutoff'
  | 'filterResonance'
  | 'stereoPan'
  | 'wavetableIndex';

export interface LfoRoutingTargetConfig {
  enabled: boolean;
  waveform: LfoWaveform;
  rateHz: number;
  amount: number; // -1..1 normalized bipolar depth
  syncToBpm: boolean;
}

export type LfoRoutingMatrix = Record<LfoDestination, LfoRoutingTargetConfig>;

export type ModelCluster =
  | 'Synthesis'
  | 'Harmonic'
  | 'Rhythm'
  | 'Broadcast'
  | 'Mastering'
  | 'Superintendent';

export type GeminiVoiceName = 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';

export interface SynthStepMatrix {
  kick: number[];
  snare: number[];
  hat: number[];
  bass: (number | null)[];
  lead: (number | null)[];
  padChords: number[][];
}

export type AutomationTarget =
  | 'filterCutoff'
  | 'filterResonance'
  | 'detuneCents'
  | 'lfoDepth'
  | 'subLevel'
  | 'drive';

export interface AutomationLane {
  id: AutomationTarget;
  enabled: boolean;
  points: number[];
}

export type SpatialMotionMode =
  | 'static'
  | 'orbit_cw'
  | 'orbit_ccw'
  | 'pendulum'
  | 'figure_eight';

export type SpatialPanningMode = 'HRTF' | 'equalpower';

export interface StemSpatialConfig {
  x: number;
  y: number;
  z: number;
  motion: SpatialMotionMode;
  speedCyclesPerBar: number;
  orbitRadius: number;
}

export type SpatialSoundscapeConfig = Record<StemKey, StemSpatialConfig>;

export interface SynthPatch {
  id: string;
  title: string;
  authorModels: string[];
  evolutionNote: string;
  bpm: number;
  swing: number;
  rootMidi: number;
  scaleIntervals: number[];
  osc1Wave: OscWaveform;
  osc2Wave: OscWaveform;
  detuneCents: number;
  subLevel: number;
  noiseLevel: number;
  filterType: FilterType;
  filterCutoff: number;
  filterResonance: number;
  lfoRate: number;
  lfoDepth: number;
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  drive: number;
  reverbMix: number;
  delayMix: number;
  delayTimeBeats: number;
  steps: SynthStepMatrix;
  automation?: Partial<Record<AutomationTarget, AutomationLane>>;
  spatial?: Partial<Record<StemKey, StemSpatialConfig>>;
  wavetableIndex?: number; // 0..1 morph position across harmonic wavetable bank
  lfoMatrix?: Partial<LfoRoutingMatrix>;
}

export interface HybridModel {
  id: string;
  codename: string;
  cluster: ModelCluster;
  assignedStation: StationGenre;
  specialty: string;
  synergyWeight: number;
  cyclesCompleted: number;
  lastContribution: string;
}

export interface BroadcastLine {
  speaker: string;
  modelId: string;
  text: string;
}

export interface VoteTallies {
  up: number;
  down: number;
}

export interface RadioBroadcastMessage {
  id: string;
  stationId: StationGenre;
  timestamp: number;
  type: 'host_dialogue' | 'listener_prompt' | 'superintendent_update';
  topic: string;
  lines: BroadcastLine[];
  audioBase64?: string;
  audioMimeType?: string;
  patchTitle?: string;
  votes?: VoteTallies;
}

export interface ModelReasoningToken {
  modelId: string;
  cluster: ModelCluster;
  parameterFocus: string;
  reasoning: string;
  acousticImpact: string;
}

export interface DecisionEvaluationInsights {
  modelUsed: string;
  genreFitScore: number; // 0..1 normalized score from the independent routed Gemini critic council
  headroomSafeProb: number; // 0..1 model-estimated headroom safety score
  spatialClarityProb?: number; // 0..1 model-estimated 3D HRTF separation score
  melodicCohesionScore?: number; // 0..1 normalized calibrated melodic/chord score
  dynamicContrastProb?: number; // 0..1 model-estimated rhythmic contrast score
  djMixReadinessScore?: number; // 0..1 normalized calibrated live radio/DJ blend readiness
  recommendedFocus: string;
  confidence: number;
}

export interface InterModelHandoff {
  fromCluster: ModelCluster;
  toCluster: ModelCluster;
  fromModelId: string;
  toModelId: string;
  critiqueOrProposal: string;
  resolution: string;
  synergyBoost: number;
}

export interface MultiModelProductionStage {
  stage: 'Composition & Rhythm' | 'Harmony & Bass' | 'Wavetable & LFO Design' | '3D Spatial & Mastering' | 'AI DJ & Broadcast' | 'Swarm Consensus';
  leadCluster: ModelCluster;
  contributingModels: string[];
  artifactSummary: string;
  score: number;
}

export interface EvolutionReasoningInsights {
  modelUsed: string;
  thinkingLevelUsed?: 'xhigh' | 'high' | 'medium' | 'low' | 'minimal';
  thoughtsTokenCount?: number;
  nativeThoughtTrace?: string;
  patternEmergenceSummary: string;
  memoryInfluence: string;
  modelTokens: ModelReasoningToken[];
  interModelHandoffs?: InterModelHandoff[];
  decisionEvaluation?: DecisionEvaluationInsights;
  semanticMemoryMatches?: string[];
  multiPassRefined?: boolean;
  draftGenreFitScore?: number;
  refinementDeltaSummary?: string;
  adaptiveFocusApplied?: string;
  automationLanesSynthesized?: string[];
  productionStages?: MultiModelProductionStage[];
  multiModelSynergyGain?: number;
}

export interface ClusterConsensusVote {
  cluster: ModelCluster;
  leadModelId: string;
  participatingCount: number;
  averageSynergy: number;
  agreementScore: number; // 0..1 weighted cluster approval
  stance: 'approved' | 'refined' | 'dissenting';
  rationale: string;
}

export interface SwarmConsensusTelemetry {
  cycleNumber: number;
  stationId: StationGenre;
  interactionId?: string;
  previousInteractionId?: string;
  consensusScore: number; // 0..1 global weighted swarm consensus
  quorumMet: boolean;
  refinementPasses: number;
  participatingModelsCount: number;
  activeClusterVotes: ClusterConsensusVote[];
  selfImprovementDelta: number;
  policyAdjustment: string;
  clusterSynergyBoosts?: Partial<Record<ModelCluster, number>>;
  adaptiveDirectiveBias?: string;
  handoffCount?: number;
  evaluatedAt: number;
}

export interface SwarmModelStackInfo {
  orchestration: string;
  reasoningDepth: string;
  critic: string;
  embeddings: string;
  voice: string;
}

export interface SwarmArchitectureSummary {
  totalModels: number;
  clusterCounts: Record<ModelCluster, number>;
  clusterAverageSynergy: Record<ModelCluster, number>;
  averageConsensusScore: number;
  cumulativeSelfImprovementGain: number;
  interactionChains: Partial<Record<StationGenre, string>>;
  recentConsensus: SwarmConsensusTelemetry[];
  clusterCouplingScores?: { pair: string; score: number }[];
  adaptiveDirectiveBias?: Partial<Record<StationGenre, string>>;
  totalRefinementPasses?: number;
  averageThinkingTokens?: number;
  modelStack?: SwarmModelStackInfo;
}

export interface EvolutionLogEntry {
  cycleNumber: number;
  timestamp: number;
  stationId: StationGenre;
  superintendentDirective: string;
  collaboratingModels: string[];
  previousPatchTitle: string;
  newPatchTitle: string;
  improvementSummary: string;
  parameterDeltas: string[];
  patchId?: string;
  votes?: VoteTallies;
  reasoningInsights?: EvolutionReasoningInsights;
  patchSnapshot?: SynthPatch;
  consensusTelemetry?: SwarmConsensusTelemetry;
}

export interface RatedPatchSummary {
  patchId: string;
  title: string;
  bpm: number;
  filterCutoff: number;
  detuneCents: number;
  oscSignature: string;
  netScore: number;
}

export interface StationMemory {
  preferredTraits: string[];
  avoidedTraits: string[];
  topRatedPatches: RatedPatchSummary[];
  recentFeedbackNotes: string[];
}

export interface StationHost {
  modelId: string;
  name: string;
  role: string;
  voiceName: GeminiVoiceName;
  voiceStyle: string;
}

export interface StationState {
  id: StationGenre;
  name: string;
  frequency: string;
  genreLabel: string;
  coverImage: string;
  description: string;
  hosts: [StationHost, StationHost];
  currentPatch: SynthPatch;
  currentTopic: string;
  currentTrackVotes: VoteTallies;
  messages: RadioBroadcastMessage[];
  listenerCount: number;
  trackStartedAt: number;
  cycleCount: number;
  isSynthesizing: boolean;
  genreSpec?: StationGenreSpec;
  isAiFounded?: boolean;
  foundedAt?: number;
  foundedByModels?: string[];
  foundingRationale?: string;
}

export type SegmentType = 'evolution_cycle' | 'harmonic_shift' | 'host_roundtable';

export interface ScheduledBroadcastSegment {
  id: string;
  stationId: StationGenre;
  scheduledFor: number;
  segmentTitle: string;
  directive: string;
  assignedModels: string[];
  segmentType: SegmentType;
  status: 'queued' | 'in_progress';
}

export type WorldRegionId =
  | 'north_america'
  | 'latin_america'
  | 'europe'
  | 'middle_east_africa'
  | 'asia_pacific'
  | 'oceania';

export interface RegionalMoodBucket {
  regionId: WorldRegionId;
  label: string;
  hubCities: string;
  coordinates: [number, number];
  upvotes: number;
  downvotes: number;
  activeListeners: number;
  byStation: Record<StationGenre, VoteTallies>;
  lastVoteAt: number | null;
}

export type StemKey = 'drums' | 'bass' | 'lead' | 'pad';

export interface StemChannelState {
  gain: number;
  mute: boolean;
  solo: boolean;
}

export type StemMixerState = Record<StemKey, StemChannelState>;

export type ArpMode = 'off' | 'up' | 'down' | 'updown';

export interface PerformanceFxState {
  lpfSweep: boolean;
  hpfWash: boolean;
  echoFreeze: boolean;
  stereoWidth: number;
  arpMode: ArpMode;
  arpOctaves: 1 | 2;
  granularMix?: number;
}

export type ReactionKind = 'fire' | 'hypnotic' | 'deep' | 'euphoric' | 'drop';

export interface ListenerReactionEvent {
  id: string;
  stationId: StationGenre;
  kind: ReactionKind;
  senderName: string;
  regionId: WorldRegionId;
  timestamp: number;
}

export type AutoDjMode = 'mood_morph' | 'station_cycle' | 'harmonic_drift';
export type AiDjTransitionStyle = 'harmonic_blend' | 'filter_sweep' | 'echo_out';

export interface AiDjQueueItem {
  id: string;
  stationId: StationGenre;
  title: string;
  prompt: string;
  requestedBy: string;
  djModelId: string;
  createdAt: number;
}

export interface AutoDjConfig {
  enabled: boolean;
  intervalBars: 4 | 8 | 16;
  mode: AutoDjMode;
  lastTransitionAt: number | null;
  transitionStyle?: AiDjTransitionStyle;
  autoProduceTracks?: boolean;
  activeDjPersona?: string;
  activeDjModelId?: string;
  lastDjAction?: string;
  lastProductionAt?: number | null;
  tracksProducedCount?: number;
  reactionInfluence?: string;
  swarmAdaptiveFocus?: string;
}

export type MidiCcTarget =
  | 'filterCutoff'
  | 'filterResonance'
  | 'wavetableIndex'
  | 'lfoDepth'
  | 'stereoPan'
  | 'drive';

export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: 'connected' | 'disconnected';
  connection: 'open' | 'closed' | 'pending';
}

export interface MidiLiveEvent {
  id: string;
  timestamp: number;
  kind: 'note_on' | 'note_off' | 'cc' | 'pitch_bend';
  channel: number;
  noteOrCc: number;
  value: number;
  label: string;
}

export interface MidiStateSnapshot {
  supported: boolean;
  permissionState: 'idle' | 'granted' | 'denied' | 'unsupported';
  error: string | null;
  inputs: MidiDeviceInfo[];
  selectedInputId: string; // 'all' or device id
  channelFilter: number; // 0 = all, 1..16
  activeNotes: number[];
  sustainDown: boolean;
  pitchBendSemitones: number;
  ccMappings: Record<number, MidiCcTarget>;
  learningTarget: MidiCcTarget | null;
  recentEvents: MidiLiveEvent[];
}

export interface CollectiveStateSnapshot {
  totalModels: number;
  superintendentName: string;
  convergenceMode: string;
  totalCyclesCompleted: number;
  activeTaskForceIds: string[];
  stations: Record<StationGenre, StationState>;
  stationCapacity: StationCapacitySnapshot;
  evolutionLog: EvolutionLogEntry[];
  schedule: ScheduledBroadcastSegment[];
  stationMemory: Record<StationGenre, StationMemory>;
  regionalMood: Record<WorldRegionId, RegionalMoodBucket>;
  worldListeners: number;
  serverEpochMs: number;
  autoDj?: AutoDjConfig;
  djQueue?: AiDjQueueItem[];
  recentReactions?: ListenerReactionEvent[];
  reactionTallies?: Record<StationGenre, Record<ReactionKind, number>>;
  swarmArchitecture?: SwarmArchitectureSummary;
}

export type ServerWsEvent =
  | { type: 'state:init'; payload: CollectiveStateSnapshot }
  | {
      type: 'station:patch_updated';
      payload: {
        stationId: StationGenre;
        patch: SynthPatch;
        trackStartedAt: number;
        cycleCount: number;
        isSynthesizing: boolean;
        currentTrackVotes: VoteTallies;
      };
    }
  | {
      type: 'station:broadcast_message';
      payload: {
        stationId: StationGenre;
        message: RadioBroadcastMessage;
        currentTopic: string;
      };
    }
  | {
      type: 'station:status';
      payload: {
        stationId: StationGenre;
        isSynthesizing: boolean;
      };
    }
  | {
      type: 'collective:evolution';
      payload: {
        entry: EvolutionLogEntry;
        totalCyclesCompleted: number;
        convergenceMode: string;
        activeTaskForceIds: string[];
        stationMemory: Record<StationGenre, StationMemory>;
        swarmArchitecture?: SwarmArchitectureSummary;
      };
    }
  | {
      type: 'station:vote_updated';
      payload: {
        stationId: StationGenre;
        targetType: 'track' | 'message';
        targetId: string;
        votes: VoteTallies;
        stationMemory: StationMemory;
        regionalMood: Record<WorldRegionId, RegionalMoodBucket>;
        evolutionLogEntryVotes?: { cycleNumber: number; votes: VoteTallies };
      };
    }
  | {
      type: 'listeners:updated';
      payload: {
        worldListeners: number;
        stationCounts: Record<StationGenre, number>;
        regionalMood: Record<WorldRegionId, RegionalMoodBucket>;
      };
    }
  | {
      type: 'schedule:updated';
      payload: {
        schedule: ScheduledBroadcastSegment[];
      };
    }
  | {
      type: 'health:pong';
      payload: {
        clientSentAt: number;
        serverTimeMs: number;
        stationId: StationGenre;
      };
    }
  | {
      type: 'station:reaction_pulse';
      payload: {
        reaction: ListenerReactionEvent;
        tallies: Record<ReactionKind, number>;
      };
    }
  | {
      type: 'b2b:morph_synced';
      payload: {
        stationId: StationGenre;
        senderName: string;
        senderClientId: string;
        patch: SynthPatch;
        morphLabel: string;
      };
    }
  | {
      type: 'autodj:status';
      payload: {
        autoDj: AutoDjConfig;
        djQueue?: AiDjQueueItem[];
      };
    }
  | {
      type: 'stream:telemetry';
      payload: {
        stations: Record<StationGenre, StationStreamTelemetry>;
        serverEpochMs: number;
      };
    }
  | {
      type: 'station:founded';
      payload: {
        station: StationState;
        stationMemory: StationMemory;
        stationCapacity: StationCapacitySnapshot;
        totalCyclesCompleted: number;
        evolutionLogEntry?: EvolutionLogEntry;
      };
    }
  | {
      type: 'error';
      payload: { message: string; stationId?: StationGenre };
    };

export interface StationStreamTelemetry {
  stationId: StationGenre;
  sampleRate: number;
  channels: number;
  patchId: string;
  patchTitle: string;
  bpm: number;
  rmsDb: number;
  peakDb: number;
  activeHttpListeners: number;
  totalSecondsRendered: number;
  crossfading: boolean;
  voiceActive: boolean;
  mp3EncoderActive: boolean;
  oggEncoderActive: boolean;
  bar: number;
  step: number;
  lastComposedAt: number;
}

export interface ServerStationHealth {
  stationId: StationGenre;
  connectedClients: number;
  cycleSuccessCount: number;
  cycleFailureCount: number;
  lastCycleDurationMs: number | null;
  lastSuccessAt: number | null;
  lastErrorMessage: string | null;
  isSynthesizing: boolean;
}

export interface WsConnectionHealth {
  status: 'connected' | 'reconnecting' | 'disconnected';
  wsRttMs: number | null;
  reconnectCount: number;
  lastPongAt: number | null;
}
