import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import {
  HybridModel,
  ModelCluster,
  RegionalMoodBucket,
  StationGenre,
  StationState,
  SwarmArchitectureSummary,
  WorldRegionId,
  WsConnectionHealth,
} from '../types/radio';
import { CollectiveMoodMap } from './CollectiveMoodMap';
import { StationSystemHealth } from './StationSystemHealth';
import { apiUrl } from '../lib/apiClient';

interface CollectiveViewProps {
  totalModels: number;
  activeTaskForceIds: string[];
  regionalMood: Record<WorldRegionId, RegionalMoodBucket>;
  stations: Record<StationGenre, StationState>;
  activeStationId: StationGenre;
  wsHealth: WsConnectionHealth;
  listenerRegion: WorldRegionId;
  onChangeListenerRegion: (regionId: WorldRegionId) => void;
  userVotes: Record<string, 'up' | 'down'>;
  onVoteTrack: (
    stationId: StationGenre,
    trackId: string,
    vote: 'up' | 'down'
  ) => Promise<void>;
  swarmArchitecture?: SwarmArchitectureSummary;
}

interface ModelsResponse {
  total: number;
  totalRegistry: number;
  page: number;
  limit: number;
  items: HybridModel[];
}

interface AiRoutingTelemetry {
  provider: string;
  routingMode: string;
  telemetryScope: string;
  specialistLayer: { logicalAgents: number; note: string };
  modelCouncil: { enabled: boolean; secondOpinionModel: string; policy: string };
  tasks: {
    task: string;
    primary: string;
    fallbacks: string[];
    thinkingLevel: string;
    rationale: string;
  }[];
  models: {
    modelId: string;
    attempts: number;
    successes: number;
    failures: number;
    successRate: number | null;
    averageLatencyMs: number | null;
    lastSuccessAt: number | null;
    cooldownUntil: number | null;
    lastError: string | null;
  }[];
}

const CLUSTERS: ('all' | ModelCluster)[] = [
  'all',
  'Superintendent',
  'Synthesis',
  'Harmonic',
  'Rhythm',
  'Broadcast',
  'Mastering',
];

const STATIONS: { id: 'all' | StationGenre; label: string }[] = [
  { id: 'all', label: 'All Stations' },
  { id: 'witchhouse', label: 'WitchHouse' },
  { id: 'wave', label: 'Wave' },
  { id: 'future_garage', label: 'Future Garage' },
  { id: 'progressive_trance', label: 'Progressive Trance' },
];

