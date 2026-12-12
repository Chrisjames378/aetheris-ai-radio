import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileAudio, Play, Radio, Square } from 'lucide-react';
import {
  StationGenre,
  StationState,
  StationStreamTelemetry,
} from '../types/radio';
import { getStreamReconnectDelayMs } from '../audio/streamRecovery';

type StreamFormatOption = 'mp3' | 'ogg' | 'wav';

interface LiveStreamEndpointPanelProps {
  activeStationId: StationGenre;
  stations: Record<StationGenre, StationState>;
  streamTelemetry: Record<StationGenre, StationStreamTelemetry> | null;
  isLocalSynthActive: boolean;
  onStopLocalSynth: () => void;
  masterVolume: number;
  onSelectStation: (stationId: StationGenre) => void;
  onStreamStateChange?: (isPlaying: boolean, analyser: AnalyserNode | null) => void;
}

const STATION_ORDER: StationGenre[] = [
  'witchhouse',
  'wave',
  'future_garage',
  'progressive_trance',
];

const FORMAT_OPTIONS: { id: StreamFormatOption; label: string }[] = [
  { id: 'mp3', label: 'MP3 192k' },
  { id: 'ogg', label: 'Opus 128k' },
  { id: 'wav', label: 'WAV 44.1k' },
];

