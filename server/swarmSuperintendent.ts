import {
  ClusterConsensusVote,
  DecisionEvaluationInsights,
  HybridModel,
  InterModelHandoff,
  ModelCluster,
  ModelReasoningToken,
  StationGenre,
  StationMemory,
  SwarmArchitectureSummary,
  SwarmConsensusTelemetry,
  SynthPatch,
} from '../src/types/radio.ts';
import { getModelRoute } from './modelRouter.ts';

const ALL_CLUSTERS: ModelCluster[] = [
  'Superintendent',
  'Synthesis',
  'Harmonic',
  'Rhythm',
  'Broadcast',
  'Mastering',
];

const DEFAULT_COUPLING_PAIRS: string[] = [
  'Rhythm <-> Harmonic',
  'Harmonic <-> Synthesis',
  'Synthesis <-> Mastering',
  'Mastering <-> Broadcast',
  'Broadcast <-> Superintendent',
  'Superintendent <-> Synthesis',
];

function canonicalCouplingKey(a: ModelCluster, b: ModelCluster): string | null {
  if (a === b) return null;
  const direct = `${a} <-> ${b}`;
  if (DEFAULT_COUPLING_PAIRS.includes(direct)) return direct;
  const reverse = `${b} <-> ${a}`;
  if (DEFAULT_COUPLING_PAIRS.includes(reverse)) return reverse;
  return `${[a, b].sort().join(' <-> ')}`;
}

export interface PersistedSwarmState {
  interactionChains: Partial<Record<StationGenre, string>>;
  recentConsensus: SwarmConsensusTelemetry[];
  cumulativeSelfImprovementGain: number;
  clusterCouplingMatrix?: Record<string, number>;
  stationAdaptiveBias?: Partial<Record<StationGenre, string>>;
  totalRefinementPasses?: number;
  thinkingTokenSamples?: number[];
}

export class SwarmSuperintendent {
  private interactionChains: Partial<Record<StationGenre, string>> = {};
  private recentConsensus: SwarmConsensusTelemetry[] = [];
  private cumulativeSelfImprovementGain = 0;
  private clusterCouplingMatrix: Record<string, number> = {};
  private stationAdaptiveBias: Partial<Record<StationGenre, string>> = {};
  private totalRefinementPasses = 0;
  private thinkingTokenSamples: number[] = [];

  constructor(initial?: PersistedSwarmState) {
    for (const pair of DEFAULT_COUPLING_PAIRS) {
      this.clusterCouplingMatrix[pair] = 1.0;
    }

    if (initial) {
      this.interactionChains = { ...(initial.interactionChains || {}) };
      this.recentConsensus = Array.isArray(initial.recentConsensus)
        ? initial.recentConsensus.slice(0, 24)
        : [];
      this.cumulativeSelfImprovementGain = Number(
        initial.cumulativeSelfImprovementGain || 0
      );
      if (initial.clusterCouplingMatrix && typeof initial.clusterCouplingMatrix === 'object') {
        for (const [k, v] of Object.entries(initial.clusterCouplingMatrix)) {
          if (typeof v === 'number' && Number.isFinite(v)) {
            this.clusterCouplingMatrix[k] = Number(Math.min(2.5, Math.max(0.8, v)).toFixed(3));
          }
        }
      }
      if (initial.stationAdaptiveBias && typeof initial.stationAdaptiveBias === 'object') {
        this.stationAdaptiveBias = { ...initial.stationAdaptiveBias };
      }
      this.totalRefinementPasses = Number(initial.totalRefinementPasses || 0);
      this.thinkingTokenSamples = Array.isArray(initial.thinkingTokenSamples)
        ? initial.thinkingTokenSamples.filter((n) => typeof n === 'number' && n > 0).slice(0, 24)
        : [];
    }
  }

  public exportState(): PersistedSwarmState {
    return {
      interactionChains: { ...this.interactionChains },
      recentConsensus: this.recentConsensus.slice(0, 24),
      cumulativeSelfImprovementGain: Number(
        this.cumulativeSelfImprovementGain.toFixed(4)
      ),
      clusterCouplingMatrix: { ...this.clusterCouplingMatrix },
      stationAdaptiveBias: { ...this.stationAdaptiveBias },
      totalRefinementPasses: this.totalRefinementPasses,
      thinkingTokenSamples: this.thinkingTokenSamples.slice(0, 24),
    };
  }

