import { FormEvent, useEffect, useState } from 'react';
import { Disc3, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import {
  AiDjQueueItem,
  AiDjTransitionStyle,
  AutoDjConfig,
  AutoDjMode,
  StationGenre,
  StationState,
} from '../types/radio';

interface AiDjConsoleModalProps {
  isOpen: boolean;
  onClose: () => void;
  autoDj: AutoDjConfig;
  djQueue: AiDjQueueItem[];
  activeStationId: StationGenre;
  stations: Record<StationGenre, StationState>;
  onUpdateAutoDj: (partial: Partial<AutoDjConfig>) => void;
  onProduceNextTrack: (stationId?: StationGenre, prompt?: string) => Promise<void>;
  onEnqueueDjTrack: (
    stationId: StationGenre,
    title?: string,
    prompt?: string
  ) => Promise<void>;
  onRemoveQueueItem: (id: string) => Promise<void>;
}

const STATION_IDS: StationGenre[] = [
  'witchhouse',
  'wave',
  'future_garage',
  'progressive_trance',
];

export function AiDjConsoleModal({
  isOpen,
  onClose,
  autoDj,
  djQueue,
  activeStationId,
  stations,
  onUpdateAutoDj,
  onProduceNextTrack,
  onEnqueueDjTrack,
  onRemoveQueueItem,
}: AiDjConsoleModalProps) {
  const [targetStation, setTargetStation] = useState<StationGenre>(activeStationId);
  const [customTitle, setCustomTitle] = useState('');
  const [customPrompt, setCustomPrompt] = useState('');
  const [isProducing, setIsProducing] = useState(false);
  const [isQueuing, setIsQueuing] = useState(false);

  useEffect(() => {
    setTargetStation(activeStationId);
  }, [activeStationId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleProduceNow = async () => {
    setIsProducing(true);
    try {
      await onProduceNextTrack(targetStation, customPrompt.trim() || undefined);
    } finally {
      setIsProducing(false);
    }
  };

  const handleAddQueue = async (e: FormEvent) => {
    e.preventDefault();
    if (!customPrompt.trim() && !customTitle.trim()) return;
    setIsQueuing(true);
    try {
      await onEnqueueDjTrack(
        targetStation,
        customTitle.trim() || undefined,
        customPrompt.trim() || undefined
      );
      setCustomTitle('');
      setCustomPrompt('');
    } finally {
      setIsQueuing(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Autonomous AI DJ Console"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-lg border border-white/14 bg-[#0F1318] p-5 sm:p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-white/8 pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-400">
              <Disc3
                className={`h-4 w-4 ${autoDj.enabled ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Autonomous AI DJ Deck & Production Desk</span>
            </div>
            <h2 className="mt-1 font-display text-lg font-semibold text-[#F1F3F5]">
              {autoDj.activeDjPersona || 'DJ Vesper'} · Model {autoDj.activeDjModelId || 'H-001'}
            </h2>
            <p className="mt-0.5 text-xs text-[#8B949E]">
              {autoDj.lastDjAction || 'Coordinating multi-model track creation, harmonic blends, and live radio transitions.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close AI DJ Console"
            className="rounded p-1.5 text-[#8B949E] hover:bg-white/10 hover:text-[#F1F3F5]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Live Crowd Reaction & Swarm Policy Feedback Strip */}
        {(autoDj.reactionInfluence || autoDj.swarmAdaptiveFocus) && (
          <div className="grid grid-cols-1 gap-2.5 rounded-md border border-white/8 bg-[#0B0D11] px-3.5 py-2.5 text-xs sm:grid-cols-2">
            <div>
              <span className="font-mono text-[10px] uppercase tracking-wider text-amber-400">
                Crowd Reaction Pulse
              </span>
              <p className="mt-0.5 font-mono text-[11px] text-[#D1D5DB] truncate">
                {autoDj.reactionInfluence || 'Balanced nocturnal flow'}
              </p>
            </div>
            <div>
              <span className="font-mono text-[10px] uppercase tracking-wider text-cyan-300">
                Swarm Adaptive Steering
              </span>
              <p className="mt-0.5 text-[11px] text-[#D1D5DB] truncate">
                {autoDj.swarmAdaptiveFocus || 'Harmonic blend & 3D stereo balance'}
              </p>
            </div>
          </div>
        )}

        {/* Core DJ Controls */}
        <div className="grid grid-cols-1 gap-3 rounded-md border border-white/8 bg-[#0B0D11] p-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <span className="block text-[11px] font-medium text-[#8B949E]">
              AI DJ Deck State
            </span>
            <button
              type="button"
              aria-pressed={autoDj.enabled}
              onClick={() => onUpdateAutoDj({ enabled: !autoDj.enabled })}
              className={`mt-1.5 w-full rounded px-3 py-1.5 text-xs font-semibold transition-colors ${
                autoDj.enabled
                  ? 'bg-amber-500 text-[#0A0C0F] hover:bg-amber-400'
                  : 'border border-white/14 bg-[#171B22] text-[#D1D5DB]'
              }`}
            >
              {autoDj.enabled ? 'AI DJ Active (On Air)' : 'AI DJ Paused'}
            </button>
          </div>

          <div>
            <span className="block text-[11px] font-medium text-[#8B949E]">
              Autonomous Track Creation
            </span>
            <button
              type="button"
              aria-pressed={autoDj.autoProduceTracks !== false}
              onClick={() =>
                onUpdateAutoDj({
                  autoProduceTracks: autoDj.autoProduceTracks === false,
                })
              }
              className={`mt-1.5 w-full rounded border px-3 py-1.5 text-xs font-medium transition-colors ${
                autoDj.autoProduceTracks !== false
                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/12 bg-[#171B22] text-[#8B949E]'
              }`}
            >
              {autoDj.autoProduceTracks !== false
                ? 'Auto-Produce Enabled'
                : 'Manual Trigger Only'}
            </button>
          </div>

          <div>
            <label
              htmlFor="dj-transition-style"
              className="block text-[11px] font-medium text-[#8B949E]"
            >
              Mix Transition Style
            </label>
            <select
              id="dj-transition-style"
              value={autoDj.transitionStyle || 'harmonic_blend'}
              onChange={(e) =>
                onUpdateAutoDj({
                  transitionStyle: e.target.value as AiDjTransitionStyle,
                })
              }
              className="mt-1.5 w-full rounded border border-white/12 bg-[#14181F] px-2.5 py-1.5 text-xs text-[#F1F3F5] focus:border-amber-500 focus:outline-none"
            >
              <option value="harmonic_blend">Harmonic Blend</option>
              <option value="filter_sweep">Filter Sweep</option>
              <option value="echo_out">Echo Out</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="dj-cadence-bars"
              className="block text-[11px] font-medium text-[#8B949E]"
            >
              Deck Morph Cadence
            </label>
            <div className="mt-1.5 flex gap-1.5">
              <select
                id="dj-cadence-bars"
                value={autoDj.intervalBars}
                onChange={(e) =>
                  onUpdateAutoDj({
                    intervalBars: Number(e.target.value) as 4 | 8 | 16,
                  })
                }
                className="w-1/2 rounded border border-white/12 bg-[#14181F] px-2 py-1.5 font-mono text-xs text-[#F1F3F5] focus:border-amber-500 focus:outline-none"
              >
                <option value={4}>4 Bars</option>
                <option value={8}>8 Bars</option>
                <option value={16}>16 Bars</option>
              </select>
              <select
                aria-label="DJ drift mode"
                value={autoDj.mode}
                onChange={(e) =>
                  onUpdateAutoDj({ mode: e.target.value as AutoDjMode })
                }
                className="w-1/2 rounded border border-white/12 bg-[#14181F] px-2 py-1.5 text-xs text-[#F1F3F5] focus:border-amber-500 focus:outline-none"
              >
                <option value="mood_morph">Mood</option>
                <option value="harmonic_drift">Harmonic</option>
                <option value="station_cycle">Cycle</option>
              </select>
            </div>
          </div>
        </div>

        {/* Immediate Multi-Model DJ Production Trigger */}
        <div className="flex flex-col gap-3 rounded-md border border-amber-500/25 bg-amber-500/8 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="text-xs font-semibold text-amber-300">
              Live 6-Cluster DJ Track Production
            </div>
            <p className="mt-0.5 text-xs text-[#D1D5DB]">
              Tracks produced by AI DJs this session:{' '}
              <span className="font-mono font-semibold text-white tabular-nums">
                {autoDj.tracksProducedCount ?? 0}
              </span>
            </p>
          </div>
          <button
            type="button"
            disabled={isProducing}
            onClick={() => void handleProduceNow()}
            className="inline-flex items-center justify-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0A0C0F] hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isProducing ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {isProducing
                ? 'Producing Track…'
                : `Produce & Mix Next on ${stations[targetStation].genreLabel}`}
            </span>
          </button>
        </div>

        {/* Queue Upcoming AI DJ Setlist Item */}
        <form
          onSubmit={handleAddQueue}
          className="rounded-md border border-white/8 bg-[#0B0D11] p-4 space-y-3"
        >
          <div className="text-xs font-semibold text-[#F1F3F5]">
            Queue Track Concept for AI DJ Setlist
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            <select
              aria-label="Target station for DJ queue"
              value={targetStation}
              onChange={(e) => setTargetStation(e.target.value as StationGenre)}
              className="rounded border border-white/12 bg-[#14181F] px-2.5 py-2 text-xs text-[#F1F3F5] focus:border-amber-500 focus:outline-none"
            >
              {STATION_IDS.map((id) => (
                <option key={id} value={id}>
                  {stations[id].name} ({stations[id].genreLabel})
                </option>
              ))}
            </select>
            <input
              type="text"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              placeholder="Track title idea (optional)"
              className="rounded border border-white/12 bg-[#14181F] px-2.5 py-2 text-xs text-[#F1F3F5] placeholder:text-[#6E7781] focus:border-amber-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={isQueuing || (!customPrompt.trim() && !customTitle.trim())}
              className="inline-flex items-center justify-center gap-1.5 rounded border border-white/14 bg-[#171B22] px-3 py-2 text-xs font-medium text-[#F1F3F5] hover:border-amber-500/50 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
              <span>Add to DJ Queue</span>
            </button>
          </div>
          <input
            type="text"
            value={customPrompt}
            onChange={(e) => setCustomPrompt(e.target.value)}
            placeholder="Describe harmonic mood, wavetable sweep, or rhythm groove for the 512 models…"
            className="w-full rounded border border-white/12 bg-[#14181F] px-3 py-2 text-xs text-[#F1F3F5] placeholder:text-[#6E7781] focus:border-amber-500 focus:outline-none"
          />
        </form>

        {/* Rolling DJ Queue */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-[#F1F3F5]">
              Upcoming AI DJ Setlist Queue ({djQueue.length})
            </span>
            <span className="font-mono text-[11px] text-[#6E7781]">
              Auto-replenished across all 4 stations
            </span>
          </div>
          <div className="space-y-1.5">
            {djQueue.map((item, idx) => (
              <div
                key={item.id}
                className="flex items-start justify-between gap-3 rounded border border-white/8 bg-[#0B0D11] px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] text-amber-400">
                      #{idx + 1}
                    </span>
                    <span className="font-semibold text-[#F1F3F5]">{item.title}</span>
                    <span className="rounded border border-white/10 bg-[#14181F] px-1.5 py-0.5 font-mono text-[10px] text-[#9CA3AF]">
                      {stations[item.stationId].genreLabel}
                    </span>
                    <span className="font-mono text-[10px] text-[#6E7781]">
                      DJ {item.djModelId}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#8B949E]">{item.prompt}</p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={isProducing}
                    onClick={() => {
                      setIsProducing(true);
                      void onProduceNextTrack(item.stationId, item.prompt).finally(() =>
                        setIsProducing(false)
                      );
                    }}
                    className="rounded border border-amber-500/40 bg-amber-500/12 px-2 py-1 text-[11px] font-medium text-amber-300 hover:bg-amber-500/20 whitespace-nowrap"
                  >
                    Mix Now
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${item.title} from DJ queue`}
                    onClick={() => void onRemoveQueueItem(item.id)}
                    className="rounded p-1 text-[#6E7781] hover:bg-white/10 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
