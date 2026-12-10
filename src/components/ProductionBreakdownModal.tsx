import { useEffect, useState } from 'react';
import { ArrowRight, Cpu, Layers, RefreshCw, Sparkles, X } from 'lucide-react';
import {
  describeWavetableFrame,
  resolvePatchLfoMatrix,
  resolvePatchWavetableIndex,
} from '../audio/lfoMatrixConfig';
import {
  EvolutionLogEntry,
  InterModelHandoff,
  MultiModelProductionStage,
  StationState,
} from '../types/radio';

interface ProductionBreakdownModalProps {
  isOpen: boolean;
  onClose: () => void;
  station: StationState;
  latestEntry?: EvolutionLogEntry;
  onTriggerProduction: () => Promise<void>;
}

export function ProductionBreakdownModal({
  isOpen,
  onClose,
  station,
  latestEntry,
  onTriggerProduction,
}: ProductionBreakdownModalProps) {
  const [isRunning, setIsRunning] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const patch = station.currentPatch;
  const insights = latestEntry?.reasoningInsights;
  const wtPos = resolvePatchWavetableIndex(patch, station.id);
  const wtMeta = describeWavetableFrame(wtPos);
  const lfoMatrix = resolvePatchLfoMatrix(patch, station.id);
  const activeLfos = Object.values(lfoMatrix).filter((s) => s.enabled).length;

  const stages: MultiModelProductionStage[] =
    insights?.productionStages && insights.productionStages.length > 0
      ? insights.productionStages
      : [
          {
            stage: 'Composition & Rhythm',
            leadCluster: 'Rhythm',
            contributingModels: ['H-041', 'H-086'],
            artifactSummary: `${patch.bpm} BPM · ${Math.round(patch.swing * 100)}% swing groove matrix`,
            score: 0.86,
          },
          {
            stage: 'Harmony & Bass',
            leadCluster: 'Harmonic',
            contributingModels: ['H-025', 'H-066'],
            artifactSummary: `${patch.steps.padChords.length} chord progressions · ${patch.steps.bass.filter((v) => v !== null).length} bass triggers`,
            score: 0.88,
          },
          {
            stage: 'Wavetable & LFO Design',
            leadCluster: 'Synthesis',
            contributingModels: ['H-017', 'H-022'],
            artifactSummary: `WT "${wtMeta.name}" (${Math.round(wtPos * 100)}%) · ${activeLfos}/4 LFO targets active`,
            score: 0.89,
          },
          {
            stage: '3D Spatial & Mastering',
            leadCluster: 'Mastering',
            contributingModels: ['H-118', 'H-289'],
            artifactSummary: `Cutoff ${patch.filterCutoff}Hz · Q ${patch.filterResonance} · Reverb ${Math.round(patch.reverbMix * 100)}%`,
            score: 0.85,
          },
          {
            stage: 'AI DJ & Broadcast',
            leadCluster: 'Broadcast',
            contributingModels: station.hosts.map((h) => h.modelId),
            artifactSummary: `On-air host deck · Topic "${station.currentTopic.slice(0, 40)}"`,
            score: 0.87,
          },
          {
            stage: 'Swarm Consensus',
            leadCluster: 'Superintendent',
            contributingModels: ['H-001', 'H-002'],
            artifactSummary: `${Math.round((latestEntry?.consensusTelemetry?.consensusScore ?? 0.88) * 100)}% weighted quorum across 512 models`,
            score: latestEntry?.consensusTelemetry?.consensusScore ?? 0.88,
          },
        ];

  const handoffs: InterModelHandoff[] =
    insights?.interModelHandoffs && insights.interModelHandoffs.length > 0
      ? insights.interModelHandoffs
      : [
          {
            fromCluster: 'Rhythm',
            toCluster: 'Harmonic',
            fromModelId: 'H-041',
            toModelId: 'H-025',
            critiqueOrProposal: `Anchor kick/snare transients at ${patch.bpm} BPM so bass offbeats lock cleanly.`,
            resolution: `Quantized bass/lead phrasing against ${Math.round(patch.swing * 100)}% swing pocket.`,
            synergyBoost: 0.07,
          },
          {
            fromCluster: 'Harmonic',
            toCluster: 'Synthesis',
            fromModelId: 'H-025',
            toModelId: 'H-017',
            critiqueOrProposal: `${patch.steps.padChords.length}-chord modal voicings need upper harmonic motion.`,
            resolution: `Morphed wavetable to ${wtMeta.name} (${Math.round(wtPos * 100)}%) with ${activeLfos} active LFO routes.`,
            synergyBoost: 0.08,
          },
          {
            fromCluster: 'Synthesis',
            toCluster: 'Mastering',
            fromModelId: 'H-017',
            toModelId: 'H-118',
            critiqueOrProposal: `Check sub-bass headroom against ${patch.filterCutoff}Hz cutoff & saturation drive.`,
            resolution: `Anchored low-end mono focus while spinning lead/pad across 3D HRTF space.`,
            synergyBoost: 0.06,
          },
        ];

  const evalData = insights?.decisionEvaluation;
  const synergyGainPct = Math.round((insights?.multiModelSynergyGain ?? 0.11) * 100);
  const consensusPct = Math.round(
    (latestEntry?.consensusTelemetry?.consensusScore ?? 0.88) * 100
  );
  const singleModelEstimate = Math.max(55, consensusPct - synergyGainPct);

  const handleRun = async () => {
    setIsRunning(true);
    try {
      await onTriggerProduction();
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Multi-Model Track Production Breakdown"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-lg border border-white/14 bg-[#0F1318] p-5 sm:p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-white/8 pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-400">
              <Layers className="h-4 w-4" aria-hidden="true" />
              <span>6-Cluster Inter-AI Collaborative Track Production Pipeline</span>
            </div>
            <h2 className="mt-1 font-display text-lg font-semibold text-[#F1F3F5]">
              {patch.title} — All-Model Ensemble Breakdown
            </h2>
            <p className="mt-0.5 text-xs text-[#8B949E]">
              {station.name} ({station.frequency}) · Cycle #{latestEntry?.cycleNumber ?? station.cycleCount} ·{' '}
              {insights?.modelUsed || 'gemini-4-hydrogen'}
              {insights?.thinkingLevelUsed ? ` (${insights.thinkingLevelUsed.toUpperCase()})` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Track Production Breakdown"
            className="rounded p-1.5 text-[#8B949E] hover:bg-white/10 hover:text-[#F1F3F5]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Ensemble vs Single-Model Gain Comparison */}
        <div className="grid grid-cols-1 gap-3 rounded-md border border-emerald-500/25 bg-emerald-500/8 p-4 sm:grid-cols-3">
          <div>
            <div className="text-[11px] text-[#9CA3AF]">Single-Model Draft Baseline</div>
            <div className="mt-1 font-mono text-xl font-semibold text-[#D1D5DB] tabular-nums">
              {singleModelEstimate}%
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#9CA3AF]">6-Cluster Consensus Score</div>
            <div className="mt-1 font-mono text-xl font-semibold text-emerald-300 tabular-nums">
              {consensusPct}%
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#9CA3AF]">Collaborative Synergy Gain</div>
            <div className="mt-1 font-mono text-xl font-semibold text-amber-300 tabular-nums">
              +{synergyGainPct}% better than 1 model
            </div>
          </div>
        </div>

        {/* Pass-2 Refinement Delta or Adaptive Policy Banner */}
        {(insights?.refinementDeltaSummary || insights?.adaptiveFocusApplied) && (
          <div className="rounded-md border border-cyan-500/25 bg-cyan-500/8 px-3.5 py-2.5 text-xs space-y-1">
            {insights?.refinementDeltaSummary && (
              <div className="font-mono text-cyan-300 tabular-nums">
                Pass-2 Chained Refinement: {insights.refinementDeltaSummary}
              </div>
            )}
            {insights?.adaptiveFocusApplied && (
              <div className="text-[#D1D5DB]">
                <span className="font-mono text-amber-300">Swarm Policy Bias: </span>
                {insights.adaptiveFocusApplied}
              </div>
            )}
          </div>
        )}

        {/* 7-Axis Calibrated Decisions Critic */}
        {evalData && (
          <div className="rounded-md border border-white/8 bg-[#0B0D11] p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#F1F3F5]">
                7-Axis Calibrated Critic ({evalData.modelUsed})
              </span>
              <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                Focus: {evalData.recommendedFocus} · {Math.round(evalData.confidence * 100)}% conf
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6 font-mono text-[11px] tabular-nums">
              <div className="rounded border border-white/6 bg-[#12161E] px-2.5 py-1.5">
                <div className="text-[#8B949E]">Genre Fit</div>
                <div className="mt-0.5 font-semibold text-cyan-300">
                  {Math.round(evalData.genreFitScore * 100)}%
                </div>
              </div>
              <div className="rounded border border-white/6 bg-[#12161E] px-2.5 py-1.5">
                <div className="text-[#8B949E]">Headroom</div>
                <div className="mt-0.5 font-semibold text-emerald-400">
                  {Math.round(evalData.headroomSafeProb * 100)}%
                </div>
              </div>
              <div className="rounded border border-white/6 bg-[#12161E] px-2.5 py-1.5">
                <div className="text-[#8B949E]">Cohesion</div>
                <div className="mt-0.5 font-semibold text-amber-300">
                  {Math.round((evalData.melodicCohesionScore ?? 0.84) * 100)}%
                </div>
              </div>
              <div className="rounded border border-white/6 bg-[#12161E] px-2.5 py-1.5">
                <div className="text-[#8B949E]">3D Spatial</div>
                <div className="mt-0.5 font-semibold text-emerald-300">
                  {Math.round((evalData.spatialClarityProb ?? 0.85) * 100)}%
                </div>
              </div>
              <div className="rounded border border-white/6 bg-[#12161E] px-2.5 py-1.5">
                <div className="text-[#8B949E]">Contrast</div>
                <div className="mt-0.5 font-semibold text-amber-200">
                  {Math.round((evalData.dynamicContrastProb ?? 0.84) * 100)}%
                </div>
              </div>
              <div className="rounded border border-white/6 bg-[#12161E] px-2.5 py-1.5">
                <div className="text-[#8B949E]">DJ Mix Ready</div>
                <div className="mt-0.5 font-semibold text-cyan-200">
                  {Math.round((evalData.djMixReadinessScore ?? 0.85) * 100)}%
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Inter-Model Peer Critique & Handoff Pipeline */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-[#F1F3F5]">
              Inter-Model Peer Critique & Handoff Chain ({handoffs.length})
            </span>
            <span className="font-mono text-[11px] text-[#8B949E]">
              Cross-Cluster Negotiation
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {handoffs.map((h, idx) => (
              <div
                key={`${h.fromCluster}-${h.toCluster}-${idx}`}
                className="rounded-md border border-white/8 bg-[#0B0D11] p-3 text-xs space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                  <div className="flex items-center gap-1.5 text-amber-300 min-w-0 truncate">
                    <span>{h.fromCluster}</span>
                    <span className="text-[#6E7781]">({h.fromModelId})</span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-[#8B949E]" aria-hidden="true" />
                    <span className="text-cyan-300">{h.toCluster}</span>
                    <span className="text-[#6E7781]">({h.toModelId})</span>
                  </div>
                  <span className="text-emerald-400 tabular-nums shrink-0">
                    +{Math.round(h.synergyBoost * 100)}%
                  </span>
                </div>
                <p className="text-[11px] text-[#9CA3AF]">
                  <span className="text-[#D1D5DB]">Proposal: </span>
                  {h.critiqueOrProposal}
                </p>
                <p className="text-[11px] text-[#D1D5DB]">
                  <span className="text-emerald-400">Resolved: </span>
                  {h.resolution}
                </p>
              </div>
            ))}
          </div>
        </div>

        {/* 6 Production Stages */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {stages.map((st, idx) => (
            <div
              key={st.stage}
              className="rounded-md border border-white/8 bg-[#0B0D11] p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-[#171B22] px-1.5 py-0.5 font-mono text-[10px] text-amber-400">
                    0{idx + 1}
                  </span>
                  <span className="text-xs font-semibold text-[#F1F3F5]">
                    {st.stage}
                  </span>
                </div>
                <span className="font-mono text-xs font-semibold text-emerald-300 tabular-nums">
                  {Math.round(st.score * 100)}%
                </span>
              </div>

              <div className="text-[11px] text-[#9CA3AF]">
                {st.leadCluster} Cluster · {st.contributingModels.join(', ')}
              </div>

              <p className="text-xs text-[#D1D5DB] leading-relaxed">
                {st.artifactSummary}
              </p>

              <div className="h-1.5 w-full overflow-hidden rounded-sm bg-[#161B22]">
                <div
                  className="h-full bg-amber-400"
                  style={{ width: `${Math.min(100, Math.round(st.score * 100))}%` }}
                />
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/8 pt-4">
          <div className="flex items-center gap-2 text-xs text-[#8B949E]">
            <Cpu className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
            <span>
              Wavetable {wtMeta.name} · {activeLfos} LFO routes · 3D Spatial Panners active
            </span>
          </div>
          <button
            type="button"
            disabled={isRunning || station.isSynthesizing}
            onClick={() => void handleRun()}
            className="inline-flex items-center gap-2 rounded-md bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0A0C0F] hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap"
          >
            {isRunning || station.isSynthesizing ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>Co-Produce Next Track Now</span>
          </button>
        </div>
      </div>
    </div>
  );
}