function formatDuration(totalSec: number): string {
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function dbToMeterPct(db: number): number {
  return Math.max(2, Math.min(100, Math.round(((db + 54) / 54) * 100)));
}

export function LiveStreamEndpointPanel({
  activeStationId,
  stations,
  streamTelemetry,
  isLocalSynthActive,
  onStopLocalSynth,
  masterVolume,
  onSelectStation,
  onStreamStateChange,
}: LiveStreamEndpointPanelProps) {
  const [format, setFormat] = useState<StreamFormatOption>('mp3');
  const [isStreamPlaying, setIsStreamPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const streamIntentRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const stableTimerRef = useRef<number | null>(null);
  const reconnectingRef = useRef(false);
  const onStreamStateChangeRef = useRef(onStreamStateChange);
  onStreamStateChangeRef.current = onStreamStateChange;

  const origin =
    typeof window !== 'undefined' ? window.location.origin : '';
  // Vercel serves the static UI, but its catch-all function cannot host the
  // persistent FFmpeg-backed radio stream. Point this panel at the dedicated
  // Node server when the frontend and stream server are deployed separately.
  const configuredStreamBase =
    import.meta.env.VITE_RADIO_STREAM_BASE_URL?.trim() ||
    import.meta.env.VITE_RADIO_API_BASE_URL?.trim();
  const streamBaseUrl = (configuredStreamBase || origin).replace(/\/+$/, '');
  const activeStreamPath = `/api/stream/${activeStationId}.${format}`;
  const activeStreamUrl = `${streamBaseUrl}${activeStreamPath}`;
  const activeStation = stations[activeStationId];
  const activeTelemetry = streamTelemetry?.[activeStationId];
  const streamUnavailableMessage = !configuredStreamBase && typeof window !== 'undefined' && window.location.hostname.endsWith('.vercel.app')
    ? 'Live streaming is not available from the Vercel serverless endpoint. Deploy the persistent Node radio server and set VITE_RADIO_STREAM_BASE_URL to its HTTPS origin, then redeploy this frontend.'
    : 'Live radio endpoint interrupted. Check that the radio server is online, then reconnect.';

  const clearRecoveryTimers = () => {
    if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
    if (stableTimerRef.current !== null) window.clearTimeout(stableTimerRef.current);
    reconnectTimerRef.current = null;
    stableTimerRef.current = null;
    reconnectingRef.current = false;
  };

  const scheduleReconnect = (el: HTMLAudioElement) => {
    if (!streamIntentRef.current || reconnectTimerRef.current !== null) return;
    const nextAttempt = reconnectAttemptRef.current + 1;
    const delayMs = getStreamReconnectDelayMs(nextAttempt);
    if (delayMs === null) {
      streamIntentRef.current = false;
      setIsBuffering(false);
      setIsStreamPlaying(false);
      onStreamStateChangeRef.current?.(false, null);
      setStreamError(`${streamUnavailableMessage} Automatic recovery stopped after ${reconnectAttemptRef.current} attempts.`);
      return;
    }
    reconnectAttemptRef.current = nextAttempt;
    reconnectingRef.current = true;
    setIsBuffering(true);
    setStreamError(`Stream interrupted. Reconnecting (${nextAttempt}/5)…`);
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (!streamIntentRef.current) return;
      el.src = `${streamBaseUrl}${activeStreamPath}?ts=${Date.now()}&reconnect=${nextAttempt}`;
      el.load();
      void el.play().catch(() => scheduleReconnect(el));
    }, delayMs);
  };

  // Keep HTML5 <audio> volume synced with global master volume
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = Math.max(0, Math.min(1, masterVolume));
    }
  }, [masterVolume]);

  // Stop HTTP stream playback if user starts the client Web Audio Synth
  useEffect(() => {
    if (isLocalSynthActive && isStreamPlaying) {
      streamIntentRef.current = false;
      clearRecoveryTimers();
      const el = audioRef.current;
      if (el) {
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
      setIsStreamPlaying(false);
      setIsBuffering(false);
      onStreamStateChange?.(false, null);
    }
  }, [isLocalSynthActive, isStreamPlaying, onStreamStateChange]);

  // Reload live endpoint if station or codec format changes while playing
  useEffect(() => {
    const el = audioRef.current;
    if (!el || !isStreamPlaying) return;

    streamIntentRef.current = true;
    setStreamError(null);
    setIsBuffering(true);
    el.src = `${streamBaseUrl}${activeStreamPath}?ts=${Date.now()}`;
    el.volume = Math.max(0, Math.min(1, masterVolume));
    void el.play().catch((err) => {
      if (!streamIntentRef.current) return;
      if (!reconnectingRef.current) {
        setStreamError(err instanceof Error ? err.message : 'Unable to start live stream endpoint.');
      }
      scheduleReconnect(el);
    });
    return () => {
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
      reconnectingRef.current = false;
    };
  }, [activeStationId, activeStreamPath, isStreamPlaying, streamBaseUrl]);

  // Cleanup on unmount only
  useEffect(() => {
    const el = audioRef.current;
    return () => {
      streamIntentRef.current = false;
      clearRecoveryTimers();
      onStreamStateChangeRef.current?.(false, null);
      if (el) {
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
      if (audioCtxRef.current) {
        void audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
        analyserRef.current = null;
        mediaSourceRef.current = null;
      }
    };
  }, []);

  const ensureAnalyserConnected = async (el: HTMLAudioElement) => {
    if (!audioCtxRef.current) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.78;
      const src = ctx.createMediaElementSource(el);
      src.connect(analyser);
      analyser.connect(ctx.destination);
      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      mediaSourceRef.current = src;
    }
    if (audioCtxRef.current.state === 'suspended') {
      await audioCtxRef.current.resume();
    }
    return analyserRef.current;
  };

  const handleToggleStream = async () => {
    const el = audioRef.current;
    if (!el) return;

    if (isStreamPlaying) {
      streamIntentRef.current = false;
      clearRecoveryTimers();
      el.pause();
      el.removeAttribute('src');
      el.load();
      setIsStreamPlaying(false);
      setIsBuffering(false);
      onStreamStateChange?.(false, null);
      return;
    }

    if (isLocalSynthActive) {
      onStopLocalSynth();
    }

    streamIntentRef.current = true;
    reconnectAttemptRef.current = 0;
    clearRecoveryTimers();
    setStreamError(null);
    setIsBuffering(true);
    try {
      const analyser = await ensureAnalyserConnected(el);
      onStreamStateChange?.(true, analyser);
    } catch {
      onStreamStateChange?.(true, null);
    }
    setIsStreamPlaying(true);
  };

  const handleCopyUrl = async (stationId: StationGenre, fmt: StreamFormatOption) => {
    const url = `${streamBaseUrl}/api/stream/${stationId}.${fmt}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(`${stationId}:${fmt}`);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === `${stationId}:${fmt}` ? null : prev));
      }, 1800);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <section
      aria-label="Live Server Audio Streaming Pipeline"
      className="rounded-lg border border-white/8 bg-[#111419]/88 p-5 backdrop-blur-[2px]"
    >
      {/* Hidden audio element streaming continuous server audio */}
      <audio
        ref={audioRef}
        preload="none"
        crossOrigin="anonymous"
        onPlaying={() => {
          reconnectingRef.current = false;
          if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
          setIsBuffering(false);
          setStreamError(null);
          if (stableTimerRef.current !== null) window.clearTimeout(stableTimerRef.current);
          stableTimerRef.current = window.setTimeout(() => {
            reconnectAttemptRef.current = 0;
            stableTimerRef.current = null;
          }, 30_000);
        }}
        onWaiting={() => {
          if (isStreamPlaying) setIsBuffering(true);
        }}
        onError={() => { if (audioRef.current) scheduleReconnect(audioRef.current); }}
        onStalled={() => { if (audioRef.current) scheduleReconnect(audioRef.current); }}
      />

      {/* Header & Direct Stream Controls */}
      <div className="flex flex-col gap-4 border-b border-white/8 pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#8B949E]">
            <Radio className="h-3.5 w-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
            <span className="font-medium text-[#F1F3F5]">
              Continuous Live Radio Endpoint
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {activeTelemetry
                ? `${(activeTelemetry.sampleRate / 1000).toFixed(1)} kHz Stereo`
                : '44.1 kHz Stereo'}
            </span>
            {activeTelemetry?.voiceActive && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-400">Host Voice Mixed Live</span>
              </>
            )}
            {activeTelemetry?.crossfading && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-cyan-400">Deck Crossfade Active</span>
              </>
            )}
          </div>
          <p className="mt-1 truncate font-mono text-xs text-[#9CA3AF]">
            {activeStreamUrl}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div
            role="group"
            aria-label="Stream codec format"
            className="flex items-center gap-1 rounded-md border border-white/10 bg-[#0B0D11] p-1"
          >
            {FORMAT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFormat(opt.id)}
                className={`rounded px-2.5 py-1.5 text-xs font-mono transition-colors whitespace-nowrap ${
                  format === opt.id
                    ? 'bg-[#1D222B] text-[#F1F3F5]'
                    : 'text-[#8B949E] hover:text-[#F1F3F5]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void handleToggleStream()}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
              isStreamPlaying
                ? 'border border-emerald-500/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                : 'bg-emerald-500 text-[#07110C] hover:bg-emerald-400'
            }`}
          >
            {isStreamPlaying ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>
                  {isBuffering
                    ? 'Connecting Stream...'
                    : `Stop ${activeStation.name} Stream`}
                </span>
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>Listen to Live Endpoint</span>
              </>
            )}
          </button>

          <a
            href={`${streamBaseUrl}/api/stream/${activeStationId}/playlist.m3u?format=${format}`}
            download={`aetheris-${activeStationId}.m3u`}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/14 bg-[#171B22] px-3.5 py-2 text-xs font-medium text-[#D1D5DB] hover:bg-[#1E242E] transition-colors whitespace-nowrap shrink-0"
          >
            <FileAudio className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            <span>Download .m3u</span>
          </a>
        </div>
      </div>

      {streamError && (
        <p role="alert" className="mt-3 text-xs text-red-300">
          {streamError}
        </p>
      )}

      {/* 4-Station Continuous Pipeline Matrix */}
      <div className="mt-4 grid grid-cols-1 divide-y divide-white/8 sm:grid-cols-2 sm:divide-y-0 sm:gap-x-6 sm:gap-y-4 lg:grid-cols-4 lg:divide-x lg:gap-0">
        {STATION_ORDER.map((id, idx) => {
          const st = stations[id];
          const tel = streamTelemetry?.[id];
          const isSelected = id === activeStationId;
          const meterPct = tel ? dbToMeterPct(tel.rmsDb) : 12;
          const copied = copiedId === `${id}:${format}`;

          return (
            <div
              key={id}
              className={`py-3 sm:py-0 ${idx > 0 ? 'lg:pl-5' : ''} ${idx < 3 ? 'lg:pr-5' : ''}`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectStation(id)}
                  className={`truncate text-left font-display text-sm font-semibold transition-colors ${
                    isSelected
                      ? 'text-amber-400'
                      : 'text-[#F1F3F5] hover:text-amber-300'
                  }`}
                >
                  {st.name}
                </button>
                <span className="font-mono text-[11px] text-[#8B949E] tabular-nums shrink-0">
                  {st.frequency}
                </span>
              </div>

              <div className="mt-0.5 truncate text-xs text-[#9CA3AF]">
                {tel?.patchTitle || st.currentPatch.title}
              </div>

              {/* Real Server RMS Output Meter */}
              <div className="mt-2.5 flex items-center gap-2">
                <div
                  className="h-1.5 flex-1 overflow-hidden rounded-sm bg-[#0B0D11]"
                  aria-label={`${st.name} server RMS level`}
                >
                  <div
                    className={`h-full transition-all duration-300 ${
                      tel && tel.rmsDb > -6 ? 'bg-amber-400' : 'bg-emerald-400'
                    }`}
                    style={{ width: `${meterPct}%` }}
                  />
                </div>
                <span className="w-14 text-right font-mono text-[10px] text-[#8B949E] tabular-nums shrink-0">
                  {tel ? `${tel.rmsDb.toFixed(1)} dB` : '-- dB'}
                </span>
              </div>

              <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-[#6E7781] tabular-nums">
                <span>
                  {st.currentPatch.bpm} BPM · {tel ? `B${tel.bar + 1}:${String(tel.step + 1).padStart(2, '0')}` : 'Live'}
                </span>
                <span>
                  {tel ? formatDuration(tel.totalSecondsRendered) : '00:00:00'}
                </span>
              </div>

              <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px]">
                <span className="font-mono text-[#8B949E] tabular-nums">
                  {tel ? `${tel.activeHttpListeners} tuned in` : '0 tuned in'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyUrl(id, format)}
                  className="inline-flex items-center gap-1 text-[#9CA3AF] hover:text-[#F1F3F5] transition-colors whitespace-nowrap"
                >
                  {copied ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                      <span className="text-emerald-300">Copied URL</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>Copy .{format}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