  public getPreviousInteractionId(stationId: StationGenre): string | undefined {
    return this.interactionChains[stationId];
  }

  public recordInteractionId(stationId: StationGenre, interactionId: string | undefined) {
    if (interactionId && interactionId.trim().length > 0) {
      this.interactionChains[stationId] = interactionId;
    }
  }

  public clearInteractionId(stationId: StationGenre) {
    delete this.interactionChains[stationId];
  }

  public getAdaptiveDirectiveBias(stationId: StationGenre): string {
    return (
      this.stationAdaptiveBias[stationId] ||
      'Strengthen cross-cluster handoffs between Rhythm pocket, Harmonic voice-leading, Wavetable/LFO motion, and 3D Mastering clarity.'
    );
  }

  public getClusterCouplingScores(): { pair: string; score: number }[] {
    return DEFAULT_COUPLING_PAIRS.map((pair) => ({
      pair,
      score: Number((this.clusterCouplingMatrix[pair] ?? 1.0).toFixed(2)),
    }));
  }

  /**
   * Computes deterministic weighted cluster consensus across all 6 clusters of the
   * 512-role specialist swarm using objective acoustic heuristics, independent provider critics, inter-role handoffs,
   * and the independent 7-axis Gemini model-critic evaluation.
   */
  public evaluateClusterConsensus(params: {
    stationId: StationGenre;
    models: HybridModel[];
    taskForce: HybridModel[];
    patch: SynthPatch;
    bpmRange: [number, number];
    swingRange: [number, number];
    decisionEval?: DecisionEvaluationInsights;
    modelTokens: ModelReasoningToken[];
    interModelHandoffs?: InterModelHandoff[];
    refinementPasses: number;
  }): { consensusScore: number; clusterVotes: ClusterConsensusVote[] } {
    const {
      stationId,
      models,
      taskForce,
      patch,
      bpmRange,
      swingRange,
      decisionEval,
      modelTokens,
      interModelHandoffs = [],
      refinementPasses,
    } = params;

    const kickHits = patch.steps.kick.filter((v) => v > 0.05).length;
    const snareHits = patch.steps.snare.filter((v) => v > 0.05).length;
    const hatHits = patch.steps.hat.filter((v) => v > 0.05).length;
    const bassNotes = patch.steps.bass.filter((v) => v !== null).length;
    const leadNotes = patch.steps.lead.filter((v) => v !== null).length;
    const chordCount = patch.steps.padChords.length;

    const bpmLocked = patch.bpm >= bpmRange[0] && patch.bpm <= bpmRange[1];
    const swingLocked = patch.swing >= swingRange[0] && patch.swing <= swingRange[1];

    const activeLfoCount = patch.lfoMatrix
      ? Object.values(patch.lfoMatrix).filter((s) => s?.enabled).length
      : 0;
    const hasWavetable = typeof patch.wavetableIndex === 'number';
    const handoffBonus = Math.min(0.035, interModelHandoffs.length * 0.008);

    const dynamicContrast = decisionEval?.dynamicContrastProb ?? 0.82;
    const djMixReadiness = decisionEval?.djMixReadinessScore ?? 0.82;

    const clusterHandoffBoost = (cluster: ModelCluster) => {
      const relevant = interModelHandoffs.filter(
        (h) => h.fromCluster === cluster || h.toCluster === cluster
      );
      if (relevant.length === 0) return 0;
      const sum = relevant.reduce((acc, h) => acc + Math.max(0.01, h.synergyBoost || 0.03), 0);
      return Math.min(0.045, sum * 0.35);
    };

    const rawClusterScores: Record<ModelCluster, { score: number; rationale: string }> = {
      Synthesis: {
        score:
          0.53 +
          (patch.filterCutoff >= 320 && patch.filterCutoff <= 6200 ? 0.13 : 0.04) +
          (patch.detuneCents >= 6 && patch.detuneCents <= 42 ? 0.11 : 0.05) +
          (patch.subLevel >= 0.35 && patch.subLevel <= 0.95 ? 0.07 : 0.02) +
          (hasWavetable ? 0.05 : 0) +
          Math.min(0.05, activeLfoCount * 0.015) +
          dynamicContrast * 0.04 +
          clusterHandoffBoost('Synthesis'),
        rationale: `${patch.osc1Wave}/${patch.osc2Wave} · WT ${Math.round((patch.wavetableIndex ?? 0.5) * 100)}% · ${activeLfoCount || 2} LFO routes · ${patch.filterCutoff}Hz`,
      },
      Harmonic: {
        score:
          (decisionEval?.melodicCohesionScore !== undefined
            ? 0.43 +
              decisionEval.melodicCohesionScore * 0.35 +
              (chordCount >= 4 ? 0.1 : 0.03) +
              (bassNotes >= 3 && leadNotes >= 3 ? 0.08 : 0.02)
            : 0.56 +
              (chordCount >= 4 ? 0.18 : 0.06) +
              (bassNotes >= 3 ? 0.12 : 0.04) +
              (leadNotes >= 3 ? 0.12 : 0.04)) + clusterHandoffBoost('Harmonic'),
        rationale: decisionEval?.melodicCohesionScore !== undefined
          ? `Cohesion ${Math.round(decisionEval.melodicCohesionScore * 100)}% · ${chordCount} pads · ${bassNotes}B/${leadNotes}L`
          : `${chordCount} pad voicings · ${bassNotes} bass / ${leadNotes} lead steps`,
      },
      Rhythm: {
        score:
          0.46 +
          (bpmLocked ? 0.14 : 0.02) +
          (swingLocked ? 0.11 : 0.03) +
          (kickHits >= 2 && snareHits >= 1 && hatHits >= 4 ? 0.14 : 0.05) +
          dynamicContrast * 0.11 +
          clusterHandoffBoost('Rhythm'),
        rationale: `${patch.bpm} BPM (${Math.round(patch.swing * 100)}% swing) · Contrast ${Math.round(dynamicContrast * 100)}% · ${kickHits}K/${snareHits}S/${hatHits}H`,
      },
      Mastering: {
        score:
          (decisionEval
            ? 0.34 +
              decisionEval.headroomSafeProb * 0.31 +
              (decisionEval.spatialClarityProb ?? 0.8) * 0.21 +
              djMixReadiness * 0.08 +
              (patch.drive <= 0.78 ? 0.04 : 0)
            : 0.65 +
              (patch.drive <= 0.72 && patch.filterResonance <= 9.5 ? 0.22 : 0.08) +
              (patch.reverbMix >= 0.2 && patch.reverbMix <= 0.8 ? 0.09 : 0.02)) +
          clusterHandoffBoost('Mastering'),
        rationale: decisionEval
          ? `Headroom ${Math.round(decisionEval.headroomSafeProb * 100)}% · Spatial ${Math.round((decisionEval.spatialClarityProb ?? 0.8) * 100)}% · Mix ${Math.round(djMixReadiness * 100)}%`
          : `Drive ${Math.round(patch.drive * 100)}% · Reverb ${Math.round(patch.reverbMix * 100)}%`,
      },
      Broadcast: {
        score:
          0.54 +
          djMixReadiness * 0.24 +
          (patch.title.length >= 4 && patch.evolutionNote.length >= 12 ? 0.14 : 0.05) +
          (modelTokens.length >= 4 ? 0.05 : 0.02) +
          clusterHandoffBoost('Broadcast'),
        rationale: `"${patch.title}" · DJ Mix Ready ${Math.round(djMixReadiness * 100)}%`,
      },
      Superintendent: {
        score:
          (decisionEval
            ? 0.41 +
              decisionEval.genreFitScore * 0.36 +
              decisionEval.confidence * 0.15 +
              handoffBonus
            : 0.78 + handoffBonus) + clusterHandoffBoost('Superintendent'),
        rationale: decisionEval
          ? `Genre Fit ${Math.round(decisionEval.genreFitScore * 100)}% · ${interModelHandoffs.length} Handoffs · ${decisionEval.recommendedFocus}`
          : `Cross-cluster convergence (${interModelHandoffs.length} inter-model handoffs)`,
      },
    };

    const clusterVotes: ClusterConsensusVote[] = ALL_CLUSTERS.map((cluster) => {
      const clusterModels = models.filter(
        (m) =>
          m.cluster === cluster &&
          (cluster === 'Superintendent' || m.assignedStation === stationId)
      );
      const avgSynergy =
        clusterModels.length > 0
          ? clusterModels.reduce((acc, m) => acc + m.synergyWeight, 0) /
            clusterModels.length
          : 1.0;

      const lead =
        taskForce.find((m) => m.cluster === cluster) ??
        clusterModels[0] ??
        models[0];

      const raw = Math.min(0.99, Math.max(0.35, rawClusterScores[cluster].score));
      const stance: ClusterConsensusVote['stance'] =
        raw < 0.74 ? 'dissenting' : refinementPasses > 0 ? 'refined' : 'approved';

      return {
        cluster,
        leadModelId: lead?.id ?? 'H-001',
        participatingCount: clusterModels.length,
        averageSynergy: Number(avgSynergy.toFixed(2)),
        agreementScore: Number(raw.toFixed(3)),
        stance,
        rationale: rawClusterScores[cluster].rationale,
      };
    });

    // Synergy-weighted swarm consensus score across all participating clusters
    let weightedSum = 0;
    let totalWeight = 0;
    for (const v of clusterVotes) {
      const w = Math.max(0.5, v.averageSynergy) * Math.max(1, v.participatingCount);
      weightedSum += v.agreementScore * w;
      totalWeight += w;
    }

    const consensusScore = Number(
      (totalWeight > 0 ? weightedSum / totalWeight : 0.75).toFixed(3)
    );

    return { consensusScore, clusterVotes };
  }