export function CollectiveView({
  totalModels,
  activeTaskForceIds,
  regionalMood,
  stations,
  activeStationId,
  wsHealth,
  listenerRegion,
  onChangeListenerRegion,
  userVotes,
  onVoteTrack,
  swarmArchitecture,
}: CollectiveViewProps) {
  const [query, setQuery] = useState('');
  const [cluster, setCluster] = useState<'all' | ModelCluster>('all');
  const [station, setStation] = useState<'all' | StationGenre>('all');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ModelsResponse | null>(null);
  const [aiTelemetry, setAiTelemetry] = useState<AiRoutingTelemetry | null>(null);
  const [aiTelemetryError, setAiTelemetryError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    const params = new URLSearchParams({
      q: query,
      cluster,
      station,
      page: String(page),
      limit: '36',
    });

    fetch(apiUrl(`/api/models?${params.toString()}`))
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json: ModelsResponse) => {
        if (!cancelled) setData(json);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load model registry.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [query, cluster, station, page]);

  useEffect(() => {
    let cancelled = false;
    const loadAiTelemetry = async () => {
      try {
        const response = await fetch(apiUrl('/api/ai/models/status'), { cache: 'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const json = (await response.json()) as AiRoutingTelemetry;
        if (!cancelled) {
          setAiTelemetry(json);
          setAiTelemetryError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setAiTelemetryError(
            err instanceof Error ? err.message : 'AI runtime telemetry is unavailable.'
          );
        }
      }
    };
    void loadAiTelemetry();
    const timer = window.setInterval(() => void loadAiTelemetry(), 12000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <div className="space-y-6">
      <CollectiveMoodMap
        regionalMood={regionalMood}
        stations={stations}
        listenerRegion={listenerRegion}
        onChangeListenerRegion={onChangeListenerRegion}
        userVotes={userVotes}
        onVoteTrack={onVoteTrack}
      />

      <StationSystemHealth
        stations={stations}
        activeStationId={activeStationId}
        wsHealth={wsHealth}
      />

      <section
        aria-label="Live AI model routing and provider telemetry"
        className="space-y-4 rounded-lg border border-amber-500/20 bg-[#111419]/90 p-5 backdrop-blur-[2px]"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#F1F3F5]">
              Runtime AI Model Router
            </h2>
            <p className="mt-1 text-xs text-[#9CA3AF]">
              Capability-routed Gemini inference, independent critique, fallback and runtime health.
            </p>
          </div>
          <span className="rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 font-mono text-[10px] text-emerald-300">
            {aiTelemetry ? 'Live telemetry' : 'Connecting'}
          </span>
        </div>

        {aiTelemetryError && (
          <p className="text-xs text-amber-300">
            Runtime telemetry unavailable: {aiTelemetryError}. API routing can still work when the Fly backend is configured.
          </p>
        )}

        {aiTelemetry && (
          <>
            <div className="rounded border border-white/8 bg-[#0B0D11] p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#F1F3F5]">
                  {aiTelemetry.specialistLayer.logicalAgents} logical specialist roles
                </span>
                <span className="font-mono text-[#9CA3AF]">{aiTelemetry.provider}</span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[#8B949E]">
                {aiTelemetry.specialistLayer.note}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px]">
                <span className="font-semibold text-[#D1D5DB]">Independent model council</span>
                <span className={aiTelemetry.modelCouncil.enabled ? 'text-emerald-300' : 'text-[#8B949E]'}>
                  {aiTelemetry.modelCouncil.enabled ? 'Enabled' : 'Disabled'}
                </span>
                {aiTelemetry.modelCouncil.enabled && (
                  <span className="font-mono text-cyan-300">Second opinion: {aiTelemetry.modelCouncil.secondOpinionModel}</span>
                )}
              </div>
              <p className="mt-1 text-[10px] leading-relaxed text-[#6E7781]">
                {aiTelemetry.modelCouncil.policy}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
              {aiTelemetry.tasks.map((task) => (
                <div key={task.task} className="min-w-0 rounded border border-white/8 bg-[#0B0D11] p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[#8B949E]">
                    {task.task.replaceAll('_', ' ')}
                  </div>
                  <div className="mt-2 break-all font-mono text-xs font-semibold text-amber-300">
                    {task.primary}
                  </div>
                  <div className="mt-1 text-[10px] text-[#9CA3AF]">
                    {task.thinkingLevel.toUpperCase()} thinking
                  </div>
                  <div className="mt-2 text-[10px] leading-relaxed text-[#6E7781]">
                    Fallbacks: {task.fallbacks.join(' → ')}
                  </div>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto rounded border border-white/8">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead className="bg-[#0B0D11] text-[#8B949E]">
                  <tr>
                    <th className="px-3 py-2 font-medium">Runtime model</th>
                    <th className="px-3 py-2 font-medium text-right">Requests</th>
                    <th className="px-3 py-2 font-medium text-right">Success</th>
                    <th className="px-3 py-2 font-medium text-right">Avg latency</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/6">
                  {aiTelemetry.models.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-3 text-[#8B949E]">
                        No model requests recorded in this server session yet.
                      </td>
                    </tr>
                  ) : aiTelemetry.models.map((model) => (
                    <tr key={model.modelId}>
                      <td className="px-3 py-2 font-mono text-[#D1D5DB]">{model.modelId}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[#D1D5DB]">{model.attempts}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-300">
                        {model.successRate === null ? '—' : `${Math.round(model.successRate * 100)}%`}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-[#D1D5DB]">
                        {model.averageLatencyMs === null ? '—' : `${model.averageLatencyMs} ms`}
                      </td>
                      <td className="px-3 py-2 text-[#9CA3AF]">
                        {model.cooldownUntil ? 'Cooldown' : model.lastSuccessAt ? 'Responding' : model.lastError ? 'Failed' : 'Attempted'}
                        {model.lastError && <div className="max-w-[220px] truncate text-[10px] text-rose-300">{model.lastError}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[10px] text-[#6E7781]">{aiTelemetry.routingMode} · {aiTelemetry.telemetryScope}</p>
          </>
        )}
      </section>

      <div className="flex flex-col justify-between gap-4 rounded-lg border border-white/8 bg-[#111419]/88 backdrop-blur-[2px] p-6 lg:flex-row lg:items-end">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F1F3F5]">
            512-Agent Specialist Collective
          </h1>
          <p className="mt-1 text-sm text-[#9CA3AF]">
            Directory of {totalModels} logical specialist roles across synthesis, harmony,
            rhythm, broadcast, and mastering. Runtime inference is routed across real
            Gemini models rather than 512 separate hosted model instances.
          </p>
        </div>

        <div className="flex w-full flex-wrap items-center gap-3 lg:w-auto">
          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6E7781]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Search ID, codename, specialty..."
              className="w-full rounded-md border border-white/12 bg-[#0B0D11] py-2 pl-8 pr-3 text-xs text-[#F1F3F5] placeholder-[#6E7781] focus:border-amber-500 focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter by station"
            value={station}
            onChange={(e) => {
              setStation(e.target.value as 'all' | StationGenre);
              setPage(1);
            }}
            className="rounded-md border border-white/12 bg-[#0B0D11] px-3 py-2 text-xs text-[#F1F3F5] focus:border-amber-500 focus:outline-none"
          >
            {STATIONS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {swarmArchitecture && (
        <div
          aria-label="Swarm cluster synergy summary"
          className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
        >
          {(
            [
              'Superintendent',
              'Synthesis',
              'Harmonic',
              'Rhythm',
              'Broadcast',
              'Mastering',
            ] as ModelCluster[]
          ).map((c) => (
            <div
              key={c}
              className="rounded-md border border-white/8 bg-[#111419]/88 px-3.5 py-2.5 backdrop-blur-[2px]"
            >
              <div className="text-xs font-medium text-[#D1D5DB]">{c}</div>
              <div className="mt-1 flex items-baseline justify-between font-mono text-xs tabular-nums">
                <span className="text-[#8B949E]">
                  {swarmArchitecture.clusterCounts[c] ?? 0} nodes
                </span>
                <span className="text-emerald-400">
                  {(swarmArchitecture.clusterAverageSynergy[c] ?? 1).toFixed(2)}x
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {swarmArchitecture &&
        (swarmArchitecture.modelStack || swarmArchitecture.clusterCouplingScores) && (
          <div
            aria-label="AI model tier stack and cross-cluster coupling"
            className="rounded-lg border border-white/8 bg-[#111419]/88 backdrop-blur-[2px] p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#F1F3F5]">
                Inter-Model Stack & Cross-Cluster Coupling
              </span>
              <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                Mean Consensus {Math.round(swarmArchitecture.averageConsensusScore * 100)}% ·{' '}
                {swarmArchitecture.totalRefinementPasses ?? 0} Pass-2 Refinements
              </span>
            </div>

            {swarmArchitecture.modelStack && (
              <div className="grid grid-cols-2 gap-2.5 rounded border border-white/6 bg-[#0B0D11] px-3 py-2 text-[11px] sm:grid-cols-5">
                <div className="min-w-0">
                  <div className="text-[#6E7781]">Orchestration</div>
                  <div className="truncate font-mono text-[#F1F3F5]">
                    {swarmArchitecture.modelStack.orchestration}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[#6E7781]">Reasoning Depth</div>
                  <div className="truncate font-mono text-amber-300">
                    {swarmArchitecture.modelStack.reasoningDepth}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[#6E7781]">Calibrated Critic</div>
                  <div className="truncate font-mono text-cyan-300">
                    {swarmArchitecture.modelStack.critic}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[#6E7781]">Semantic Memory</div>
                  <div className="truncate font-mono text-emerald-300">
                    {swarmArchitecture.modelStack.embeddings}
                  </div>
                </div>
                <div className="min-w-0">
                  <div className="text-[#6E7781]">Broadcast Voice</div>
                  <div className="truncate font-mono text-[#D1D5DB]">
                    {swarmArchitecture.modelStack.voice}
                  </div>
                </div>
              </div>
            )}

            {swarmArchitecture.clusterCouplingScores &&
              swarmArchitecture.clusterCouplingScores.length > 0 && (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  {swarmArchitecture.clusterCouplingScores.map((edge) => (
                    <div
                      key={edge.pair}
                      className="rounded border border-white/8 bg-[#0B0D11] px-2.5 py-1.5"
                    >
                      <div className="truncate font-mono text-[10px] text-[#9CA3AF]">
                        {edge.pair}
                      </div>
                      <div className="mt-0.5 font-mono text-xs font-semibold text-cyan-300 tabular-nums">
                        {edge.score.toFixed(2)}x coupling
                      </div>
                    </div>
                  ))}
                </div>
              )}
          </div>
        )}

      {/* Cluster Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-white/8 bg-[#111419]/88 backdrop-blur-[2px] p-2">
        {CLUSTERS.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => {
              setCluster(c);
              setPage(1);
            }}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              cluster === c
                ? 'bg-amber-500 text-[#0A0C0F]'
                : 'text-[#8B949E] hover:bg-[#171B22] hover:text-[#F1F3F5]'
            }`}
          >
            {c === 'all' ? 'All Clusters' : c}
          </button>
        ))}
      </div>

      {/* Model Table */}
      <div className="overflow-hidden rounded-lg border border-white/8 bg-[#111419]/88 backdrop-blur-[2px]">
        {error ? (
          <div className="p-8 text-center text-sm text-red-400">{error}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-white/8 text-xs text-[#8B949E]">
                  <th className="px-4 py-3 font-medium">Model ID</th>
                  <th className="px-4 py-3 font-medium">Codename</th>
                  <th className="px-4 py-3 font-medium">Cluster</th>
                  <th className="px-4 py-3 font-medium">Station</th>
                  <th className="px-4 py-3 font-medium">Specialization</th>
                  <th className="px-4 py-3 font-medium text-right">Cycles</th>
                  <th className="px-4 py-3 font-medium text-right">
                    Synergy Weight
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6">
                {loading
                  ? Array.from({ length: 8 }).map((_, i) => (
                      <tr key={i} className="h-11">
                        <td className="px-4 py-2.5" colSpan={7}>
                          <div className="h-4 w-full rounded bg-white/5" />
                        </td>
                      </tr>
                    ))
                  : data?.items.length === 0
                    ? (
                        <tr>
                          <td
                            colSpan={7}
                            className="px-4 py-10 text-center text-sm text-[#8B949E]"
                          >
                            No Hybrid models match your current filter.
                          </td>
                        </tr>
                      )
                    : data?.items.map((m) => {
                        const inTaskForce = activeTaskForceIds.includes(m.id);
                        return (
                          <tr
                            key={m.id}
                            className="hover:bg-[#161A21] transition-colors"
                          >
                            <td className="px-4 py-2.5 font-mono text-xs text-[#F1F3F5] whitespace-nowrap">
                              {m.id}
                              {inTaskForce && (
                                <span className="ml-2 text-[11px] text-amber-400">
                                  Active
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2.5 font-medium text-[#F1F3F5] whitespace-nowrap">
                              {m.codename}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-[#9CA3AF] whitespace-nowrap">
                              {m.cluster}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-[#9CA3AF] capitalize whitespace-nowrap">
                              {m.assignedStation.replace('_', ' ')}
                            </td>
                            <td className="px-4 py-2.5 text-xs text-[#9CA3AF] max-w-md">
                              {m.specialty}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-[#D1D5DB] tabular-nums">
                              {m.cyclesCompleted}
                            </td>
                            <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-400 tabular-nums">
                              {m.synergyWeight.toFixed(2)}x
                            </td>
                          </tr>
                        );
                      })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Bar */}
        <div className="flex items-center justify-between border-t border-white/8 px-4 py-3 text-xs text-[#8B949E]">
          <span className="tabular-nums">
            Showing {data?.items.length ?? 0} of {data?.total ?? 0} matching
            models
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded border border-white/12 px-2.5 py-1 text-xs text-[#D1D5DB] hover:bg-[#171B22] disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Previous</span>
            </button>
            <span className="font-mono tabular-nums">
              Page {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded border border-white/12 px-2.5 py-1 text-xs text-[#D1D5DB] hover:bg-[#171B22] disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
