/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { synthEngine } from './audio/HybridSynthEngine';
import { AiDjConsoleModal } from './components/AiDjConsoleModal';
import { CollectiveView } from './components/CollectiveView';
import { ListenerProfileView } from './components/ListenerProfileView';
import { LiveBroadcastView } from './components/LiveBroadcastView';
import { MidiControllerModal } from './components/MidiControllerModal';
import { MoodReactiveBackgroundCanvas } from './components/MoodReactiveBackgroundCanvas';
import { ProductionBreakdownModal } from './components/ProductionBreakdownModal';
import { SuperintendentView } from './components/SuperintendentView';
import { SynthStudioView } from './components/SynthStudioView';
import { TopBar, WorkspaceTab } from './components/TopBar';
import { useFirebase, type ListenerProfileFields } from './context/FirebaseContext';
import {
  AutoDjConfig,
  CollectiveStateSnapshot,
  EvolutionLogEntry,
  PerformanceFxState,
  RadioBroadcastMessage,
  ReactionKind,
  ServerWsEvent,
  StationGenre,
  StationStreamTelemetry,
  StemMixerState,
  SynthPatch,
  VisualizerMode,
  WorldRegionId,
  WsConnectionHealth,
} from './types/radio';

function detectListenerRegion(): WorldRegionId {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (
      /America\/(Sao_Paulo|Buenos_Aires|Mexico_City|Bogota|Lima|Santiago|Caracas|Montevideo)/i.test(
        tz
      )
    ) {
      return 'latin_america';
    }
    if (tz.startsWith('America/')) return 'north_america';
    if (tz.startsWith('Europe/')) return 'europe';
    if (
      tz.startsWith('Africa/') ||
      /Asia\/(Dubai|Riyadh|Jerusalem|Tehran|Baghdad|Beirut|Amman|Qatar|Kuwait)/i.test(
        tz
      )
    ) {
      return 'middle_east_africa';
    }
    if (tz.startsWith('Australia/') || tz.startsWith('Pacific/')) {
      return 'oceania';
    }
    if (tz.startsWith('Asia/')) return 'asia_pacific';
  } catch {
    // Fallback below
  }
  return 'north_america';
}