  /**
   * Continuous Self-Improvement: reinforces model synergyWeights across both the
   * active task force and coupled station cluster peers, updates cross-cluster
   * coupling weights, and adapts the station's next-cycle policy bias.
   */
  public commitCycleAndSelfImprove(params: {
    cycleNumber: number;
    stationId: StationGenre;
    models: HybridModel[];
    taskForce: HybridModel[];
    stationMemory: StationMemory;
    consensusScore: number;
    clusterVotes: ClusterConsensusVote[];
    refinementPasses: number;
    draftConsensusScore?: number;
    interactionId?: string;
    previousInteractionId?: string;
    decisionEval?: DecisionEvaluationInsights;
    interModelHandoffs?: InterModelHandoff[];
    thoughtsTokenCount?: number;
  }): SwarmConsensusTelemetry {
    const {
      cycleNumber,
      stationId,
      models,
      taskForce,
      stationMemory,
      consensusScore,
      clusterVotes,
      refinementPasses,
      draftConsensusScore,
      interactionId,
      previousInteractionId,
      decisionEval,
      interModelHandoffs = [],
      thoughtsTokenCount,
    } = params;

    if (refinementPasses > 0) {
      this.totalRefinementPasses += refinementPasses;
    }
    if (typeof thoughtsTokenCount === 'number' && thoughtsTokenCount > 0) {
      this.thinkingTokenSamples.unshift(thoughtsTokenCount);
      if (this.thinkingTokenSamples.length > 24) {
        this.thinkingTokenSamples.length = 24;
      }
    }

    const quorumMet = consensusScore >= 0.78;
    const rawDelta =
      typeof draftConsensusScore === 'number'
        ? consensusScore - draftConsensusScore
        : consensusScore - 0.74;
    const selfImprovementDelta = Number(
      Math.max(-0.08, Math.min(0.28, rawDelta)).toFixed(3)
    );

    // Track per-cluster synergy boost deltas and reinforce active + peer models
    const clusterSynergyBoosts: Partial<Record<ModelCluster, number>> = {};
    const taskForceIds = new Set(taskForce.map((m) => m.id));
    for (const vote of clusterVotes) {
      const handoffCountForCluster = interModelHandoffs.filter(
        (h) => h.fromCluster === vote.cluster || h.toCluster === vote.cluster
      ).length;
      const handoffGain = Math.min(0.014, handoffCountForCluster * 0.005);
      const clusterGain =
        (vote.agreementScore >= 0.82 ? 0.016 : vote.agreementScore >= 0.74 ? 0.008 : -0.004) +
        handoffGain;
      clusterSynergyBoosts[vote.cluster] = Number(clusterGain.toFixed(3));

      let peersUpdated = 0;
      for (const m of models) {
        if (taskForceIds.has(m.id) && m.cluster === vote.cluster) {
          const leadGain = (vote.agreementScore >= 0.8 ? 0.055 : 0.025) + handoffGain;
          m.synergyWeight = Number(
            Math.min(3.0, Math.max(0.6, m.synergyWeight + leadGain)).toFixed(2)
          );
        } else if (
          m.cluster === vote.cluster &&
          (m.cluster === 'Superintendent' || m.assignedStation === stationId) &&
          peersUpdated < 8
        ) {
          m.synergyWeight = Number(
            Math.min(3.0, Math.max(0.6, m.synergyWeight + clusterGain)).toFixed(2)
          );
          peersUpdated += 1;
        }
      }
    }

    // Update cross-cluster coupling matrix from completed inter-model handoffs
    for (const handoff of interModelHandoffs) {
      const pairKey = canonicalCouplingKey(handoff.fromCluster, handoff.toCluster);
      if (pairKey) {
        const current = this.clusterCouplingMatrix[pairKey] ?? 1.0;
        const delta = quorumMet
          ? Math.max(0.012, (handoff.synergyBoost || 0.04) * 0.45)
          : 0.006;
        this.clusterCouplingMatrix[pairKey] = Number(
          Math.min(2.5, current + delta).toFixed(3)
        );
      }
    }

    this.cumulativeSelfImprovementGain = Number(
      (this.cumulativeSelfImprovementGain + Math.max(0, selfImprovementDelta)).toFixed(4)
    );

    // Derive next-cycle adaptive policy bias from weakest 7-axis evaluation signal
    let adaptiveDirectiveBias =
      'Deepen inter-cluster counterpoint between Rhythm transients, Harmonic voice-leading, and 3D Mastering.';
    if (decisionEval) {
      const axes: { label: string; score: number; advice: string }[] = [
        {
          label: 'Dynamic Contrast',
          score: decisionEval.dynamicContrastProb ?? 0.85,
          advice:
            'Sharpen transient contrast: carve space around kick/snare pockets, expand filter envelope travel, and contrast quiet bars with peak fills.',
        },
        {
          label: 'DJ Mix Readiness',
          score: decisionEval.djMixReadinessScore ?? 0.85,
          advice:
            'Elevate DJ blend readiness: lock sub-bass mono phase, craft smoother 4-bar automation ramps, and keep phrasing cleanly quantized.',
        },
        {
          label: 'Headroom Safety',
          score: decisionEval.headroomSafeProb,
          advice:
            'Prioritize clean headroom: tame overlapping saturation/resonance peaks and keep reverb/sub-bass unmuddied.',
        },
        {
          label: '3D Spatial Clarity',
          score: decisionEval.spatialClarityProb ?? 0.85,
          advice:
            'Widen 3D HRTF separation: anchor kick/sub near center while giving leads and pads distinct azimuth/elevation orbits.',
        },
        {
          label: 'Melodic Cohesion',
          score: decisionEval.melodicCohesionScore ?? 0.85,
          advice:
            'Reinforce modal cohesion: lock bass pedal tones to expressive 7th/9th pad extensions and singing lead contours.',
        },
        {
          label: 'Genre Authenticity',
          score: decisionEval.genreFitScore,
          advice: `Focus on signature subgenre authenticity via ${decisionEval.recommendedFocus}.`,
        },
      ];
      axes.sort((a, b) => a.score - b.score);
      const weakest = axes[0];
      adaptiveDirectiveBias =
        weakest.score < 0.86
          ? `Adaptive Policy (${weakest.label} ${Math.round(weakest.score * 100)}%): ${weakest.advice}`
          : `All 7 Critic Axes Strong (${Math.round(consensusScore * 100)}%): Push bold wavetable morphs & ${decisionEval.recommendedFocus}.`;
    }
    this.stationAdaptiveBias[stationId] = adaptiveDirectiveBias;

    const policyAdjustment =
      refinementPasses > 0
        ? `2-pass chained refinement resolved dissent (${Math.round(consensusScore * 100)}% quorum) across ${interModelHandoffs.length} inter-model handoffs.`
        : decisionEval?.recommendedFocus
          ? `Quorum locked (${Math.round(consensusScore * 100)}%, ${interModelHandoffs.length} handoffs); next bias -> ${decisionEval.recommendedFocus}.`
          : `Quorum locked (${Math.round(consensusScore * 100)}%); reinforced top ${stationMemory.preferredTraits.length} memory traits.`;

    const telemetry: SwarmConsensusTelemetry = {
      cycleNumber,
      stationId,
      ...(interactionId ? { interactionId } : {}),
      ...(previousInteractionId ? { previousInteractionId } : {}),
      consensusScore,
      quorumMet,
      refinementPasses,
      participatingModelsCount: clusterVotes.reduce(
        (sum, c) => sum + c.participatingCount,
        0
      ),
      activeClusterVotes: clusterVotes,
      selfImprovementDelta,
      policyAdjustment,
      clusterSynergyBoosts,
      adaptiveDirectiveBias,
      handoffCount: interModelHandoffs.length,
      evaluatedAt: Date.now(),
    };

    this.recentConsensus.unshift(telemetry);
    if (this.recentConsensus.length > 24) {
      this.recentConsensus.length = 24;
    }

    return telemetry;
  }

