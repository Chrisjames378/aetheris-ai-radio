import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, Cpu } from 'lucide-react';
import {
  CollectiveStateSnapshot,
  HybridModel,
  ModelCluster,
  StationGenre,
  StationStreamTelemetry,
} from '../types/radio';

interface ModelCooperationLogPanelProps {
  collective: CollectiveStateSnapshot;
  activeStationId: StationGenre;
  streamTelemetry: Record<StationGenre, StationStreamTelemetry> | null;
  onOpenCollective: () => void;
}

const CLUSTER_ORDER: ModelCluster[] = [
  'Superintendent',
  'Synthesis',
  'Harmonic',
  'Rhythm',
  'Broadcast',
  'Mastering',
];

const STATION_FILTER_OPTIONS: { id: 'all' | StationGenre; label: string }[] = [
  { id: 'all', label: 'All Stations' },
  { id: 'witchhouse', label: 'WitchHouse' },
  { id: 'wave', label: 'Wave' },
  { id: 'future_garage', label: 'Future Garage' },
  { id: 'progressive_trance', label: 'Progressive Trance' },
];

function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function ModelCooperationLogPanel({
  collective,
  activeStationId,
  streamTelemetry,
  onOpenCollective,
}: ModelCooperationLogPanelProps) {
  const [stationFilter, setStationFilter] = useState<'all' | StationGenre>('all');
  const [expandedCycle, setExpandedCycle] = useState<number | null>(
    () => collective.evolutionLog[0]?.cycleNumber ?? null
  );
  const [rosterModels, setRosterModels] = useState<HybridModel[]>([]);

  // Fetch live active/top cooperating models from the 512-model server registry
  useEffect(() => {
    let cancelled = false;
    fetch('/api/models?limit=18&page=1')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { items?: HybridModel[] } | null) => {
        if (!cancelled && data?.items) {
          setRosterModels(data.items);
        }
      })
      .catch(() => {
        // Ignore transient fetch errors
      });
    return () => {
      cancelled = true;
    };
  }, [collective.totalCyclesCompleted, activeStationId]);

  const filteredLogs = collective.evolutionLog
    .filter((entry) => stationFilter === 'all' || entry.stationId === stationFilter)
    .slice(0, 12);

  const activeTaskModels = rosterModels.filter((m) =>
    collective.activeTaskForceIds.includes(m.id)
  );
  const displayRoster =
    activeTaskModels.length > 0 ? activeTaskModels : rosterModels.slice(0, 6);

  const stationStatuses = (Object.keys(collective.stations) as StationGenre[]).map(
    (id) => {
      const st = collective.stations[id];
      const tel = streamTelemetry?.[id];
      const stateLabel = st.isSynthesizing
        ? 'Composing Patch'
        : tel?.voiceActive
          ? 'Host Voice On Air'
          : tel?.crossfading
            ? 'Crossfading Deck'
            : 'Streaming Audio';
      return {
        id,
        name: st.name,
        genreLabel: st.genreLabel,
        stateLabel,
        busy: st.isSynthesizing || Boolean(tel?.crossfading) || Boolean(tel?.voiceActive),
        cycleCount: st.cycleCount,
        patchTitle: st.currentPatch.title,
      };
    }
  );

  return (
    <section
      aria-label="512-Model Cooperation Status Logs"
      className="rounded-lg border border-white/8 bg-[#111419]/88 p-5 backdrop-blur-[2px]"
    >
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-white/8 pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#8B949E]">
            <Cpu className="h-3.5 w-3.5 text-amber-400 shrink-0" aria-hidden="true" />
            <span className="font-medium text-[#F1F3F5]">
              {collective.totalModels} Cooperating Hybrid Models
            </span>
            <span aria-hidden="true">·</span>
            <span>{collective.convergenceMode}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {collective.totalCyclesCompleted} cycles logged
            </span>
          </div>
          <h2 className="mt-1 font-display text-base font-semibold text-[#F1F3F5]">
            Multi-Agent Synthesis & Cooperation Status Logs
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="Filter cooperation logs by station"
            className="flex flex-wrap items-center gap-1 rounded-md border border-white/10 bg-[#0B0D11] p-1"
          >
            {STATION_FILTER_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStationFilter(opt.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  stationFilter === opt.id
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
            onClick={onOpenCollective}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/14 bg-[#171B22] px-3 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-[#1E242E] transition-colors whitespace-nowrap shrink-0"
          >
            <span>Inspect All {collective.totalModels}</span>
            <ArrowUpRight className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Live Station Pipeline & Active Cluster Allocation */}
      <div className="grid grid-cols-1 gap-6 border-b border-white/8 py-4 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <h3 className="text-xs font-medium text-[#9CA3AF]">
            Live Station Pipeline Status
          </h3>
          <div className="mt-2.5 divide-y divide-white/6">
            {stationStatuses.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-medium text-[#F1F3F5]">{item.name}</span>
                  <span className="mx-1.5 text-[#6E7781]" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-[#8B949E]">{item.genreLabel}</span>
                </div>
                <div className="flex items-center gap-2.5 shrink-0 font-mono text-[11px] tabular-nums">
                  <span
                    className={
                      item.busy ? 'text-amber-300' : 'text-emerald-400'
                    }
                  >
                    {item.stateLabel}
                  </span>
                  <span className="text-[#6E7781]">C{item.cycleCount}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-7 lg:border-l lg:border-white/8 lg:pl-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-[#9CA3AF]">
              Active Task Force Roster (6 Clusters · 512 Nodes)
            </h3>
            <span className="font-mono text-[11px] text-[#6E7781] tabular-nums">
              {CLUSTER_ORDER.join(' · ')}
            </span>
          </div>

          <div className="mt-2.5 overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/8 text-[11px] text-[#6E7781]">
                  <th className="py-1.5 pr-3 font-medium">Node</th>
                  <th className="py-1.5 pr-3 font-medium">Cluster</th>
                  <th className="py-1.5 pr-3 font-medium">Latest Action</th>
                  <th className="py-1.5 text-right font-medium">Synergy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6">
                {displayRoster.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-4 text-center text-[#6E7781]">
                      Loading active cluster roster...
                    </td>
                  </tr>
                ) : (
                  displayRoster.slice(0, 6).map((m) => (
                    <tr key={m.id}>
                      <td className="py-1.5 pr-3 font-mono text-[#F1F3F5] whitespace-nowrap">
                        {m.id}{' '}
                        <span className="text-[#8B949E]">({m.codename})</span>
                      </td>
                      <td className="py-1.5 pr-3 text-[#9CA3AF] whitespace-nowrap">
                        {m.cluster}
                      </td>
                      <td className="py-1.5 pr-3 text-[#D1D5DB] truncate max-w-[260px]">
                        {m.lastContribution}
                      </td>
                      <td className="py-1.5 text-right font-mono text-emerald-400 tabular-nums whitespace-nowrap">
                        {m.synergyWeight.toFixed(2)}x
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Real-Time Cooperating Model Status Log Stream */}
      <div className="mt-4">
        <div className="mb-2.5 flex items-center justify-between text-xs text-[#8B949E]">
          <span>Cooperating Agent Execution Logs</span>
          <span className="font-mono tabular-nums">
            Showing {filteredLogs.length} recent events
          </span>
        </div>

        {filteredLogs.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#8B949E]">
            No model cooperation events recorded for this station filter yet.
          </p>
        ) : (
          <div className="max-h-[380px] divide-y divide-white/8 overflow-y-auto pr-1">
            {filteredLogs.map((entry) => {
              const isExpanded = expandedCycle === entry.cycleNumber;
              const stationName =
                collective.stations[entry.stationId]?.name ?? entry.stationId;
              const tokens = entry.reasoningInsights?.modelTokens ?? [];

              return (
                <article key={entry.cycleNumber} className="py-3 first:pt-1 last:pb-1">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#8B949E]">
                        <span className="font-mono font-semibold text-amber-400 tabular-nums">
                          Cycle #{entry.cycleNumber}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-[#F1F3F5]">
                          {stationName}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-[11px] tabular-nums">
                          {formatClock(entry.timestamp)}
                        </span>
                        {entry.reasoningInsights?.modelUsed && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[11px] text-[#6E7781]">
                              {entry.reasoningInsights.modelUsed}
                            </span>
                          </>
                        )}
                      </div>

                      <p className="mt-1 text-sm text-[#E5E7EB]">
                        <span className="font-medium text-[#F1F3F5]">
                          {entry.newPatchTitle}
                        </span>
                        <span className="text-[#8B949E]"> — </span>
                        {entry.improvementSummary}
                      </p>

                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[#8B949E]">
                        <span>Models: {entry.collaboratingModels.join(', ')}</span>
                        {entry.parameterDeltas.length > 0 && (
                          <>
                            <span aria-hidden="true">|</span>
                            <span className="text-emerald-300/90">
                              {entry.parameterDeltas.join(' · ')}
                            </span>
                          </>
                        )}
                        {entry.reasoningInsights?.decisionEvaluation && (
                          <>
                            <span aria-hidden="true">|</span>
                            <span className="text-cyan-300 tabular-nums">
                              Fit {Math.round(entry.reasoningInsights.decisionEvaluation.genreFitScore * 100)}% · Headroom{' '}
                              {Math.round(entry.reasoningInsights.decisionEvaluation.headroomSafeProb * 100)}%
                              {entry.reasoningInsights.multiPassRefined
                                ? typeof entry.reasoningInsights.draftGenreFitScore === 'number'
                                  ? ` · 2-Pass Refined (${Math.round(entry.reasoningInsights.draftGenreFitScore * 100)}%→${Math.round(entry.reasoningInsights.decisionEvaluation.genreFitScore * 100)}%)`
                                  : ' · 2-Pass Refined'
                                : ''}
                            </span>
                          </>
                        )}
                      </div>
                      {entry.reasoningInsights?.semanticMemoryMatches &&
                        entry.reasoningInsights.semanticMemoryMatches.length > 0 && (
                          <div className="mt-1 font-mono text-[11px] text-[#6E7781]">
                            Semantic Recall:{' '}
                            {entry.reasoningInsights.semanticMemoryMatches.join(' · ')}
                          </div>
                        )}
                    </div>

                    {tokens.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCycle((prev) =>
                            prev === entry.cycleNumber ? null : entry.cycleNumber
                          )
                        }
                        className="inline-flex items-center gap-1 self-start rounded border border-white/12 bg-[#0B0D11] px-2.5 py-1 text-[11px] font-medium text-[#D1D5DB] hover:border-white/25 whitespace-nowrap shrink-0"
                      >
                        <span>
                          {isExpanded ? 'Hide Logs' : `Agent Logs (${tokens.length})`}
                        </span>
                        {isExpanded ? (
                          <ChevronUp className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-3 w-3" aria-hidden="true" />
                        )}
                      </button>
                    )}
                  </div>

                  {isExpanded && tokens.length > 0 && (
                    <div className="mt-2.5 space-y-1.5 border-t border-white/6 pt-2.5 text-xs">
                      <div className="text-[#9CA3AF]">
                        <span className="font-medium text-[#D1D5DB]">
                          Directive:
                        </span>{' '}
                        {entry.superintendentDirective}
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {tokens.map((tok, idx) => (
                          <div
                            key={`${entry.cycleNumber}-${tok.modelId}-${idx}`}
                            className="border-t border-white/6 pt-1.5"
                          >
                            <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                              <span className="text-amber-300">
                                {tok.modelId} · {tok.cluster}
                              </span>
                              <span className="text-emerald-400 truncate">
                                {tok.acousticImpact}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] leading-relaxed text-[#9CA3AF]">
                              <span className="text-[#D1D5DB]">
                                {tok.parameterFocus}:
                              </span>{' '}
                              {tok.reasoning}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