export default function App() {
  const {
    user,
    authReady,
    listenerProfile,
    authBusy,
    cloudError,
    clearCloudError,
    signIn,
    signOutUser,
    syncUserPreferences,
    updateListenerProfile,
  } = useFirebase();

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('broadcast');
  const [collective, setCollective] = useState<CollectiveStateSnapshot | null>(
    null
  );
  const [activeStationId, setActiveStationId] =
    useState<StationGenre>('witchhouse');
  const [listenerRegion, setListenerRegion] = useState<WorldRegionId>(() =>
    detectListenerRegion()
  );
  const [isAudioActive, setIsAudioActive] = useState(false);
  const [currentStep, setCurrentStep] = useState(0);
  const [currentBar, setCurrentBar] = useState(0);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isWavRecording, setIsWavRecording] = useState(false);
  const [b2bSyncEnabled, setB2bSyncEnabled] = useState(false);
  const [b2bNotice, setB2bNotice] = useState<string | null>(null);
  const [stemMixer, setStemMixer] = useState<StemMixerState>(() =>
    synthEngine.getStemMixer()
  );
  const [perfFx, setPerfFx] = useState<PerformanceFxState>(() =>
    synthEngine.getPerformanceFx()
  );
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [masterVolume, setMasterVolume] = useState(0.9);
  const [userVotes, setUserVotes] = useState<Record<string, 'up' | 'down'>>({});
  const [auditioningEntry, setAuditioningEntry] = useState<{
    cycleNumber: number;
    stationId: StationGenre;
    patchTitle: string;
  } | null>(null);
  const [wsHealth, setWsHealth] = useState<WsConnectionHealth>({
    status: 'reconnecting',
    wsRttMs: null,
    reconnectCount: 0,
    lastPongAt: null,
  });
  const [showMoodCanvas, setShowMoodCanvas] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('aetheris_mood_canvas_v1');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const [showAiDjModal, setShowAiDjModal] = useState(false);
  const [showMidiModal, setShowMidiModal] = useState(false);
  const [showProductionModal, setShowProductionModal] = useState(false);
  const [visualizerMode, setVisualizerMode] = useState<VisualizerMode>(() => {
    try {
      const saved = window.localStorage.getItem('aetheris_visualizer_mode_v1');
      if (
        saved === 'fft' ||
        saved === 'circular_oscilloscope' ||
        saved === 'matrix_waterfall' ||
        saved === 'webgl_3d_spectrum'
      ) {
        return saved;
      }
    } catch {
      // Ignore storage errors
    }
    return 'fft';
  });
  const [streamTelemetry, setStreamTelemetry] = useState<Record<
    StationGenre,
    StationStreamTelemetry
  > | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const activeStationRef = useRef<StationGenre>(activeStationId);
  const listenerRegionRef = useRef<WorldRegionId>(listenerRegion);
  const isAudioActiveRef = useRef<boolean>(isAudioActive);
  const patchTimerRef = useRef<number | null>(null);
  const b2bTimerRef = useRef<number | null>(null);
  const lastB2bSentRef = useRef<number>(0);

  useEffect(() => {
    activeStationRef.current = activeStationId;
  }, [activeStationId]);

  useEffect(() => {
    listenerRegionRef.current = listenerRegion;
  }, [listenerRegion]);

  useEffect(() => {
    isAudioActiveRef.current = isAudioActive;
  }, [isAudioActive]);

  // Subscribe to Web Audio 4-bar / 16-step playhead
  useEffect(() => {
    return synthEngine.subscribeStep((step, bar) => {
      setCurrentStep(step);
      setCurrentBar(bar);
    });
  }, []);

  // Fetch initial state + connect real-time WebSocket
  useEffect(() => {
    let disposed = false;
    let reconnectTimer: number | null = null;
    let backoffMs = 1000;

    fetch('/api/state')
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to fetch radio state (${res.status})`);
        return res.json();
      })
      .then((snapshot: CollectiveStateSnapshot) => {
        if (!disposed) {
          setCollective(snapshot);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!disposed) {
          setErrorBanner(
            err instanceof Error ? err.message : 'Unable to reach broadcast server.'
          );
          setLoading(false);
        }
      });

    const connectWs = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      const sendPing = () => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'health:ping',
              clientSentAt: performance.now(),
              stationId: activeStationRef.current,
            })
          );
        }
      };

      ws.onopen = () => {
        backoffMs = 1000;
        setWsHealth((prev) => ({
          ...prev,
          status: 'connected',
        }));
        ws.send(
          JSON.stringify({
            type: 'tune',
            stationId: activeStationRef.current,
            regionId: listenerRegionRef.current,
          })
        );
        sendPing();
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as ServerWsEvent;
          handleWsEvent(msg);
        } catch {
          // Ignore invalid JSON frames
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setWsHealth((prev) => ({
          ...prev,
          status: 'reconnecting',
          reconnectCount: prev.reconnectCount + 1,
        }));
        reconnectTimer = window.setTimeout(() => {
          backoffMs = Math.min(10000, backoffMs * 1.5);
          connectWs();
        }, backoffMs);
      };
    };

    const pingInterval = window.setInterval(() => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'health:ping',
            clientSentAt: performance.now(),
            stationId: activeStationRef.current,
          })
        );
      }
    }, 5000);

    const handleWsEvent = (event: ServerWsEvent) => {
      if (event.type === 'state:init') {
        setCollective(event.payload);
        setLoading(false);
        return;
      }

      if (event.type === 'health:pong') {
        const rtt = Number(
          Math.max(0.1, performance.now() - event.payload.clientSentAt).toFixed(1)
        );
        setWsHealth((prev) => ({
          ...prev,
          status: 'connected',
          wsRttMs: rtt,
          lastPongAt: Date.now(),
        }));
        return;
      }

      if (event.type === 'b2b:morph_synced') {
        if (event.payload.stationId === activeStationRef.current) {
          synthEngine.setStationPatch(
            event.payload.stationId,
            event.payload.patch
          );
          setB2bNotice(
            `B2B Sync from ${event.payload.senderName}: ${event.payload.morphLabel}`
          );
          if (b2bTimerRef.current !== null) {
            window.clearTimeout(b2bTimerRef.current);
          }
          b2bTimerRef.current = window.setTimeout(() => setB2bNotice(null), 4000);
        }
        return;
      }

      if (event.type === 'stream:telemetry') {
        setStreamTelemetry(event.payload.stations);
        return;
      }

      if (event.type === 'error') {
        setErrorBanner(event.payload.message);
        return;
      }

      setCollective((prev) => {
        if (!prev) return prev;

        if (event.type === 'listeners:updated') {
          const nextStations = { ...prev.stations };
          (Object.keys(event.payload.stationCounts) as StationGenre[]).forEach(
            (g) => {
              nextStations[g] = {
                ...nextStations[g],
                listenerCount: event.payload.stationCounts[g],
              };
            }
          );
          return {
            ...prev,
            worldListeners: event.payload.worldListeners,
            stations: nextStations,
            regionalMood: event.payload.regionalMood ?? prev.regionalMood,
          };
        }

        if (event.type === 'station:status') {
          const st = prev.stations[event.payload.stationId];
          return {
            ...prev,
            stations: {
              ...prev.stations,
              [event.payload.stationId]: {
                ...st,
                isSynthesizing: event.payload.isSynthesizing,
              },
            },
          };
        }

        if (event.type === 'station:patch_updated') {
          const {
            stationId,
            patch,
            trackStartedAt,
            cycleCount,
            isSynthesizing,
            currentTrackVotes,
          } = event.payload;
          const st = prev.stations[stationId];
          if (stationId === activeStationRef.current) {
            if (patch.id !== st.currentPatch.id && isAudioActiveRef.current) {
              synthEngine.crossfadeToPatch(stationId, patch, 2.5);
            } else {
              synthEngine.setStationPatch(stationId, patch);
            }
          }
          return {
            ...prev,
            stations: {
              ...prev.stations,
              [stationId]: {
                ...st,
                currentPatch: patch,
                trackStartedAt,
                cycleCount,
                isSynthesizing,
                currentTrackVotes: currentTrackVotes ?? st.currentTrackVotes,
              },
            },
          };
        }

        if (event.type === 'station:broadcast_message') {
          const { stationId, message, currentTopic } = event.payload;
          const st = prev.stations[stationId];
          // Idempotent guard against duplicate message IDs
          if (st.messages.some((m) => m.id === message.id)) {
            return prev;
          }

          if (
            stationId === activeStationRef.current &&
            isAudioActiveRef.current &&
            message.audioBase64
          ) {
            synthEngine.enqueueVoiceWav(
              message.audioBase64,
              () => setIsSpeaking(true),
              () => setIsSpeaking(false)
            );
          }

          return {
            ...prev,
            stations: {
              ...prev.stations,
              [stationId]: {
                ...st,
                currentTopic,
                messages: [message, ...st.messages].slice(0, 30),
              },
            },
          };
        }

        if (event.type === 'collective:evolution') {
          const {
            entry,
            totalCyclesCompleted,
            convergenceMode,
            activeTaskForceIds,
            stationMemory,
            swarmArchitecture,
          } = event.payload;
          if (
            prev.evolutionLog.some((e) => e.cycleNumber === entry.cycleNumber)
          ) {
            return prev;
          }
          return {
            ...prev,
            totalCyclesCompleted,
            convergenceMode,
            activeTaskForceIds,
            stationMemory: stationMemory ?? prev.stationMemory,
            swarmArchitecture: swarmArchitecture ?? prev.swarmArchitecture,
            evolutionLog: [entry, ...prev.evolutionLog].slice(0, 60),
          };
        }

        if (event.type === 'station:vote_updated') {
          const {
            stationId,
            targetType,
            targetId,
            votes,
            stationMemory,
            regionalMood,
            evolutionLogEntryVotes,
          } = event.payload;
          const st = prev.stations[stationId];
          const nextMessages =
            targetType === 'message'
              ? st.messages.map((m) => (m.id === targetId ? { ...m, votes } : m))
              : st.messages;
          const nextLog = evolutionLogEntryVotes
            ? prev.evolutionLog.map((e) =>
                e.cycleNumber === evolutionLogEntryVotes.cycleNumber
                  ? { ...e, votes: evolutionLogEntryVotes.votes }
                  : e
              )
            : prev.evolutionLog;

          return {
            ...prev,
            stationMemory: {
              ...prev.stationMemory,
              [stationId]: stationMemory,
            },
            regionalMood: regionalMood ?? prev.regionalMood,
            evolutionLog: nextLog,
            stations: {
              ...prev.stations,
              [stationId]: {
                ...st,
                currentTrackVotes:
                  targetType === 'track' && st.currentPatch.id === targetId
                    ? votes
                    : st.currentTrackVotes,
                messages: nextMessages,
              },
            },
          };
        }

        if (event.type === 'schedule:updated') {
          return {
            ...prev,
            schedule: event.payload.schedule,
          };
        }

        if (event.type === 'autodj:status') {
          return {
            ...prev,
            autoDj: event.payload.autoDj,
            ...(event.payload.djQueue ? { djQueue: event.payload.djQueue } : {}),
          };
        }

        if (event.type === 'station:reaction_pulse') {
          const { reaction, tallies } = event.payload;
          if (prev.recentReactions?.some((r) => r.id === reaction.id)) {
            return prev;
          }
          return {
            ...prev,
            recentReactions: [reaction, ...(prev.recentReactions || [])].slice(0, 25),
            reactionTallies: {
              ...(prev.reactionTallies || {
                witchhouse: { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 },
                wave: { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 },
                future_garage: { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 },
                progressive_trance: { fire: 0, hypnotic: 0, deep: 0, euphoric: 0, drop: 0 },
              }),
              [reaction.stationId]: tallies,
            },
          };
        }

        return prev;
      });
    };

    connectWs();

    return () => {
      disposed = true;
      window.clearInterval(pingInterval);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  const handleToggleAudio = useCallback(async () => {
    if (!collective) return;
    if (isAudioActive) {
      if (isRecording) {
        await synthEngine.stopRecordingAndDownload(
          `aetheris-${activeStationId}-${Date.now()}.webm`
        );
        setIsRecording(false);
      }
      synthEngine.stop();
      setIsAudioActive(false);
      setIsSpeaking(false);
      setAuditioningEntry(null);
    } else {
      const st = collective.stations[activeStationId];
      await synthEngine.start(activeStationId, st.currentPatch, st.trackStartedAt);
      setIsAudioActive(true);
    }
  }, [collective, isAudioActive, isRecording, activeStationId]);

  const handleStartAudio = useCallback(async () => {
    if (!collective || isAudioActive) return;
    const st = collective.stations[activeStationId];
    await synthEngine.start(activeStationId, st.currentPatch, st.trackStartedAt);
    setIsAudioActive(true);
  }, [collective, isAudioActive, activeStationId]);

  const handleStopLocalSynth = useCallback(() => {
    if (!isAudioActive) return;
    synthEngine.stop();
    setIsAudioActive(false);
    setIsSpeaking(false);
    setAuditioningEntry(null);
  }, [isAudioActive]);

  const handleSelectStation = useCallback(
    (stationId: StationGenre) => {
      setActiveStationId(stationId);
      setAuditioningEntry(null);
      void syncUserPreferences(listenerRegionRef.current, stationId);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'tune',
            stationId,
            regionId: listenerRegionRef.current,
          })
        );
      }
      if (collective) {
        const st = collective.stations[stationId];
        synthEngine.stopVoice();
        setIsSpeaking(false);
        if (isAudioActiveRef.current) {
          synthEngine.crossfadeToPatch(stationId, st.currentPatch, 1.4);
        } else {
          synthEngine.setStationPatch(stationId, st.currentPatch);
        }
      }
    },
    [collective, syncUserPreferences]
  );

  const handleSaveListenerProfile = useCallback(
    async (profile: ListenerProfileFields) => {
      await updateListenerProfile(profile);
      setListenerRegion(profile.preferredRegion);
      listenerRegionRef.current = profile.preferredRegion;
      handleSelectStation(profile.preferredStation);
    },
    [handleSelectStation, updateListenerProfile]
  );

  const handleChangeListenerRegion = useCallback(
    (regionId: WorldRegionId) => {
      setListenerRegion(regionId);
      void syncUserPreferences(regionId, activeStationRef.current);
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'tune',
            stationId: activeStationRef.current,
            regionId,
          })
        );
      }
    },
    [syncUserPreferences]
  );

  const handleTriggerEvolution = useCallback(
    async (stationId: StationGenre, prompt?: string) => {
      setErrorBanner(null);
      const res = await fetch(`/api/stations/${stationId}/evolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setErrorBanner(
          body.error || `Evolution request failed (${res.status}).`
        );
      }
    },
    []
  );

  const handleRunConsensusCycle = useCallback(
    async (
      stationId: StationGenre,
      directive?: string,
      consensusThreshold = 0.78
    ) => {
      setErrorBanner(null);
      const res = await fetch('/api/swarm/consensus-cycle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stationId, directive, consensusThreshold }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setErrorBanner(
          body.error || `Swarm consensus cycle failed (${res.status}).`
        );
      } else {
        const data = await res.json().catch(() => null);
        if (data?.architecture) {
          setCollective((prev) =>
            prev
              ? {
                  ...prev,
                  swarmArchitecture: data.architecture,
                }
              : prev
          );
        }
      }
    },
    []
  );

  const handleSendListenerChat = useCallback(
    async (stationId: StationGenre, message: string) => {
      setErrorBanner(null);
      const res = await fetch(`/api/stations/${stationId}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setErrorBanner(
          body.error || `Listener transmission failed (${res.status}).`
        );
      }
    },
    []
  );

  const handleVote = useCallback(
    async (
      stationId: StationGenre,
      targetType: 'track' | 'message',
      targetId: string,
      vote: 'up' | 'down'
    ) => {
      const voteKey = `${targetType}:${targetId}`;
      if (userVotes[voteKey]) return;
      setErrorBanner(null);
      setUserVotes((prev) => ({ ...prev, [voteKey]: vote }));
      try {
        const res = await fetch(`/api/stations/${stationId}/vote`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetType,
            targetId,
            vote,
            regionId: listenerRegionRef.current,
          }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          setUserVotes((prev) => {
            const copy = { ...prev };
            delete copy[voteKey];
            return copy;
          });
          setErrorBanner(body.error || `Vote submission failed (${res.status}).`);
        }
      } catch {
        setUserVotes((prev) => {
          const copy = { ...prev };
          delete copy[voteKey];
          return copy;
        });
        setErrorBanner('Unable to record vote right now.');
      }
    },
    [userVotes]
  );

  const handlePlayMessageAudio = useCallback(
    async (msg: RadioBroadcastMessage) => {
      if (!msg.audioBase64) return;
      if (!isAudioActive && collective) {
        const st = collective.stations[activeStationId];
        await synthEngine.start(activeStationId, st.currentPatch, st.trackStartedAt);
        setIsAudioActive(true);
      }
      synthEngine.enqueueVoiceWav(
        msg.audioBase64,
        () => setIsSpeaking(true),
        () => setIsSpeaking(false)
      );
    },
    [isAudioActive, collective, activeStationId]
  );

  const handlePreviewPatch = useCallback(
    (stationId: StationGenre, patch: SynthPatch) => {
      if (stationId === activeStationRef.current) {
        synthEngine.setStationPatch(stationId, patch);
      }
    },
    []
  );

  const handleUpdatePatch = useCallback(
    (stationId: StationGenre, partial: Partial<SynthPatch>) => {
      setCollective((prev) => {
        if (!prev) return prev;
        const st = prev.stations[stationId];
        const updatedPatch: SynthPatch = {
          ...st.currentPatch,
          ...partial,
          steps: partial.steps
            ? { ...st.currentPatch.steps, ...partial.steps }
            : st.currentPatch.steps,
          automation: partial.automation
            ? { ...(st.currentPatch.automation || {}), ...partial.automation }
            : st.currentPatch.automation,
          spatial: partial.spatial
            ? { ...(st.currentPatch.spatial || {}), ...partial.spatial }
            : st.currentPatch.spatial,
          lfoMatrix: partial.lfoMatrix
            ? { ...(st.currentPatch.lfoMatrix || {}), ...partial.lfoMatrix }
            : st.currentPatch.lfoMatrix,
          wavetableIndex:
            typeof partial.wavetableIndex === 'number'
              ? partial.wavetableIndex
              : st.currentPatch.wavetableIndex,
        };
        if (stationId === activeStationRef.current) {
          synthEngine.setStationPatch(stationId, updatedPatch);
        }
        return {
          ...prev,
          stations: {
            ...prev.stations,
            [stationId]: {
              ...st,
              currentPatch: updatedPatch,
            },
          },
        };
      });

      // Debounce patch sync to broadcast server
      if (patchTimerRef.current !== null) {
        window.clearTimeout(patchTimerRef.current);
      }
      patchTimerRef.current = window.setTimeout(() => {
        void fetch(`/api/stations/${stationId}/patch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(partial),
        });
      }, 120);
    },
    []
  );

  // Sync incoming Web MIDI hardware CC knobs to active station synth patch
  useEffect(() => {
    return synthEngine.subscribeMidiModulation((target, normVal) => {
      const stId = activeStationRef.current;
      if (target === 'filterCutoff') {
        handleUpdatePatch(stId, {
          filterCutoff: Math.round(240 + Math.pow(normVal, 1.8) * 6260),
        });
      } else if (target === 'filterResonance') {
        handleUpdatePatch(stId, {
          filterResonance: Number((0.5 + normVal * 11.5).toFixed(1)),
        });
      } else if (target === 'wavetableIndex') {
        handleUpdatePatch(stId, {
          wavetableIndex: Number(normVal.toFixed(2)),
        });
      } else if (target === 'lfoDepth') {
        handleUpdatePatch(stId, {
          lfoDepth: Math.round(normVal * 1600),
        });
      } else if (target === 'drive') {
        handleUpdatePatch(stId, {
          drive: Number((normVal * 0.85).toFixed(2)),
        });
      }
    });
  }, [handleUpdatePatch]);

  const handleToggleRecord = useCallback(async () => {
    if (isRecording) {
      await synthEngine.stopRecordingAndDownload(
        `aetheris-${activeStationId}-${Date.now()}.webm`
      );
      setIsRecording(false);
    } else {
      const ok = synthEngine.startRecording();
      if (!ok) {
        setErrorBanner(
          'Start station audio first or use a browser supporting MediaRecorder.'
        );
        return;
      }
      setIsRecording(true);
    }
  }, [isRecording, activeStationId]);

  const handleMasterVolumeChange = useCallback((volume: number) => {
    setMasterVolume(volume);
    synthEngine.setMasterVolume(volume);
  }, []);

  const handleAuditionHistoricalPatch = useCallback(
    async (entry: EvolutionLogEntry) => {
      if (!entry.patchSnapshot || !collective) return;
      synthEngine.stopVoice();
      setIsSpeaking(false);
      if (!isAudioActiveRef.current) {
        await synthEngine.start(
          entry.stationId,
          entry.patchSnapshot,
          Date.now()
        );
        setIsAudioActive(true);
      } else {
        synthEngine.crossfadeToPatch(entry.stationId, entry.patchSnapshot, 1.4);
      }
      setAuditioningEntry({
        cycleNumber: entry.cycleNumber,
        stationId: entry.stationId,
        patchTitle: entry.patchSnapshot.title || entry.newPatchTitle,
      });
    },
    [collective]
  );

  const handleStopAudition = useCallback(() => {
    setAuditioningEntry(null);
    if (!collective) return;
    const liveStation = collective.stations[activeStationRef.current];
    if (isAudioActiveRef.current) {
      synthEngine.crossfadeToPatch(
        activeStationRef.current,
        liveStation.currentPatch,
        1.2
      );
    } else {
      synthEngine.setStationPatch(
        activeStationRef.current,
        liveStation.currentPatch
      );
    }
  }, [collective]);

  const handleChangeStemMixer = useCallback((next: StemMixerState) => {
    setStemMixer(next);
    synthEngine.setStemMixer(next);
  }, []);

  const handleChangePerfFx = useCallback(
    (partial: Partial<PerformanceFxState>) => {
      setPerfFx((prev) => {
        const next = { ...prev, ...partial };
        synthEngine.setPerformanceFx(partial);
        return next;
      });
    },
    []
  );

  const handleToggleWavRecord = useCallback(() => {
    if (isWavRecording) {
      synthEngine.stopWavRecordingAndDownload(
        `aetheris-${activeStationId}-${Date.now()}.wav`
      );
      setIsWavRecording(false);
    } else {
      const ok = synthEngine.startWavRecording();
      if (!ok) {
        setErrorBanner('Start station audio first to capture a lossless WAV stem.');
        return;
      }
      setIsWavRecording(true);
    }
  }, [isWavRecording, activeStationId]);

  const handleBroadcastMorph = useCallback(
    (patch: SynthPatch, morphLabel: string) => {
      const now = Date.now();
      if (now - lastB2bSentRef.current < 90) return;
      lastB2bSentRef.current = now;
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'b2b:morph_preview',
            stationId: activeStationRef.current,
            patch,
            morphLabel,
            senderName: user?.displayName || 'Studio Producer',
          })
        );
      }
    },
    [user]
  );

  const handleSendReaction = useCallback(
    (kind: ReactionKind) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'listener:reaction',
            stationId: activeStationRef.current,
            kind,
            senderName: user?.displayName?.split(' ')[0] || 'Listener',
            regionId: listenerRegionRef.current,
          })
        );
      }
    },
    [user]
  );

  const handleUpdateAutoDj = useCallback((partial: Partial<AutoDjConfig>) => {
    setCollective((prev) =>
      prev
        ? {
            ...prev,
            autoDj: {
              ...(prev.autoDj ?? {
                enabled: true,
                intervalBars: 8,
                mode: 'mood_morph',
                lastTransitionAt: null,
              }),
              ...partial,
            },
          }
        : prev
    );
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'autodj:toggle',
          config: partial,
        })
      );
    } else {
      void fetch('/api/dj/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(partial),
      });
    }
  }, []);

  const handleProduceNextTrack = useCallback(
    async (stationId?: StationGenre, prompt?: string) => {
      setErrorBanner(null);
      const res = await fetch('/api/dj/produce-next', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stationId, prompt }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setErrorBanner(
          body.error || `AI DJ track production failed (${res.status}).`
        );
      } else {
        const data = await res.json().catch(() => null);
        if (data?.autoDj || data?.djQueue) {
          setCollective((prev) =>
            prev
              ? {
                  ...prev,
                  autoDj: data.autoDj ?? prev.autoDj,
                  djQueue: data.djQueue ?? prev.djQueue,
                }
              : prev
          );
        }
      }
    },
    []
  );

  const handleEnqueueDjTrack = useCallback(
    async (stationId: StationGenre, title?: string, prompt?: string) => {
      const res = await fetch('/api/dj/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stationId,
          title,
          prompt,
          requestedBy: user?.displayName?.split(' ')[0] || 'Producer Deck',
        }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.djQueue) {
          setCollective((prev) =>
            prev ? { ...prev, djQueue: data.djQueue } : prev
          );
        }
      }
    },
    [user]
  );

  const handleRemoveQueueItem = useCallback(async (id: string) => {
    const res = await fetch(`/api/dj/queue/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.djQueue) {
        setCollective((prev) =>
          prev ? { ...prev, djQueue: data.djQueue } : prev
        );
      }
    }
  }, []);

  const handleToggleMoodCanvas = useCallback(() => {
    setShowMoodCanvas((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('aetheris_mood_canvas_v1', String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const handleChangeVisualizerMode = useCallback((mode: VisualizerMode) => {
    setVisualizerMode(mode);
    try {
      window.localStorage.setItem('aetheris_visualizer_mode_v1', mode);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    const stationOrder: StationGenre[] = [
      'witchhouse',
      'wave',
      'future_garage',
      'progressive_trance',
    ];
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'BUTTON' ||
        tag === 'A' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        void handleToggleAudio();
        return;
      }
      if (e.key >= '1' && e.key <= '4') {
        const nextStation = stationOrder[Number(e.key) - 1];
        if (nextStation) {
          handleSelectStation(nextStation);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleAudio, handleSelectStation]);

  const activeError = errorBanner || cloudError;

  return (
    <div className="relative min-h-screen bg-[#0A0C0F] text-[#F1F3F5] flex flex-col">
      {showMoodCanvas && (
        <MoodReactiveBackgroundCanvas
          regionalMood={collective?.regionalMood ?? null}
          activeStationId={activeStationId}
          listenerRegion={listenerRegion}
          isAudioActive={isAudioActive}
        />
      )}

      <div className="relative z-10 flex min-h-screen flex-col">
        <a
          href="#main-content"
          className="sr-only z-50 rounded bg-amber-400 px-4 py-2 font-semibold text-[#15110A] focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300"
        >
          Skip to main content
        </a>
        <TopBar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          isAudioActive={isAudioActive}
          onToggleAudio={handleToggleAudio}
          masterVolume={masterVolume}
          onMasterVolumeChange={handleMasterVolumeChange}
          showMoodCanvas={showMoodCanvas}
          onToggleMoodCanvas={handleToggleMoodCanvas}
          visualizerMode={visualizerMode}
          onChangeVisualizerMode={handleChangeVisualizerMode}
          authUser={user}
          profileName={listenerProfile?.displayName}
          authBusy={authBusy}
          onSignIn={() => void signIn()}
          onSignOut={() => void signOutUser()}
          onOpenAiDjModal={() => setShowAiDjModal(true)}
          onOpenMidiModal={() => setShowMidiModal(true)}
          aiDjActive={collective?.autoDj?.enabled ?? true}
        />

        <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-[1440px] flex-1 px-3.5 py-4 sm:px-6 sm:py-6 focus-visible:ring-2 focus-visible:ring-amber-500/50 focus-visible:outline-none">
        {auditioningEntry && (
          <div
            role="status"
            className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-500/45 bg-amber-500/12 px-4 py-2.5 text-xs text-amber-100 backdrop-blur-[2px]"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-semibold text-amber-400">
                History Audition
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Playing archival Cycle #{auditioningEntry.cycleNumber} (
                {auditioningEntry.stationId.replace('_', ' ')} —{' '}
                {auditioningEntry.patchTitle})
              </span>
            </div>
            <button
              type="button"
              onClick={handleStopAudition}
              className="rounded border border-amber-400/50 bg-[#0B0D11]/90 px-3 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20 whitespace-nowrap shrink-0"
            >
              Return to Live Broadcast
            </button>
          </div>
        )}

        {activeError && (
          <div
            role="alert"
            className="mb-5 flex items-start justify-between gap-3 rounded-md border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200"
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
              <span className="min-w-0 break-words leading-relaxed">{activeError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setErrorBanner(null);
                clearCloudError();
              }}
              aria-label="Dismiss error"
              className="shrink-0 rounded p-1 text-red-300 hover:bg-red-500/20"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {activeTab === 'profile' ? (
          <ListenerProfileView
            authReady={authReady}
            authBusy={authBusy}
            user={user}
            profile={listenerProfile}
            onSignIn={() => void signIn()}
            onSave={handleSaveListenerProfile}
            onTuneStation={handleSelectStation}
          />
        ) : loading || !collective ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <div
                  key={i}
                  className="h-20 rounded-lg border border-white/8 bg-[#111419]/88 backdrop-blur-[2px]"
                />
              ))}
            </div>
            <div className="h-96 rounded-lg border border-white/8 bg-[#111419]/88 backdrop-blur-[2px]" />
          </div>
        ) : activeTab === 'broadcast' ? (
          <LiveBroadcastView
            collective={collective}
            activeStationId={activeStationId}
            onSelectStation={handleSelectStation}
            isAudioActive={isAudioActive}
            onStartAudio={handleStartAudio}
            currentStep={currentStep}
            currentBar={currentBar}
            isSpeaking={isSpeaking}
            isRecording={isRecording}
            onToggleRecord={handleToggleRecord}
            onTriggerEvolution={handleTriggerEvolution}
            onRunConsensusCycle={handleRunConsensusCycle}
            onSendListenerChat={handleSendListenerChat}
            onPlayMessageAudio={handlePlayMessageAudio}
            onOpenSynthStudio={() => setActiveTab('synth')}
            userVotes={userVotes}
            onVote={handleVote}
            b2bNotice={b2bNotice}
            onSendReaction={handleSendReaction}
            onUpdateAutoDj={handleUpdateAutoDj}
            streamTelemetry={streamTelemetry}
            onStopLocalSynth={handleStopLocalSynth}
            masterVolume={masterVolume}
            onOpenCollective={() => setActiveTab('collective')}
            visualizerMode={visualizerMode}
            onChangeVisualizerMode={handleChangeVisualizerMode}
            onOpenAiDjModal={() => setShowAiDjModal(true)}
            onOpenProductionModal={() => setShowProductionModal(true)}
          />
        ) : activeTab === 'synth' ? (
          <SynthStudioView
            station={collective.stations[activeStationId]}
            stations={collective.stations}
            evolutionLog={collective.evolutionLog}
            activeStationId={activeStationId}
            onSelectStation={handleSelectStation}
            isAudioActive={isAudioActive}
            onStartAudio={handleStartAudio}
            currentStep={currentStep}
            currentBar={currentBar}
            stemMixer={stemMixer}
            onChangeStemMixer={handleChangeStemMixer}
            perfFx={perfFx}
            onChangePerfFx={handleChangePerfFx}
            isWavRecording={isWavRecording}
            onToggleWavRecord={handleToggleWavRecord}
            b2bSyncEnabled={b2bSyncEnabled}
            onToggleB2bSync={() => setB2bSyncEnabled((p) => !p)}
            b2bNotice={b2bNotice}
            onBroadcastMorph={handleBroadcastMorph}
            onPreviewPatch={handlePreviewPatch}
            onUpdatePatch={handleUpdatePatch}
            onTriggerEvolution={handleTriggerEvolution}
            onRunConsensusCycle={handleRunConsensusCycle}
            onOpenMidiModal={() => setShowMidiModal(true)}
            onOpenProductionModal={() => setShowProductionModal(true)}
          />
        ) : activeTab === 'collective' ? (
          <CollectiveView
            totalModels={collective.totalModels}
            activeTaskForceIds={collective.activeTaskForceIds}
            regionalMood={collective.regionalMood}
            stations={collective.stations}
            activeStationId={activeStationId}
            wsHealth={wsHealth}
            listenerRegion={listenerRegion}
            onChangeListenerRegion={handleChangeListenerRegion}
            userVotes={userVotes}
            onVoteTrack={(stationId, trackId, vote) =>
              handleVote(stationId, 'track', trackId, vote)
            }
            swarmArchitecture={collective.swarmArchitecture}
          />
        ) : (
          <SuperintendentView
            collective={collective}
            onTriggerEvolution={handleTriggerEvolution}
            onRunConsensusCycle={handleRunConsensusCycle}
            isAudioActive={isAudioActive}
            auditioningCycle={auditioningEntry?.cycleNumber ?? null}
            onAuditionEntry={handleAuditionHistoricalPatch}
            onStopAudition={handleStopAudition}
          />
        )}
      </main>

      <footer className="border-t border-white/8 bg-[#0A0C0F]/70 py-4 backdrop-blur-[2px]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-6 text-xs text-[#6E7781]">
          <span>Aetheris Hybrid Radio Network · WitchHouse, Wave, Future Garage & Progressive Trance</span>
          <span>512 Collaborative Models · Live Web Audio Synthesis</span>
        </div>
      </footer>
      </div>

      {collective && (
        <>
          <AiDjConsoleModal
            isOpen={showAiDjModal}
            onClose={() => setShowAiDjModal(false)}
            autoDj={
              collective.autoDj ?? {
                enabled: true,
                intervalBars: 8,
                mode: 'mood_morph',
                lastTransitionAt: null,
              }
            }
            djQueue={collective.djQueue ?? []}
            activeStationId={activeStationId}
            stations={collective.stations}
            onUpdateAutoDj={handleUpdateAutoDj}
            onProduceNextTrack={handleProduceNextTrack}
            onEnqueueDjTrack={handleEnqueueDjTrack}
            onRemoveQueueItem={handleRemoveQueueItem}
          />

          <MidiControllerModal
            isOpen={showMidiModal}
            onClose={() => setShowMidiModal(false)}
            stationName={collective.stations[activeStationId].name}
            patchTitle={collective.stations[activeStationId].currentPatch.title}
          />

          <ProductionBreakdownModal
            isOpen={showProductionModal}
            onClose={() => setShowProductionModal(false)}
            station={collective.stations[activeStationId]}
            latestEntry={collective.evolutionLog.find(
              (e) => e.stationId === activeStationId
            )}
            onTriggerProduction={() =>
              handleRunConsensusCycle(activeStationId, undefined, 0.78)
            }
          />
        </>
      )}
    </div>
  );
}