  public getArchitectureSummary(models: HybridModel[]): SwarmArchitectureSummary {
    const clusterCounts: Record<ModelCluster, number> = {
      Superintendent: 0,
      Synthesis: 0,
      Harmonic: 0,
      Rhythm: 0,
      Broadcast: 0,
      Mastering: 0,
    };
    const synergyTotals: Record<ModelCluster, number> = {
      Superintendent: 0,
      Synthesis: 0,
      Harmonic: 0,
      Rhythm: 0,
      Broadcast: 0,
      Mastering: 0,
    };

    for (const m of models) {
      clusterCounts[m.cluster] = (clusterCounts[m.cluster] ?? 0) + 1;
      synergyTotals[m.cluster] = (synergyTotals[m.cluster] ?? 0) + m.synergyWeight;
    }

    const clusterAverageSynergy = {} as Record<ModelCluster, number>;
    for (const c of ALL_CLUSTERS) {
      const count = clusterCounts[c];
      clusterAverageSynergy[c] =
        count > 0 ? Number((synergyTotals[c] / count).toFixed(2)) : 1.0;
    }

    const averageConsensusScore =
      this.recentConsensus.length > 0
        ? Number(
            (
              this.recentConsensus.reduce((sum, r) => sum + r.consensusScore, 0) /
              this.recentConsensus.length
            ).toFixed(3)
          )
        : 0.86;

    const averageThinkingTokens =
      this.thinkingTokenSamples.length > 0
        ? Math.round(
            this.thinkingTokenSamples.reduce((sum, n) => sum + n, 0) /
              this.thinkingTokenSamples.length
          )
        : undefined;

    return {
      totalModels: models.length,
      clusterCounts,
      clusterAverageSynergy,
      averageConsensusScore,
      cumulativeSelfImprovementGain: Number(
        this.cumulativeSelfImprovementGain.toFixed(4)
      ),
      interactionChains: { ...this.interactionChains },
      recentConsensus: this.recentConsensus.slice(0, 12),
      clusterCouplingScores: this.getClusterCouplingScores(),
      adaptiveDirectiveBias: { ...this.stationAdaptiveBias },
      totalRefinementPasses: this.totalRefinementPasses,
      ...(averageThinkingTokens !== undefined ? { averageThinkingTokens } : {}),
      modelStack: {
        orchestration: `${getModelRoute('composition').primary} (task-routed multi-pass)`,
        reasoningDepth: `${getModelRoute('composition').thinkingLevel.toUpperCase()} thinking + peer handoffs`,
        critic: process.env.AETHERIS_AI_COUNCIL_ENABLED === 'true' ? `${getModelRoute('evaluation').primary} + ${process.env.AETHERIS_AI_COUNCIL_MODEL?.trim() || 'gemini-4-argon'} (parallel independent critic council)` : `${getModelRoute('evaluation').primary} (single-model critic)`,
        embeddings: 'gemini-embedding-2',
        voice: 'gemini-3.8-flash-tts',
      },
    };
  }
}
