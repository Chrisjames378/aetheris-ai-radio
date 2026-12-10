import { useEffect, useState } from 'react';
import { Sliders, Waves } from 'lucide-react';
import { synthEngine } from '../audio/HybridSynthEngine';
import {
  DEFAULT_LFO_MATRIX_BY_GENRE,
  DEFAULT_WAVETABLE_INDEX_BY_GENRE,
  LFO_DESTINATIONS,
  LFO_WAVEFORMS,
  WAVETABLE_FRAMES,
  describeWavetableFrame,
  resolvePatchLfoMatrix,
  resolvePatchWavetableIndex,
} from '../audio/lfoMatrixConfig';
import {
  LfoDestination,
  LfoRoutingMatrix,
  LfoRoutingTargetConfig,
  LfoWaveform,
  StationGenre,
  SynthPatch,
} from '../types/radio';

interface LfoMatrixPanelProps {
  stationId: StationGenre;
  patch: SynthPatch;
  isAudioActive: boolean;
  onUpdatePatch: (stationId: StationGenre, partial: Partial<SynthPatch>) => void;
}

export function LfoMatrixPanel({
  stationId,
  patch,
  isAudioActive,
  onUpdatePatch,
}: LfoMatrixPanelProps) {
  const wavetableIndex = resolvePatchWavetableIndex(patch, stationId);
  const matrix = resolvePatchLfoMatrix(patch, stationId);
  const frameMeta = describeWavetableFrame(wavetableIndex);

  const [liveValues, setLiveValues] = useState<Record<LfoDestination, number>>({
    filterCutoff: 0,
    filterResonance: 0,
    stereoPan: 0,
    wavetableIndex: 0,
  });

  useEffect(() => {
    let timerId = 0;
    const sample = () => {
      setLiveValues(synthEngine.getLiveLfoValues(patch, stationId));
      timerId = window.setTimeout(sample, isAudioActive ? 65 : 180);
    };
    sample();
    return () => {
      if (timerId) window.clearTimeout(timerId);
    };
  }, [patch, stationId, isAudioActive]);

  const updateSlot = (
    dest: LfoDestination,
    partial: Partial<LfoRoutingTargetConfig>
  ) => {
    const nextMatrix: LfoRoutingMatrix = {
      ...matrix,
      [dest]: {
        ...matrix[dest],
        ...partial,
      },
    };
    onUpdatePatch(stationId, { lfoMatrix: nextMatrix });
  };

  const applyMatrixPreset = (
    preset: 'subtle' | 'acid' | 'morph' | 'reset'
  ) => {
    if (preset === 'reset') {
      onUpdatePatch(stationId, {
        wavetableIndex: DEFAULT_WAVETABLE_INDEX_BY_GENRE[stationId],
        lfoMatrix: DEFAULT_LFO_MATRIX_BY_GENRE[stationId],
      });
      return;
    }
    if (preset === 'subtle') {
      onUpdatePatch(stationId, {
        lfoMatrix: {
          filterCutoff: { enabled: true, waveform: 'sine', rateHz: 0.25, amount: 0.28, syncToBpm: true },
          filterResonance: { enabled: false, waveform: 'sine', rateHz: 0.2, amount: 0.15, syncToBpm: true },
          stereoPan: { enabled: true, waveform: 'sine', rateHz: 0.18, amount: 0.34, syncToBpm: false },
          wavetableIndex: { enabled: true, waveform: 'triangle', rateHz: 0.16, amount: 0.24, syncToBpm: true },
        },
      });
      return;
    }
    if (preset === 'acid') {
      onUpdatePatch(stationId, {
        wavetableIndex: 0.82,
        lfoMatrix: {
          filterCutoff: { enabled: true, waveform: 'sawtooth', rateHz: 1.6, amount: 0.68, syncToBpm: true },
          filterResonance: { enabled: true, waveform: 'triangle', rateHz: 0.8, amount: 0.52, syncToBpm: true },
          stereoPan: { enabled: true, waveform: 'sine', rateHz: 0.45, amount: 0.35, syncToBpm: true },
          wavetableIndex: { enabled: true, waveform: 'square', rateHz: 0.9, amount: 0.38, syncToBpm: true },
        },
      });
      return;
    }
    // morph
    onUpdatePatch(stationId, {
      wavetableIndex: 0.5,
      lfoMatrix: {
        filterCutoff: { enabled: true, waveform: 'triangle', rateHz: 0.55, amount: 0.45, syncToBpm: true },
        filterResonance: { enabled: true, waveform: 'sine', rateHz: 0.32, amount: 0.32, syncToBpm: true },
        stereoPan: { enabled: true, waveform: 'sine', rateHz: 0.62, amount: 0.65, syncToBpm: false },
        wavetableIndex: { enabled: true, waveform: 'sine', rateHz: 0.42, amount: 0.78, syncToBpm: true },
      },
    });
  };

  return (
    <section
      aria-label="Wavetable and LFO Routing Matrix"
      className="rounded-lg border border-white/8 bg-[#111419]/88 p-5 backdrop-blur-[2px] space-y-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold text-amber-400">
            <Waves className="h-4 w-4" aria-hidden="true" />
            <span>Wavetable Bank & 4-Destination LFO Routing Matrix</span>
          </div>
          <p className="mt-1 text-xs text-[#8B949E]">
            Morph across 8 harmonic wavetable frames and modulate cutoff, resonance, stereo pan, and wavetable index simultaneously.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {(
            [
              { id: 'subtle', label: 'Subtle Drift' },
              { id: 'acid', label: 'Acid Wobble' },
              { id: 'morph', label: 'Hyper Morph' },
              { id: 'reset', label: 'Genre Default' },
            ] as const
          ).map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyMatrixPreset(preset.id)}
              className="rounded border border-white/12 bg-[#0B0D11] px-2.5 py-1 text-[11px] font-medium text-[#D1D5DB] hover:border-amber-500/50 hover:text-amber-300 transition-colors whitespace-nowrap shrink-0"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Base Wavetable Morph Bank */}
      <div className="rounded-md border border-white/8 bg-[#0B0D11] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <Sliders className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            <span className="font-semibold text-[#F1F3F5]">
              Wavetable Morph Position
            </span>
            <span className="rounded border border-amber-500/30 bg-amber-500/12 px-2 py-0.5 font-mono text-[11px] text-amber-300">
              Frame {frameMeta.index + 1}/8 · {frameMeta.name}
            </span>
          </div>
          <span className="font-mono text-xs text-[#9CA3AF] tabular-nums">
            {Math.round(wavetableIndex * 100)}% ({frameMeta.harmonicsLabel})
          </span>
        </div>

        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={wavetableIndex}
          aria-label="Wavetable morph index"
          onChange={(e) =>
            onUpdatePatch(stationId, { wavetableIndex: Number(e.target.value) })
          }
          className="synth-slider w-full"
        />

        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
          {WAVETABLE_FRAMES.map((frame) => {
            const targetPos = Number((frame.index / (WAVETABLE_FRAMES.length - 1)).toFixed(2));
            const selected = frameMeta.index === frame.index;
            return (
              <button
                key={frame.index}
                type="button"
                onClick={() => onUpdatePatch(stationId, { wavetableIndex: targetPos })}
                className={`rounded border px-2 py-1.5 text-left transition-colors ${
                  selected
                    ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                    : 'border-white/8 bg-[#12161D] text-[#8B949E] hover:border-white/20 hover:text-[#F1F3F5]'
                }`}
              >
                <div className="font-mono text-[10px] text-[#6E7781]">
                  WT-0{frame.index + 1}
                </div>
                <div className="truncate text-[11px] font-medium">{frame.name}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4-Row LFO Routing Matrix */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {LFO_DESTINATIONS.map((dest) => {
          const slot = matrix[dest.id];
          const liveVal = liveValues[dest.id] ?? 0;
          const livePct = Math.round(Math.abs(liveVal) * 50);
          const isPositive = liveVal >= 0;

          return (
            <div
              key={dest.id}
              className={`rounded-md border p-3.5 transition-colors space-y-3 ${
                slot.enabled
                  ? 'border-white/14 bg-[#0B0D11]'
                  : 'border-white/6 bg-[#0B0D11]/55 opacity-75'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-[#F1F3F5]">
                      {dest.label}
                    </span>
                    <span className="font-mono text-[10px] text-[#6E7781]">
                      {dest.unit}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#8B949E] truncate">
                    {dest.description}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    aria-pressed={slot.syncToBpm}
                    onClick={() => updateSlot(dest.id, { syncToBpm: !slot.syncToBpm })}
                    className={`rounded border px-2 py-0.5 font-mono text-[10px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                      slot.syncToBpm
                        ? 'border-sky-500/45 bg-sky-500/15 text-sky-300'
                        : 'border-white/10 bg-[#14181F] text-[#8B949E]'
                    }`}
                  >
                    {slot.syncToBpm ? 'BPM Sync' : 'Free Hz'}
                  </button>
                  <button
                    type="button"
                    aria-pressed={slot.enabled}
                    onClick={() => updateSlot(dest.id, { enabled: !slot.enabled })}
                    className={`rounded px-2.5 py-0.5 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      slot.enabled
                        ? 'bg-amber-500 text-[#0A0C0F]'
                        : 'border border-white/12 bg-[#171B22] text-[#8B949E]'
                    }`}
                  >
                    {slot.enabled ? 'Active' : 'Bypass'}
                  </button>
                </div>
              </div>

              {/* Waveform & Live Bipolar LFO Meter */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex rounded border border-white/10 bg-[#12161D] p-0.5">
                  {LFO_WAVEFORMS.map((wf) => (
                    <button
                      key={wf}
                      type="button"
                      onClick={() => updateSlot(dest.id, { waveform: wf as LfoWaveform })}
                      className={`rounded px-2 py-0.5 font-mono text-[10px] uppercase transition-colors ${
                        slot.waveform === wf
                          ? 'bg-amber-500/25 text-amber-300 font-semibold'
                          : 'text-[#8B949E] hover:text-[#F1F3F5]'
                      }`}
                    >
                      {wf.slice(0, 3)}
                    </button>
                  ))}
                </div>

                {/* Live Bipolar Modulation Gauge */}
                <div className="flex items-center gap-2">
                  <div className="relative h-2 w-24 overflow-hidden rounded-sm border border-white/10 bg-[#14181F]">
                    <div className="absolute inset-y-0 left-1/2 w-px bg-white/25" />
                    <div
                      className={`absolute inset-y-0 transition-all duration-75 ${
                        isPositive ? 'bg-amber-400' : 'bg-sky-400'
                      }`}
                      style={{
                        left: isPositive ? '50%' : `${50 - livePct}%`,
                        width: `${Math.max(2, livePct)}%`,
                      }}
                    />
                  </div>
                  <span className="w-11 text-right font-mono text-[10px] text-[#D1D5DB] tabular-nums">
                    {liveVal >= 0 ? '+' : ''}
                    {(liveVal * 100).toFixed(0)}%
                  </span>
                </div>
              </div>

              {/* Rate & Depth Sliders */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#8B949E]">Rate</span>
                    <span className="font-mono text-[#F1F3F5] tabular-nums">
                      {slot.rateHz.toFixed(2)} Hz
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={8}
                    step={0.05}
                    value={slot.rateHz}
                    aria-label={`${dest.label} LFO rate`}
                    onChange={(e) =>
                      updateSlot(dest.id, { rateHz: Number(e.target.value) })
                    }
                    className="synth-slider mt-1 w-full"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-[#8B949E]">Depth</span>
                    <span className="font-mono text-[#F1F3F5] tabular-nums">
                      {slot.amount >= 0 ? '+' : ''}
                      {Math.round(slot.amount * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.02}
                    value={slot.amount}
                    aria-label={`${dest.label} LFO modulation depth`}
                    onChange={(e) =>
                      updateSlot(dest.id, { amount: Number(e.target.value) })
                    }
                    className="synth-slider mt-1 w-full"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
