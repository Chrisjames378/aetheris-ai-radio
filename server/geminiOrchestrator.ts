import { GoogleGenAI, Type } from '@google/genai';
import {
  BroadcastLine,
  DecisionEvaluationInsights,
  EvolutionLogEntry,
  EvolutionReasoningInsights,
  GeminiVoiceName,
  HybridModel,
  InterModelHandoff,
  LfoRoutingMatrix,
  LfoWaveform,
  ModelCluster,
  ModelReasoningToken,
  MultiModelProductionStage,
  SegmentType,
  SpatialSoundscapeConfig,
  StationGenre,
  StationGenreSpec,
  StationMemory,
  StationState,
  SwarmConsensusTelemetry,
  SynthPatch,
} from '../src/types/radio.ts';
import {
  LFO_WAVEFORMS,
  describeWavetableFrame,
  getDefaultLfoMatrixForGenre,
  getDefaultWavetableIndexForGenre,
} from '../src/audio/lfoMatrixConfig.ts';
import {
  getDefaultSpatialForGenre,
  sanitizeStemSpatial,
} from '../src/audio/spatialConfig.ts';
import { SwarmSuperintendent } from './swarmSuperintendent.ts';
import {
  AiTaskExecution,
  createAiTaskExecution,
  isAiExecutionLimitError,
} from './aiExecution.ts';
import {
  AiTask,
  coolDownModel,
  getAiModelTelemetry,
  getModelRoute,
  getModelCandidates,
  isModelTemporarilyUnavailable,
  recordModelAttempt,
  resolveThinkingLevel,
} from './modelRouter.ts';

let cachedApiKey = '';
let cachedDefaultAi: GoogleGenAI | null = null;
let cachedV1BetaAi: GoogleGenAI | null = null;

function getGeminiClients(): { ai: GoogleGenAI; v1betaAi: GoogleGenAI } {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured in environment secrets. Please set it in Settings > Secrets.'
    );
  }
  if (apiKey !== cachedApiKey || !cachedDefaultAi || !cachedV1BetaAi) {
    cachedApiKey = apiKey;
    cachedDefaultAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedV1BetaAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return { ai: cachedDefaultAi, v1betaAi: cachedV1BetaAi };
}

const embeddingCache = new Map<string, number[]>();

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom > 0 ? dot / denom : 0;
}



export interface ParsedGeminiError {
  statusCode: number;
  message: string;
  isQuotaExhausted: boolean;
  isTransientUnavailable: boolean;
  retryAfterMs?: number;
}

function extractEmbeddedApiMessage(raw: string): string | null {
  const jsonStart = raw.indexOf('{');
  if (jsonStart === -1) return null;
  try {
    const parsed = JSON.parse(raw.slice(jsonStart)) as {
      error?: { message?: string; code?: number; status?: string };
      message?: string;
    };
    return parsed?.error?.message || parsed?.message || null;
  } catch {
    return null;
  }
}

export function parseGeminiError(err: unknown): ParsedGeminiError {
  const raw = err instanceof Error ? err.message : String(err || 'Unknown Gemini API error');
  const lower = raw.toLowerCase();
  const isQuota =
    raw.includes('429') ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    lower.includes('quota');

  if (isQuota) {
    let retryAfterMs: number | undefined;
    const retryMatch = raw.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
    if (retryMatch) {
      retryAfterMs = Number(retryMatch[1]) * 1000;
    }
    return {
      statusCode: 429,
      isQuotaExhausted: true,
      isTransientUnavailable: false,
      retryAfterMs,
      message:
        'Gemini API quota window reached. Autonomous synthesis will resume automatically after cooldown.',
    };
  }

  const isTransient =
    raw.includes('503') ||
    raw.includes('502') ||
    raw.includes('504') ||
    raw.includes('UNAVAILABLE') ||
    raw.includes('DEADLINE_EXCEEDED') ||
    lower.includes('high demand') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('overloaded');

  if (isTransient) {
    return {
      statusCode: 503,
      isQuotaExhausted: false,
      isTransientUnavailable: true,
      message:
        'Gemini model is experiencing temporary high demand. Please retry in a few seconds.',
    };
  }

  if (raw.includes('403') || raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID')) {
    return {
      statusCode: 403,
      isQuotaExhausted: false,
      isTransientUnavailable: false,
      message: 'Gemini API key is missing or invalid. Please check Settings > Secrets.',
    };
  }

  const extracted = extractEmbeddedApiMessage(raw);
  const cleanMsg = extracted || raw;
  return {
    statusCode: 500,
    isQuotaExhausted: false,
    isTransientUnavailable: false,
    message: cleanMsg.length > 220 ? `${cleanMsg.slice(0, 220)}...` : cleanMsg,
  };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface InteractionJsonResult {
  rawText: string;
  thoughtTrace: string;
  interactionId?: string;
  thoughtsTokenCount?: number;
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
  modelUsed: string;
  thinkingLevelUsed: 'xhigh' | 'high' | 'medium' | 'low' | 'minimal';
}

function extractInteractionOutput(interaction: {
  id?: string;
  output_text?: string | null;
  steps?: Array<{
    type?: string;
    summary?: Array<{ type?: string; text?: string }>;
    content?: Array<{ type?: string; text?: string }>;
  }>;
  usage?: { total_reasoning_tokens?: number; total_thought_tokens?: number };
}): { rawText: string; thoughtTrace: string; thoughtsTokenCount?: number } {
  const steps = Array.isArray(interaction.steps) ? interaction.steps : [];
  const thoughtTrace = steps
    .filter((s) => s.type === 'thought')
    .map((s) =>
      (s.summary ?? [])
        .map((c) => c.text ?? '')
        .join('')
        .trim()
    )
    .filter(Boolean)
    .join('\n\n');

  let combinedOutput = '';
  for (const s of steps) {
    if (s.type === 'model_output') {
      const textPart = s.content?.find((c) => c.type === 'text');
      if (textPart?.text) {
        combinedOutput += textPart.text;
      }
    }
  }

  const rawText = (combinedOutput || interaction.output_text || '{}').trim();
  const thoughtsTokenCount =
    interaction.usage?.total_reasoning_tokens ??
    interaction.usage?.total_thought_tokens;

  return { rawText, thoughtTrace, thoughtsTokenCount };
}

function interactionUsage(interaction: unknown) {
  const usage = (interaction as { usage?: {
    total_input_tokens?: number;
    total_output_tokens?: number;
    total_tokens?: number;
  } })?.usage;
  if (!usage) return undefined;
  return {
    inputTokens: usage.total_input_tokens,
    outputTokens: usage.total_output_tokens,
    totalTokens: usage.total_tokens,
  };
}

async function createInteractionJsonWithFallback(
  ai: GoogleGenAI,
  input: string,
  config: {
    task?: AiTask;
    stationId?: string;
    execution?: AiTaskExecution;
    preferredModel?: string;
    systemInstruction?: string;
    responseSchema: Record<string, unknown>;
    previousInteractionId?: string;
    thinkingLevel?: 'low' | 'medium' | 'high' | 'xhigh' | 'minimal';
  }
): Promise<InteractionJsonResult> {
  const ownsExecution = !config.execution;
  const execution = config.execution ?? createAiTaskExecution(config.task ?? 'composition', config.stationId ?? 'unknown');
  try {
    return await createInteractionJsonWithFallbackUsingExecution(ai, input, {
      ...config,
      execution,
    });
  } finally {
    if (ownsExecution) execution.dispose();
  }
}

async function createInteractionJsonWithFallbackUsingExecution(
  ai: GoogleGenAI,
  input: string,
  config: {
    task?: AiTask;
    stationId?: string;
    execution: AiTaskExecution;
    preferredModel?: string;
    systemInstruction?: string;
    responseSchema: Record<string, unknown>;
    previousInteractionId?: string;
    thinkingLevel?: 'low' | 'medium' | 'high' | 'xhigh' | 'minimal';
  }
): Promise<InteractionJsonResult> {
  const task = config.task ?? 'composition';
  const execution = config.execution;
  const route = getModelRoute(task);
  const requestedThinking = config.thinkingLevel ?? route.thinkingLevel;
  const modelCandidates = getModelCandidates(task, config.preferredModel);
  let lastError: unknown = null;

  for (const model of modelCandidates) {
    const modelThinking = resolveThinkingLevel(model, requestedThinking);
    const maxOutputTokens =
      model.includes('gemini-4-carbon') || model.includes('gemini-4-argon')
        ? 32768
        : 65536;
    const invokeInteraction = (previousId?: string, thinking = modelThinking) =>
      execution.runProviderCall(
        task,
        model,
        maxOutputTokens,
        ({ signal, maxOutputTokens: budgetedOutputTokens }) =>
          ai.interactions.create({
            model,
            input,
            ...(config.systemInstruction ? { system_instruction: config.systemInstruction } : {}),
            ...(previousId ? { previous_interaction_id: previousId } : {}),
            response_format: config.responseSchema,
            generation_config: {
              max_output_tokens: budgetedOutputTokens ?? maxOutputTokens,
              thinking_level: thinking as 'low' | 'medium' | 'high' | 'minimal',
            },
          }, { signal, retries: { strategy: 'none' } }),
        interactionUsage
      );

    const telemetry = getAiModelTelemetry().models.find((entry) => entry.modelId === model);
    if (telemetry?.cooldownUntil) continue;

    let usedPreviousId = Boolean(config.previousInteractionId && model === route.primary);
    for (let attempt = 0; attempt < 2; attempt++) {
      const startedAt = Date.now();
      try {
        let interaction;
        try {
          interaction = await invokeInteraction(
            usedPreviousId ? config.previousInteractionId : undefined
          );
        } catch (firstError) {
          const message = firstError instanceof Error ? firstError.message : String(firstError);
          if (usedPreviousId && /previous_interaction|interaction.*(expired|not found)/i.test(message)) {
            usedPreviousId = false;
            interaction = await invokeInteraction();
          } else {
            throw firstError;
          }
        }

        recordModelAttempt(model, task, 'success', Date.now() - startedAt);
        return {
          ...extractInteractionOutput(interaction as never),
          usage: interactionUsage(interaction),
          interactionId: interaction.id,
          modelUsed: model,
          thinkingLevelUsed: modelThinking,
        };
      } catch (err) {
        if (isAiExecutionLimitError(err)) throw err;
        lastError = err;
        recordModelAttempt(model, task, 'failure', Date.now() - startedAt, parseGeminiError(err).message);
        const parsed = parseGeminiError(err);
        const modelMissing = isModelTemporarilyUnavailable(err);

        if (parsed.isQuotaExhausted) {
          const cooldownMs = Math.min(
            60 * 60 * 1000,
            Math.max(5 * 60 * 1000, parsed.retryAfterMs ?? 15 * 60 * 1000)
          );
          coolDownModel(model, cooldownMs, 'Quota exhausted; temporarily routing to fallback model.');
          console.warn(`[AI router] ${task}: ${model} quota exhausted; trying next model.`);
          break;
        }

        if (parsed.isTransientUnavailable) {
          coolDownModel(model, 90 * 1000, 'Temporary provider/model outage.');
          if (attempt === 0) {
            await sleep(500, execution.signal);
            continue;
          }
          console.warn(`[AI router] ${task}: ${model} unavailable; trying next model.`);
          break;
        }

        if (modelMissing) {
          coolDownModel(model, 30 * 60 * 1000, 'Model unavailable or not enabled for this API project.');
          console.warn(`[AI router] ${task}: ${model} is unavailable; trying next model.`);
          break;
        }

        const rawMessage = err instanceof Error ? err.message : String(err);
        if (
          attempt === 0 &&
          /thinking.?level|thinking level/i.test(rawMessage) &&
          modelThinking !== 'high'
        ) {
          const retryStartedAt = Date.now();
          try {
            const retry = await invokeInteraction(undefined, 'high');
            recordModelAttempt(model, task, 'success', Date.now() - retryStartedAt);
            return {
              ...extractInteractionOutput(retry as never),
              usage: interactionUsage(retry),
              interactionId: retry.id,
              modelUsed: model,
              thinkingLevelUsed: 'high',
            };
          } catch (retryError) {
            if (isAiExecutionLimitError(retryError)) throw retryError;
            lastError = retryError;
            const retryParsed = parseGeminiError(retryError);
            recordModelAttempt(model, task, 'failure', Date.now() - retryStartedAt, retryParsed.message);
            if (retryParsed.isQuotaExhausted || retryParsed.isTransientUnavailable ||
                isModelTemporarilyUnavailable(retryError)) {
              coolDownModel(model, retryParsed.isQuotaExhausted ? 15 * 60 * 1000 : 90 * 1000, retryParsed.message);
              break;
            }
            throw retryError;
          }
        }

        throw err;
      }
    }
  }

  if (lastError) {
    const parsed = parseGeminiError(lastError);
    throw new Error(
      `All configured AI models failed for task "${task}". Last provider response: ${parsed.message}`
    );
  }
  throw new Error(
    `No AI model is currently available for task "${task}". Check model access, quota and Gemini API configuration.`
  );
}

const GENRE_SPEC: Record<
  StationGenre,
  {
    bpmRange: [number, number];
    swingRange: [number, number];
    aesthetic: string;
    rhythmHint: string;
  }
> = {
  witchhouse: {
    bpmRange: [65, 84],
    swingRange: [0.0, 0.08],
    aesthetic:
      'Dark, heavy, nocturnal WitchHouse. Slow detuned reese bass, ominous harmonic minor / Phrygian melodies, sparse massive kick, crisp gated snare on step 8, haunting sustained pads.',
    rhythmHint:
      'Keep kicks sparse (steps 0, 6, 10), snare heavy on step 8 (0-indexed), eerie hi-hat rolls.',
  },
  wave: {
    bpmRange: [104, 124],
    swingRange: [0.0, 0.05],
    aesthetic:
      'Atmospheric Wave music. Emotional wide supersaw leads, deep 808 sub bass, crisp snare on step 8, rapid trap hi-hat subdivisions, cavernous delay and reverb.',
    rhythmHint:
      'Syncopated 808 kick pattern (e.g. 0, 6, 10, 14), strong snare on step 8, expressive rolling hats.',
  },
  future_garage: {
    bpmRange: [126, 138],
    swingRange: [0.14, 0.24],
    aesthetic:
      'Nocturnal UK Future Garage. Swung 2-step beat, warm sub bass, emotional resonant chord stabs, vinyl/rain noise atmosphere, delicate syncopated melodic fragments.',
    rhythmHint:
      '2-step kick (steps 0, 6 or 10, 13), crisp rim/snare on steps 4 and 12 with subtle ghost hits, swung hats.',
  },
  progressive_trance: {
    bpmRange: [128, 138],
    swingRange: [0.0, 0.0],
    aesthetic:
      'Uplifting & hypnotic Progressive Trance. Driving 4-on-the-floor kick (steps 0, 4, 8, 12), rolling 16th-note bassline, soaring evolving arpeggiated lead, automated filter sweep.',
    rhythmHint:
      '4-on-the-floor kick on 0, 4, 8, 12; offbeat open hats on 2, 6, 10, 14; rolling 16th-note bass.',
  },
};

export interface SuperintendentCycleResult {
  patch: SynthPatch;
  superintendentDirective: string;
  improvementSummary: string;
  parameterDeltas: string[];
  topic: string;
  dialogueLines: BroadcastLine[];
  reasoningInsights: EvolutionReasoningInsights;
  consensusTelemetry: SwarmConsensusTelemetry;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function normalizeSteps(
  raw: number[],
  length: number,
  min: number,
  max: number
): number[] {
  const out: number[] = [];
  for (let i = 0; i < length; i++) {
    const val = Number(raw?.[i] ?? 0);
    out.push(Number.isFinite(val) ? clamp(val, min, max) : 0);
  }
  return out;
}

function normalizeNoteSteps(
  raw: (number | null)[],
  length: number
): (number | null)[] {
  const out: (number | null)[] = [];
  for (let i = 0; i < length; i++) {
    const val = raw?.[i];
    if (val === null || val === undefined || Number(val) < 0) {
      out.push(null);
    } else {
      const n = Math.round(Number(val));
      out.push(Number.isFinite(n) ? clamp(n, 0, 15) : null);
    }
  }
  return out;
}

function normalizePadChords(
  raw: unknown,
  fallback: number[][]
): number[][] {
  if (!Array.isArray(raw) || raw.length < 4) return fallback;
  const cleaned = raw
    .slice(0, 8)
    .map((chord) => {
      if (!Array.isArray(chord) || chord.length === 0) return null;
      const notes = chord
        .slice(0, 4)
        .map((n) => clamp(Math.round(Number(n) || 0), 0, 14));
      return notes.length >= 3 ? notes : null;
    })
    .filter((c): c is number[] => c !== null);
  return cleaned.length >= 4 ? cleaned : fallback;
}

function buildScaledCurve(
  shape: string,
  baseNorm: number,
  swing: number
): number[] {
  return Array.from({ length: 64 }, (_, i) => {
    const x = i / 63;
    let val = baseNorm;
    if (shape === 'ramp_up') {
      val = clamp(baseNorm * (1 - swing * 0.65) + x * swing, 0.06, 0.94);
    } else if (shape === 'wave') {
      val = clamp(baseNorm + Math.sin((i / 16) * Math.PI * 2) * swing * 0.75, 0.06, 0.94);
    } else if (shape === 'gate') {
      const barStep = i % 16;
      val =
        barStep % 4 === 0 || barStep >= 12
          ? clamp(baseNorm + swing * 0.7, 0.08, 0.94)
          : clamp(baseNorm - swing * 0.45, 0.05, 0.9);
    } else {
      val = clamp(baseNorm * 0.72 + Math.sin(x * Math.PI) * swing, 0.06, 0.94);
    }
    return Number(val.toFixed(3));
  });
}

function buildFilterAutomationCurve(
  shape: string,
  filterCutoff: number
): number[] {
  const minHz = 240;
  const maxHz = 6500;
  const baseNorm = clamp(
    Math.log(clamp(filterCutoff, minHz, maxHz) / minHz) / Math.log(maxHz / minHz),
    0.05,
    0.95
  );
  return buildScaledCurve(shape, baseNorm, 0.36);
}

function buildMultiLaneAutomation(
  shape: string,
  filterCutoff: number,
  lfoDepth: number,
  drive: number,
  filterResonance: number
) {
  const lfoNorm = clamp(lfoDepth / 1600, 0.08, 0.9);
  const driveNorm = clamp(drive / 0.85, 0.08, 0.88);
  const resNorm = clamp((filterResonance - 0.5) / 11.5, 0.08, 0.85);
  return {
    filterCutoff: {
      id: 'filterCutoff' as const,
      enabled: true,
      points: buildFilterAutomationCurve(shape, filterCutoff),
    },
    lfoDepth: {
      id: 'lfoDepth' as const,
      enabled: true,
      points: buildScaledCurve(shape === 'gate' ? 'wave' : shape, lfoNorm, 0.25),
    },
    drive: {
      id: 'drive' as const,
      enabled: true,
      points: buildScaledCurve(shape === 'ramp_up' ? 'swell' : shape, driveNorm, 0.18),
    },
    filterResonance: {
      id: 'filterResonance' as const,
      enabled: true,
      points: buildScaledCurve('wave', resNorm, 0.16),
    },
  };
}

async function retrieveSemanticMemoryMatches(
  ai: GoogleGenAI,
  station: StationState,
  stationMemory: StationMemory,
  recentStationLogs: EvolutionLogEntry[],
  listenerPrompt?: string,
  adaptiveBias?: string,
  reactionSummary?: string,
  execution?: AiTaskExecution
): Promise<{ contextSummary: string; matchedLabels: string[] }> {
  const candidates: { key: string; label: string; text: string }[] = [];

  for (const p of stationMemory.topRatedPatches.slice(0, 6)) {
    candidates.push({
      key: `patch:${p.patchId}`,
      label: `${p.title} (+${p.netScore})`,
      text: `${station.genreLabel} top rated patch "${p.title}" BPM ${p.bpm}, cutoff ${p.filterCutoff}Hz, detune ${p.detuneCents}c, oscillators ${p.oscSignature}, score +${p.netScore}`,
    });
  }

  for (const log of recentStationLogs.slice(0, 8)) {
    candidates.push({
      key: `cycle:${log.cycleNumber}`,
      label: `C#${log.cycleNumber} ${log.newPatchTitle}`,
      text: `${station.genreLabel} cycle #${log.cycleNumber} "${log.newPatchTitle}": ${log.superintendentDirective} — ${log.improvementSummary} (${log.parameterDeltas.join(', ')})`,
    });
  }

  if (candidates.length === 0) {
    return { contextSummary: 'None yet', matchedLabels: [] };
  }

  const traitHint = stationMemory.preferredTraits.slice(0, 3).join('; ');
  const queryParts = [
    `${station.genreLabel} synthesis evolution from "${station.currentPatch.title}" (${station.currentPatch.bpm} BPM, ${station.currentPatch.filterCutoff}Hz, topic "${station.currentTopic}")`,
    listenerPrompt ? `Listener prompt: ${listenerPrompt}` : '',
    traitHint ? `Preferred traits: ${traitHint}` : '',
    adaptiveBias ? `Swarm policy: ${adaptiveBias}` : '',
    reactionSummary ? `Audience pulse: ${reactionSummary}` : '',
  ].filter(Boolean);
  const queryText = queryParts.join('. ');

  try {
    const missingTexts: { index: number; key: string; text: string }[] = [];
    candidates.forEach((c, idx) => {
      if (!embeddingCache.has(c.key)) {
        missingTexts.push({ index: idx, key: c.key, text: c.text });
      }
    });

    const contentsToEmbed = [queryText, ...missingTexts.map((m) => m.text)];
    const activeExecution = execution ?? createAiTaskExecution('composition', station.id);
    const embedRes = await activeExecution.runProviderCall(
      'embedding',
      'gemini-embedding-2',
      null,
      ({ signal }) => ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: contentsToEmbed,
        config: { abortSignal: signal },
      }),
      () => ({ inputCharacters: contentsToEmbed.reduce((sum, text) => sum + text.length, 0) })
    );

    const vectors = embedRes.embeddings ?? [];
    const queryVec = vectors[0]?.values;
    if (!queryVec || queryVec.length === 0) {
      return { contextSummary: 'None yet', matchedLabels: [] };
    }

    missingTexts.forEach((m, offset) => {
      const vec = vectors[offset + 1]?.values;
      if (vec && vec.length > 0) {
        if (embeddingCache.size >= 240) {
          const oldestKey = embeddingCache.keys().next().value;
          if (oldestKey) embeddingCache.delete(oldestKey);
        }
        embeddingCache.set(m.key, vec);
      }
    });

    const scored = candidates
      .map((c) => {
        const vec = embeddingCache.get(c.key);
        const sim = vec ? cosineSimilarity(queryVec, vec) : -1;
        return { ...c, sim };
      })
      .filter((item) => item.sim > 0)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, 3);

    if (scored.length === 0) {
      return { contextSummary: 'None yet', matchedLabels: [] };
    }

    return {
      contextSummary: scored
        .map((s) => `${s.label} [sim ${s.sim.toFixed(2)}]`)
        .join(' | '),
      matchedLabels: scored.map((s) => s.label),
    };
  } catch (err) {
    if (isAiExecutionLimitError(err)) throw err;
    console.warn('Semantic memory embedding skipped:', parseGeminiError(err).message);
    return { contextSummary: 'None yet', matchedLabels: [] };
  }
}

async function evaluatePatchWithDecisionsApi(
  ai: GoogleGenAI,
  station: StationState,
  patch: SynthPatch,
  spec: { bpmRange: [number, number]; swingRange: [number, number]; aesthetic: string },
  execution?: AiTaskExecution
): Promise<DecisionEvaluationInsights | undefined> {
  const activeLfoRoutes = patch.lfoMatrix
    ? Object.entries(patch.lfoMatrix)
        .filter(([, cfg]) => cfg?.enabled)
        .map(([dest, cfg]) => `${dest}:${cfg?.amount ?? 0}`)
    : [];

  const payload = {
    station: station.genreLabel,
    targetBpmRange: spec.bpmRange,
    targetSwingRange: spec.swingRange,
    genreAesthetic: spec.aesthetic,
    patch: {
      title: patch.title,
      bpm: patch.bpm,
      swing: patch.swing,
      oscillators: `${patch.osc1Wave}/${patch.osc2Wave}`,
      wavetableIndex: patch.wavetableIndex ?? 0.5,
      activeLfoRoutes,
      detuneCents: patch.detuneCents,
      subLevel: patch.subLevel,
      filterType: patch.filterType,
      filterCutoffHz: patch.filterCutoff,
      filterResonance: patch.filterResonance,
      lfoDepth: patch.lfoDepth,
      drive: patch.drive,
      reverbMix: patch.reverbMix,
      delayMix: patch.delayMix,
      activeKickSteps: patch.steps.kick.filter((v) => v > 0.05).length,
      activeSnareSteps: patch.steps.snare.filter((v) => v > 0.05).length,
      activeHatSteps: patch.steps.hat.filter((v) => v > 0.05).length,
      activeBassNotes: patch.steps.bass.filter((v) => v !== null).length,
      activeLeadNotes: patch.steps.lead.filter((v) => v !== null).length,
      padChordCount: patch.steps.padChords.length,
      automationLanes: Object.keys(patch.automation || {}),
      spatial: patch.spatial,
    },
  };

  const prompt = `Evaluate this radio SynthPatch as an independent audio-production critic.
Return numeric scores from 0.0 to 1.0, not percentages.
Assess genre fit against the supplied style and BPM/swing ranges; melodic cohesion across bass, lead and pads; DJ-mix readiness; clipping/headroom safety; 3D spatial separation; and rhythmic dynamic contrast.
Choose exactly one next focus from: harmonic_depth, rhythmic_pocket, spatial_width, timbral_drive.
Be conservative: do not claim measured audio properties from metadata alone. Estimate risks from the patch parameters and explicitly treat these as model assessments rather than physical measurements.
Input:
${JSON.stringify(payload)}`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      genreFitScore: { type: Type.NUMBER },
      headroomSafeProb: { type: Type.NUMBER },
      spatialClarityProb: { type: Type.NUMBER },
      melodicCohesionScore: { type: Type.NUMBER },
      dynamicContrastProb: { type: Type.NUMBER },
      djMixReadinessScore: { type: Type.NUMBER },
      recommendedFocus: { type: Type.STRING },
      confidence: { type: Type.NUMBER },
    },
    required: [
      'genreFitScore',
      'headroomSafeProb',
      'spatialClarityProb',
      'melodicCohesionScore',
      'dynamicContrastProb',
      'djMixReadinessScore',
      'recommendedFocus',
      'confidence',
    ],
  };

  try {
    const councilEnabled = process.env.AETHERIS_AI_COUNCIL_ENABLED === 'true';
    const secondModel = process.env.AETHERIS_AI_COUNCIL_MODEL?.trim() || 'gemini-4-argon';
    const requests = [
      createInteractionJsonWithFallback(ai, prompt, {
        task: 'evaluation',
        stationId: station.id,
        execution,
        thinkingLevel: 'medium',
        responseSchema,
      }),
    ];

    // Run a genuinely independent second model in parallel. Each model call
    // is tracked separately and has its own quota/outage fallback chain.
    if (councilEnabled && secondModel !== getModelRoute('evaluation').primary) {
      requests.push(
        createInteractionJsonWithFallback(ai, prompt, {
          task: 'evaluation',
          stationId: station.id,
          execution,
          preferredModel: secondModel,
          thinkingLevel: 'medium',
          responseSchema,
        })
      );
    }

    const settled = await Promise.allSettled(requests);
    const executionLimit = settled.find(
      (entry): entry is PromiseRejectedResult =>
        entry.status === 'rejected' && isAiExecutionLimitError(entry.reason)
    );
    if (executionLimit?.status === 'rejected') throw executionLimit.reason;
    const successful = settled
      .filter((entry): entry is PromiseFulfilledResult<InteractionJsonResult> => entry.status === 'fulfilled')
      .map((entry) => entry.value)
      .filter((entry) => Boolean(entry.rawText));

    if (successful.length === 0) {
      const failed = settled.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected');
      throw failed?.reason ?? new Error('No AI critic returned a structured assessment.');
    }

    const assessments = successful.flatMap((result) => {
      try {
        return [JSON.parse(result.rawText) as Record<string, unknown>];
      } catch {
        console.warn(`[AI council] Ignoring invalid structured response from ${result.modelUsed}.`);
        return [];
      }
    });
    if (assessments.length === 0) {
      throw new Error('AI critic responses did not contain valid structured JSON.');
    }
    const scoreKeys = [
      'genreFitScore',
      'headroomSafeProb',
      'spatialClarityProb',
      'melodicCohesionScore',
      'dynamicContrastProb',
      'djMixReadinessScore',
      'confidence',
    ];
    const score = (key: string, fallback = 0.5) => {
      const values = assessments
        .map((assessment) => Number(assessment[key]))
        .filter((value) => Number.isFinite(value))
        .map((value) => clamp(value, 0, 1));
      if (values.length === 0) return fallback;
      return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(3));
    };

    const focusVotes = new Map<string, number>();
    for (const assessment of assessments) {
      const focus = String(assessment.recommendedFocus ?? 'timbral_drive');
      focusVotes.set(focus, (focusVotes.get(focus) ?? 0) + 1);
    }
    const focus = [...focusVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'timbral_drive';
    const focusLabels: Record<string, string> = {
      harmonic_depth: 'Harmonic Depth',
      rhythmic_pocket: 'Rhythmic Pocket',
      spatial_width: 'Spatial 3D Width',
      timbral_drive: 'Timbral & Wavetable Motion',
    };

    let disagreement = 0;
    if (assessments.length > 1) {
      const deviations: number[] = [];
      for (const key of scoreKeys) {
        const values = assessments
          .map((assessment) => Number(assessment[key]))
          .filter((value) => Number.isFinite(value));
        if (values.length > 1) {
          deviations.push(Math.max(...values) - Math.min(...values));
        }
      }
      disagreement = deviations.length
        ? deviations.reduce((sum, value) => sum + value, 0) / deviations.length
        : 0;
    }
    const councilAgreement = Number(clamp(1 - disagreement, 0, 1).toFixed(3));
    const calibratedConfidence = Number(
      clamp(score('confidence') * (0.8 + councilAgreement * 0.2), 0, 1).toFixed(3)
    );
    const modelNames = [...new Set(successful.map((result) => result.modelUsed))];

    return {
      modelUsed: modelNames.length > 1
        ? `${modelNames.join(' + ')} (${modelNames.length}-model council)`
        : modelNames[0],
      genreFitScore: score('genreFitScore'),
      headroomSafeProb: score('headroomSafeProb'),
      spatialClarityProb: score('spatialClarityProb'),
      melodicCohesionScore: score('melodicCohesionScore'),
      dynamicContrastProb: score('dynamicContrastProb'),
      djMixReadinessScore: score('djMixReadinessScore'),
      recommendedFocus: focusLabels[focus] ?? focusLabels.timbral_drive,
      confidence: calibratedConfidence,
    };
  } catch (err) {
    if (isAiExecutionLimitError(err)) throw err;
    console.warn('Model-based patch evaluation skipped:', parseGeminiError(err).message);
    return undefined;
  }
}

const DEFAULT_DYNAMIC_SPEC: StationGenreSpec = {
  bpmRange: [108, 140],
  swingRange: [0.0, 0.18],
  aesthetic:
    'Underground electronic radio synthesis balancing clean sub-harmonic anchor, rich polyphonic pads, and intricate stereo lead phrasing.',
  rhythmHint:
    'Sculpt an articulate electronic kick/snare/hat pocket with clear transient contrast.',
};

function resolveStationSpec(station: StationState): StationGenreSpec {
  if (station.genreSpec) return station.genreSpec;
  if (GENRE_SPEC[station.id]) return GENRE_SPEC[station.id];
  return {
    ...DEFAULT_DYNAMIC_SPEC,
    aesthetic: `${station.genreLabel}. ${station.description}`,
  };
}

async function runSuperintendentCycleWithExecution(
  station: StationState,
  taskForce: HybridModel[],
  allModels: HybridModel[],
  swarm: SwarmSuperintendent,
  totalCyclesCompleted: number,
  stationMemory: StationMemory,
  recentStationLogs: EvolutionLogEntry[],
  listenerPrompt: string | undefined,
  consensusThreshold: number,
  reactionSummary: string | undefined,
  execution: AiTaskExecution
): Promise<SuperintendentCycleResult> {
  const { ai } = getGeminiClients();
  const spec = resolveStationSpec(station);
  const [hostA, hostB] = station.hosts;
  const previousInteractionId = swarm.getPreviousInteractionId(station.id);
  const adaptivePolicyBias = swarm.getAdaptiveDirectiveBias(station.id);
  const couplingScoresText = swarm
    .getClusterCouplingScores()
    .map((c) => `${c.pair} (${c.score.toFixed(2)}x)`)
    .join(', ');

  const semanticRecall = await retrieveSemanticMemoryMatches(
    ai,
    station,
    stationMemory,
    recentStationLogs,
    listenerPrompt,
    adaptivePolicyBias,
    reactionSummary,
    execution
  );

  const taskForceSummary = taskForce
    .map(
      (m) =>
        `${m.id} (${m.codename}, ${m.cluster}, synergy=${m.synergyWeight.toFixed(2)}: ${m.specialty})`
    )
    .join('; ');

  const topPatchesText =
    stationMemory.topRatedPatches.length > 0
      ? stationMemory.topRatedPatches
          .slice(0, 4)
          .map(
            (p) =>
              `"${p.title}" (score +${p.netScore}, ${p.bpm} BPM, ${p.filterCutoff}Hz, ${p.detuneCents}c, ${p.oscSignature})`
          )
          .join('; ')
      : 'None yet (baseline cycles)';

  const recentCyclesText =
    recentStationLogs.length > 0
      ? recentStationLogs
          .slice(0, 3)
          .map((l) => {
            const net = (l.votes?.up ?? 0) - (l.votes?.down ?? 0);
            return `Cycle #${l.cycleNumber} "${l.newPatchTitle}" [listener score: ${net >= 0 ? `+${net}` : net}] -> ${l.improvementSummary}`;
          })
          .join(' | ')
      : 'First cycle on this frequency';

  const currentTrackScore =
    (station.currentTrackVotes?.up ?? 0) - (station.currentTrackVotes?.down ?? 0);

  const systemInstruction = `You are the Superintendent of a 512-model AI Hybrid Collective running live internet radio stations and real-time Web Audio synthesizers.
Every cycle, your 6 specialist clusters (Rhythm, Harmonic, Synthesis, Mastering, Broadcast, Superintendent) perform real inter-model critique & handoff collaboration—passing concrete proposals between clusters so the combined swarm clearly beats any single isolated model.
Keep all dialogue natural, grounded, articulate, and engaging—like real late-night underground electronic radio hosts discussing music, culture, technology, philosophy, or listener prompts while introducing the custom synth track they just evolved.
Never use clichés like "As an AI". Speak concisely: 2 to 4 short conversational lines between the two hosts (${hostA.name} and ${hostB.name}); occasional subtle spoken cues like <breath> or |mhm| are welcome when natural.`;

  const userPrompt = `Station: ${station.name} (${station.frequency}) — Genre: ${station.genreLabel}
Genre Synthesis Rules: ${spec.aesthetic}
Rhythm Hint: ${spec.rhythmHint}
BPM Range: ${spec.bpmRange[0]} to ${spec.bpmRange[1]}
Swing Range: ${spec.swingRange[0]} to ${spec.swingRange[1]}

Current Collective Cycle: #${totalCyclesCompleted + 1}
Collaborating Task Force from the 512 Collective: ${taskForceSummary}
Cross-Cluster Coupling Matrix: ${couplingScoresText}
Adaptive Swarm Policy Bias: ${adaptivePolicyBias}
Live Crowd Reaction Pulse: ${reactionSummary || 'Balanced nocturnal listening flow'}
Previous Patch Title: "${station.currentPatch.title}" (BPM: ${station.currentPatch.bpm}, Cutoff: ${station.currentPatch.filterCutoff}Hz, Detune: ${station.currentPatch.detuneCents}c, Osc: ${station.currentPatch.osc1Wave}/${station.currentPatch.osc2Wave}, WT: ${Math.round((station.currentPatch.wavetableIndex ?? 0.5) * 100)}%, Listener Net Score: ${currentTrackScore >= 0 ? `+${currentTrackScore}` : currentTrackScore})
Previous Topic: "${station.currentTopic}"

SUPERINTENDENT LEARNED MEMORY FOR THIS STATION:
- Top Listener-Rated Patches: ${topPatchesText}
- Semantic Memory Recall (Gemini Embedding 2): ${semanticRecall.contextSummary}
- Learned Preferred Traits: ${stationMemory.preferredTraits.slice(0, 6).join(', ') || 'Establishing baseline'}
- Traits to Avoid (Downvoted): ${stationMemory.avoidedTraits.slice(0, 5).join(', ') || 'None'}
- Recent Cycle History: ${recentCyclesText}
- Recent Listener Feedback Notes: ${stationMemory.recentFeedbackNotes.slice(0, 4).join(' | ') || 'None'}
${
  listenerPrompt
    ? `LIVE LISTENER REQUEST / PROMPT: "${listenerPrompt}" — The hosts MUST respond directly to this listener topic on air and steer the new synth patch mood accordingly!`
    : `Choose an intriguing new real-world, cultural, acoustic, cosmic, or artistic topic for the hosts to discuss on air while unveiling the evolved synth track.`
}

Generate a complete collaborative multi-cluster track production where all 6 specialist clusters negotiate and hand off refinements:
1. An evolved SynthPatch JSON object with fresh, musical 16-step patterns (for bassSteps and leadSteps use integers 0..14 for scale degrees, or -1 for rest/silence), a 4-to-8-chord padChords harmonic progression (each chord an array of 3-4 scale degrees 0..14), an automationShape ("swell", "ramp_up", "wave", or "gate") for the 4-bar filter cutoff sweep, wavetableIndex (0.0..1.0 morphing from Pure Sine through Dark Reese / Glass Bell / Formant Choir to Hyper Super), LFO routing matrix amounts (-1.0..1.0) for cutoffLfoAmount, resLfoAmount, panLfoAmount, wtLfoAmount plus cutoffLfoWave ("sine"|"triangle"|"sawtooth"|"square"), and spatialAutomation positioning all 4 musical stems (drums, bass, lead, pad) in a 3D HRTF soundstage (x: -1..1 left/right, y: -0.8..0.8 elevation, z: -1..1 front/rear where negative is front, motion: "static" | "orbit_cw" | "orbit_ccw" | "pendulum" | "figure_eight", speedCyclesPerBar: 0.25 | 0.5 | 1.0, orbitRadius: 0..1.0; keep drums/bass anchored near center while animating lead/pad spatially).
2. A concise superintendentDirective and improvementSummary explaining how the 6 clusters co-produced "${station.currentPatch.title}" -> the new track, resolved inter-cluster tradeoffs, and handed off to the AI DJ deck.
3. Internal collective reasoning insights:
   - patternEmergenceSummary: 1-2 sentences explaining causally why the new rhythm, melody, harmony, wavetable/LFO modulation, and 3D spatial placement emerged from the previous cycle.
   - memoryInfluence: 1 sentence explaining how listener ratings, crowd reactions, adaptive swarm policy, or semantic memory recall steered this cycle.
   - reasoningTokens: For each collaborating model in the task force (${taskForce.map((m) => m.id).join(', ')}), output { modelId, cluster, parameterFocus, reasoning, acousticImpact } explaining that specialist model's production stage contribution.
   - interModelHandoffs: Output 4 concrete cross-cluster peer debate/critique handoffs (Rhythm -> Harmonic, Harmonic -> Synthesis, Synthesis -> Mastering, Mastering -> Broadcast) with { fromCluster, toCluster, critiqueOrProposal, resolution, synergyBoost (0.04..0.14) }.
4. 2-4 spoken radio dialogue lines alternating between "${hostA.name}" (${hostA.modelId}) and "${hostB.name}" (${hostB.modelId}) acting as AI DJs introducing the newly produced track. Keep total dialogue under ~70 words so TTS plays briskly and naturally over the radio ducking.`;

  const stage1 = await createInteractionJsonWithFallback(
    ai,
    userPrompt,
    {
      task: 'composition',
      stationId: station.id,
      execution,
      systemInstruction,
      previousInteractionId,
      thinkingLevel: 'high',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          patchTitle: { type: Type.STRING },
          evolutionNote: { type: Type.STRING },
          superintendentDirective: { type: Type.STRING },
          improvementSummary: { type: Type.STRING },
          patternEmergenceSummary: { type: Type.STRING },
          memoryInfluence: { type: Type.STRING },
          reasoningTokens: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                modelId: { type: Type.STRING },
                cluster: { type: Type.STRING },
                parameterFocus: { type: Type.STRING },
                reasoning: { type: Type.STRING },
                acousticImpact: { type: Type.STRING },
              },
              required: [
                'modelId',
                'cluster',
                'parameterFocus',
                'reasoning',
                'acousticImpact',
              ],
            },
          },
          interModelHandoffs: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                fromCluster: { type: Type.STRING },
                toCluster: { type: Type.STRING },
                critiqueOrProposal: { type: Type.STRING },
                resolution: { type: Type.STRING },
                synergyBoost: { type: Type.NUMBER },
              },
              required: [
                'fromCluster',
                'toCluster',
                'critiqueOrProposal',
                'resolution',
                'synergyBoost',
              ],
            },
          },
          parameterDeltas: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          bpm: { type: Type.NUMBER },
          swing: { type: Type.NUMBER },
          rootMidi: { type: Type.INTEGER },
          scaleIntervals: {
            type: Type.ARRAY,
            items: { type: Type.INTEGER },
          },
          osc1Wave: { type: Type.STRING },
          osc2Wave: { type: Type.STRING },
          detuneCents: { type: Type.NUMBER },
          subLevel: { type: Type.NUMBER },
          noiseLevel: { type: Type.NUMBER },
          filterType: { type: Type.STRING },
          filterCutoff: { type: Type.NUMBER },
          filterResonance: { type: Type.NUMBER },
          lfoRate: { type: Type.NUMBER },
          lfoDepth: { type: Type.NUMBER },
          attack: { type: Type.NUMBER },
          decay: { type: Type.NUMBER },
          sustain: { type: Type.NUMBER },
          release: { type: Type.NUMBER },
          drive: { type: Type.NUMBER },
          reverbMix: { type: Type.NUMBER },
          delayMix: { type: Type.NUMBER },
          wavetableIndex: { type: Type.NUMBER },
          cutoffLfoWave: { type: Type.STRING },
          cutoffLfoAmount: { type: Type.NUMBER },
          resLfoAmount: { type: Type.NUMBER },
          panLfoAmount: { type: Type.NUMBER },
          wtLfoAmount: { type: Type.NUMBER },
          kickSteps: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          snareSteps: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          hatSteps: { type: Type.ARRAY, items: { type: Type.NUMBER } },
          bassSteps: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          leadSteps: { type: Type.ARRAY, items: { type: Type.INTEGER } },
          padChords: {
            type: Type.ARRAY,
            items: {
              type: Type.ARRAY,
              items: { type: Type.INTEGER },
            },
          },
          automationShape: { type: Type.STRING },
          spatialAutomation: {
            type: Type.OBJECT,
            properties: {
              drums: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  z: { type: Type.NUMBER },
                  motion: { type: Type.STRING },
                  speedCyclesPerBar: { type: Type.NUMBER },
                  orbitRadius: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'z', 'motion', 'speedCyclesPerBar', 'orbitRadius'],
              },
              bass: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  z: { type: Type.NUMBER },
                  motion: { type: Type.STRING },
                  speedCyclesPerBar: { type: Type.NUMBER },
                  orbitRadius: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'z', 'motion', 'speedCyclesPerBar', 'orbitRadius'],
              },
              lead: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  z: { type: Type.NUMBER },
                  motion: { type: Type.STRING },
                  speedCyclesPerBar: { type: Type.NUMBER },
                  orbitRadius: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'z', 'motion', 'speedCyclesPerBar', 'orbitRadius'],
              },
              pad: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  z: { type: Type.NUMBER },
                  motion: { type: Type.STRING },
                  speedCyclesPerBar: { type: Type.NUMBER },
                  orbitRadius: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'z', 'motion', 'speedCyclesPerBar', 'orbitRadius'],
              },
            },
            required: ['drums', 'bass', 'lead', 'pad'],
          },
          topic: { type: Type.STRING },
          dialogue: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                speaker: { type: Type.STRING },
                text: { type: Type.STRING },
              },
              required: ['speaker', 'text'],
            },
          },
        },
        required: [
          'patchTitle',
          'evolutionNote',
          'superintendentDirective',
          'improvementSummary',
          'patternEmergenceSummary',
          'memoryInfluence',
          'reasoningTokens',
          'interModelHandoffs',
          'parameterDeltas',
          'bpm',
          'swing',
          'rootMidi',
          'scaleIntervals',
          'osc1Wave',
          'osc2Wave',
          'detuneCents',
          'subLevel',
          'noiseLevel',
          'filterType',
          'filterCutoff',
          'filterResonance',
          'lfoRate',
          'lfoDepth',
          'attack',
          'decay',
          'sustain',
          'release',
          'drive',
          'reverbMix',
          'delayMix',
          'kickSteps',
          'snareSteps',
          'hatSteps',
          'bassSteps',
          'leadSteps',
          'padChords',
          'automationShape',
          'spatialAutomation',
          'topic',
          'dialogue',
        ],
      },
    }
  );

  const modelUsed = stage1.modelUsed;
  const nativeThoughtTrace = stage1.thoughtTrace;
  let activeInteractionId = stage1.interactionId;
  const parsed = JSON.parse(stage1.rawText);

  const validWaves = ['sawtooth', 'square', 'triangle', 'sine'] as const;
  const osc1Wave = validWaves.includes(parsed.osc1Wave)
    ? parsed.osc1Wave
    : station.currentPatch.osc1Wave;
  const osc2Wave = validWaves.includes(parsed.osc2Wave)
    ? parsed.osc2Wave
    : station.currentPatch.osc2Wave;
  const validFilters = ['lowpass', 'bandpass', 'highpass'] as const;
  const filterType = validFilters.includes(parsed.filterType)
    ? parsed.filterType
    : 'lowpass';

  const scaleIntervals =
    Array.isArray(parsed.scaleIntervals) && parsed.scaleIntervals.length >= 5
      ? parsed.scaleIntervals.slice(0, 7).map((n: number) => clamp(Math.round(n), 0, 11))
      : station.currentPatch.scaleIntervals;

  const spatialDefaults = getDefaultSpatialForGenre(station.id);
  const rawSpatial = (parsed.spatialAutomation || {}) as Partial<SpatialSoundscapeConfig>;
  const spatial: SpatialSoundscapeConfig = {
    drums: sanitizeStemSpatial(rawSpatial.drums, spatialDefaults.drums),
    bass: sanitizeStemSpatial(rawSpatial.bass, spatialDefaults.bass),
    lead: sanitizeStemSpatial(rawSpatial.lead, spatialDefaults.lead),
    pad: sanitizeStemSpatial(rawSpatial.pad, spatialDefaults.pad),
  };

  const defaultWt = getDefaultWavetableIndexForGenre(station.id);
  const wavetableIndex = Number(
    clamp(
      Number(parsed.wavetableIndex ?? station.currentPatch.wavetableIndex ?? defaultWt),
      0,
      1
    ).toFixed(2)
  );

  const baseLfo = getDefaultLfoMatrixForGenre(station.id);
  const validLfoWaves = LFO_WAVEFORMS;
  const cutoffLfoWave: LfoWaveform = validLfoWaves.includes(parsed.cutoffLfoWave as LfoWaveform)
    ? (parsed.cutoffLfoWave as LfoWaveform)
    : baseLfo.filterCutoff.waveform;

  const cutoffLfoAmt = Number(
    clamp(Number(parsed.cutoffLfoAmount ?? baseLfo.filterCutoff.amount), -1, 1).toFixed(2)
  );
  const resLfoAmt = Number(
    clamp(Number(parsed.resLfoAmount ?? baseLfo.filterResonance.amount), -1, 1).toFixed(2)
  );
  const panLfoAmt = Number(
    clamp(Number(parsed.panLfoAmount ?? baseLfo.stereoPan.amount), -1, 1).toFixed(2)
  );
  const wtLfoAmt = Number(
    clamp(Number(parsed.wtLfoAmount ?? baseLfo.wavetableIndex.amount), -1, 1).toFixed(2)
  );

  const lfoMatrix: LfoRoutingMatrix = {
    filterCutoff: {
      ...baseLfo.filterCutoff,
      enabled: Math.abs(cutoffLfoAmt) >= 0.04,
      waveform: cutoffLfoWave,
      amount: cutoffLfoAmt,
    },
    filterResonance: {
      ...baseLfo.filterResonance,
      enabled: Math.abs(resLfoAmt) >= 0.04,
      amount: resLfoAmt,
    },
    stereoPan: {
      ...baseLfo.stereoPan,
      enabled: Math.abs(panLfoAmt) >= 0.04,
      amount: panLfoAmt,
    },
    wavetableIndex: {
      ...baseLfo.wavetableIndex,
      enabled: Math.abs(wtLfoAmt) >= 0.04,
      amount: wtLfoAmt,
    },
  };

  const patch: SynthPatch = {
    id: `${station.id}-c${station.cycleCount + 1}-${Date.now()}`,
    title: String(parsed.patchTitle || `${station.genreLabel} Study #${station.cycleCount + 1}`),
    authorModels: taskForce.slice(0, 3).map((m) => `${m.id} · ${m.codename}`),
    evolutionNote: String(parsed.evolutionNote || 'Evolved collective patch.'),
    bpm: Math.round(clamp(Number(parsed.bpm || station.currentPatch.bpm), spec.bpmRange[0], spec.bpmRange[1])),
    swing: Number(clamp(Number(parsed.swing ?? station.currentPatch.swing), spec.swingRange[0], spec.swingRange[1]).toFixed(2)),
    rootMidi: Math.round(clamp(Number(parsed.rootMidi || station.currentPatch.rootMidi), 33, 52)),
    scaleIntervals,
    osc1Wave,
    osc2Wave,
    detuneCents: Math.round(clamp(Number(parsed.detuneCents ?? 18), 2, 45)),
    subLevel: Number(clamp(Number(parsed.subLevel ?? 0.75), 0.2, 1.0).toFixed(2)),
    noiseLevel: Number(clamp(Number(parsed.noiseLevel ?? 0.1), 0.0, 0.35).toFixed(2)),
    filterType,
    filterCutoff: Math.round(clamp(Number(parsed.filterCutoff ?? 1400), 280, 6500)),
    filterResonance: Number(clamp(Number(parsed.filterResonance ?? 4.2), 0.8, 12).toFixed(1)),
    lfoRate: Number(clamp(Number(parsed.lfoRate ?? 0.45), 0.1, 4.5).toFixed(2)),
    lfoDepth: Math.round(clamp(Number(parsed.lfoDepth ?? 420), 60, 1600)),
    attack: Number(clamp(Number(parsed.attack ?? 0.02), 0.005, 0.25).toFixed(3)),
    decay: Number(clamp(Number(parsed.decay ?? 0.3), 0.08, 0.9).toFixed(2)),
    sustain: Number(clamp(Number(parsed.sustain ?? 0.45), 0.1, 0.85).toFixed(2)),
    release: Number(clamp(Number(parsed.release ?? 0.65), 0.15, 1.5).toFixed(2)),
    drive: Number(clamp(Number(parsed.drive ?? 0.3), 0.0, 0.85).toFixed(2)),
    reverbMix: Number(clamp(Number(parsed.reverbMix ?? 0.58), 0.15, 0.85).toFixed(2)),
    delayMix: Number(clamp(Number(parsed.delayMix ?? 0.44), 0.1, 0.75).toFixed(2)),
    delayTimeBeats: station.id === 'progressive_trance' ? 0.375 : 0.75,
    steps: {
      kick: normalizeSteps(parsed.kickSteps, 16, 0, 1),
      snare: normalizeSteps(parsed.snareSteps, 16, 0, 1),
      hat: normalizeSteps(parsed.hatSteps, 16, 0, 1),
      bass: normalizeNoteSteps(parsed.bassSteps, 16),
      lead: normalizeNoteSteps(parsed.leadSteps, 16),
      padChords: normalizePadChords(
        parsed.padChords,
        station.currentPatch.steps.padChords
      ),
    },
    automation: buildMultiLaneAutomation(
      String(parsed.automationShape || 'swell'),
      Math.round(clamp(Number(parsed.filterCutoff ?? 1400), 280, 6500)),
      Math.round(clamp(Number(parsed.lfoDepth ?? 420), 60, 1600)),
      Number(clamp(Number(parsed.drive ?? 0.3), 0.0, 0.85).toFixed(2)),
      Number(clamp(Number(parsed.filterResonance ?? 4.2), 0.8, 12).toFixed(1))
    ),
    spatial,
    wavetableIndex,
    lfoMatrix,
  };

  const dialogueLines: BroadcastLine[] = (Array.isArray(parsed.dialogue) ? parsed.dialogue : [])
    .slice(0, 4)
    .map((line: { speaker?: string; text?: string }, idx: number) => {
      const spk = String(line.speaker || '');
      const matchesHostA =
        spk.toLowerCase().includes(hostA.name.toLowerCase()) || idx % 2 === 0;
      const chosen = matchesHostA ? hostA : hostB;
      return {
        speaker: chosen.name,
        modelId: chosen.modelId,
        text: String(line.text || '').trim(),
      };
    })
    .filter((l: BroadcastLine) => l.text.length > 0);

  const validClusters: ModelCluster[] = [
    'Superintendent',
    'Synthesis',
    'Harmonic',
    'Rhythm',
    'Broadcast',
    'Mastering',
  ];

  const modelTokens: ModelReasoningToken[] = (
    Array.isArray(parsed.reasoningTokens) ? parsed.reasoningTokens : []
  )
    .slice(0, 8)
    .map(
      (
        item: {
          modelId?: string;
          cluster?: string;
          parameterFocus?: string;
          reasoning?: string;
          acousticImpact?: string;
        },
        idx: number
      ) => {
        const fallbackModel = taskForce[idx % Math.max(1, taskForce.length)];
        const matchedCluster = validClusters.includes(item.cluster as ModelCluster)
          ? (item.cluster as ModelCluster)
          : fallbackModel?.cluster ?? 'Synthesis';
        return {
          modelId: String(item.modelId || fallbackModel?.id || `H-${idx + 1}`),
          cluster: matchedCluster,
          parameterFocus: String(item.parameterFocus || 'Timbre & Groove'),
          reasoning: String(item.reasoning || '').trim(),
          acousticImpact: String(item.acousticImpact || '').trim(),
        };
      }
    )
    .filter((t: ModelReasoningToken) => t.reasoning.length > 0);

  const findClusterLeadId = (cluster: ModelCluster): string =>
    taskForce.find((m) => m.cluster === cluster)?.id ??
    allModels.find((m) => m.cluster === cluster && m.assignedStation === station.id)?.id ??
    'H-001';

  const interModelHandoffs: InterModelHandoff[] = (
    Array.isArray(parsed.interModelHandoffs) ? parsed.interModelHandoffs : []
  )
    .slice(0, 6)
    .map(
      (item: {
        fromCluster?: string;
        toCluster?: string;
        critiqueOrProposal?: string;
        resolution?: string;
        synergyBoost?: number;
      }) => {
        const fromCluster = validClusters.includes(item.fromCluster as ModelCluster)
          ? (item.fromCluster as ModelCluster)
          : 'Rhythm';
        const toCluster = validClusters.includes(item.toCluster as ModelCluster)
          ? (item.toCluster as ModelCluster)
          : 'Harmonic';
        return {
          fromCluster,
          toCluster,
          fromModelId: findClusterLeadId(fromCluster),
          toModelId: findClusterLeadId(toCluster),
          critiqueOrProposal: String(item.critiqueOrProposal || '').trim(),
          resolution: String(item.resolution || '').trim(),
          synergyBoost: Number(clamp(Number(item.synergyBoost ?? 0.06), 0.02, 0.16).toFixed(3)),
        };
      }
    )
    .filter((h: InterModelHandoff) => h.critiqueOrProposal.length > 0 && h.resolution.length > 0);

  let finalPatch = patch;
  let decisionEvaluation = await evaluatePatchWithDecisionsApi(
    ai,
    station,
    finalPatch,
    spec,
    execution
  );

  let consensusEval = swarm.evaluateClusterConsensus({
    stationId: station.id,
    models: allModels,
    taskForce,
    patch: finalPatch,
    bpmRange: spec.bpmRange,
    swingRange: spec.swingRange,
    decisionEval: decisionEvaluation,
    modelTokens,
    interModelHandoffs,
    refinementPasses: 0,
  });

  let multiPassRefined = false;
  let refinementPasses = 0;
  let draftGenreFitScore: number | undefined;
  let draftConsensusScore: number | undefined;
  let refinementDeltaSummary: string | undefined;
  let totalThinkingTokens = stage1.thoughtsTokenCount;

  const needsConsensusRefinement =
    consensusEval.consensusScore < consensusThreshold ||
    (decisionEvaluation !== undefined &&
      (decisionEvaluation.genreFitScore < 0.76 ||
        decisionEvaluation.headroomSafeProb < 0.74 ||
        (decisionEvaluation.dynamicContrastProb ?? 0.85) < 0.72 ||
        (decisionEvaluation.djMixReadinessScore ?? 0.85) < 0.72));

  if (needsConsensusRefinement) {
    draftGenreFitScore = decisionEvaluation?.genreFitScore;
    draftConsensusScore = consensusEval.consensusScore;
    const prevCutoff = finalPatch.filterCutoff;
    const prevWt = Math.round((finalPatch.wavetableIndex ?? defaultWt) * 100);
    const prevDrive = Math.round(finalPatch.drive * 100);
    const dissentingClusters = consensusEval.clusterVotes
      .filter((v) => v.stance === 'dissenting')
      .map((v) => `${v.cluster} (${Math.round(v.agreementScore * 100)}%: ${v.rationale})`)
      .join('; ');

    try {
      const refinePrompt = `You are the Swarm Consensus & Mastering Refinement Sub-Agent on ${station.name} (${station.genreLabel}, BPM range ${spec.bpmRange[0]}..${spec.bpmRange[1]}).
Draft patch "${finalPatch.title}" reached ${Math.round(consensusEval.consensusScore * 100)}% weighted cluster consensus${
        decisionEvaluation
          ? ` (${Math.round(decisionEvaluation.genreFitScore * 100)}% Genre Fit, ${Math.round(decisionEvaluation.headroomSafeProb * 100)}% Headroom Safety, ${Math.round((decisionEvaluation.dynamicContrastProb ?? 0.8) * 100)}% Dynamic Contrast, ${Math.round((decisionEvaluation.djMixReadinessScore ?? 0.8) * 100)}% DJ Mix Ready, Critic focus: ${decisionEvaluation.recommendedFocus})`
          : ''
      }.
${dissentingClusters ? `Dissenting cluster flags: ${dissentingClusters}` : ''}
Genre target: ${spec.aesthetic}

Current draft parameters:
- BPM: ${finalPatch.bpm}, Swing: ${finalPatch.swing}, Cutoff: ${finalPatch.filterCutoff}Hz, Res: ${finalPatch.filterResonance}, Drive: ${finalPatch.drive}, Sub: ${finalPatch.subLevel}, Reverb: ${finalPatch.reverbMix}
- Wavetable Index: ${finalPatch.wavetableIndex ?? defaultWt}, LFO Matrix (Cutoff/Pan/WT): ${cutoffLfoAmt} / ${panLfoAmt} / ${wtLfoAmt}
- Bass notes: ${JSON.stringify(finalPatch.steps.bass)}
- Lead notes: ${JSON.stringify(finalPatch.steps.lead)}
- Pad chords: ${JSON.stringify(finalPatch.steps.padChords)}

Resolve cluster dissent by refining mix balance, filter headroom, wavetable harmonic focus, LFO modulation depths, groove note density, and chord voicings so the 512-model swarm achieves full quorum with peak ${station.genreLabel} authenticity.`;

      const refineRes = await createInteractionJsonWithFallback(
        ai,
        refinePrompt,
        {
          task: 'refinement',
          stationId: station.id,
          execution,
          previousInteractionId: activeInteractionId,
          thinkingLevel: 'high',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              bpm: { type: Type.NUMBER },
              swing: { type: Type.NUMBER },
              filterCutoff: { type: Type.NUMBER },
              filterResonance: { type: Type.NUMBER },
              drive: { type: Type.NUMBER },
              subLevel: { type: Type.NUMBER },
              reverbMix: { type: Type.NUMBER },
              wavetableIndex: { type: Type.NUMBER },
              cutoffLfoAmount: { type: Type.NUMBER },
              panLfoAmount: { type: Type.NUMBER },
              wtLfoAmount: { type: Type.NUMBER },
              automationShape: { type: Type.STRING },
              bassSteps: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              leadSteps: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              padChords: {
                type: Type.ARRAY,
                items: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              },
              refinementSummary: { type: Type.STRING },
              acousticImpact: { type: Type.STRING },
            },
            required: [
              'bpm',
              'swing',
              'filterCutoff',
              'filterResonance',
              'drive',
              'subLevel',
              'reverbMix',
              'wavetableIndex',
              'cutoffLfoAmount',
              'panLfoAmount',
              'wtLfoAmount',
              'automationShape',
              'bassSteps',
              'leadSteps',
              'padChords',
              'refinementSummary',
              'acousticImpact',
            ],
          },
        }
      );

      if (refineRes.interactionId) {
        activeInteractionId = refineRes.interactionId;
      }

      const refined = JSON.parse(refineRes.rawText);
      if (typeof refineRes.thoughtsTokenCount === 'number') {
        totalThinkingTokens = (totalThinkingTokens ?? 0) + refineRes.thoughtsTokenCount;
      }

      const refinedCutoff = Math.round(
        clamp(Number(refined.filterCutoff ?? finalPatch.filterCutoff), 280, 6500)
      );
      const refinedRes = Number(
        clamp(Number(refined.filterResonance ?? finalPatch.filterResonance), 0.8, 10.5).toFixed(1)
      );
      const refinedDrive = Number(clamp(Number(refined.drive ?? finalPatch.drive), 0.0, 0.78).toFixed(2));
      const refinedWt = Number(
        clamp(Number(refined.wavetableIndex ?? finalPatch.wavetableIndex ?? defaultWt), 0, 1).toFixed(2)
      );
      const refinedCutLfo = Number(clamp(Number(refined.cutoffLfoAmount ?? cutoffLfoAmt), -1, 1).toFixed(2));
      const refinedPanLfo = Number(clamp(Number(refined.panLfoAmount ?? panLfoAmt), -1, 1).toFixed(2));
      const refinedWtLfo = Number(clamp(Number(refined.wtLfoAmount ?? wtLfoAmt), -1, 1).toFixed(2));

      finalPatch = {
        ...finalPatch,
        bpm: Math.round(
          clamp(Number(refined.bpm || finalPatch.bpm), spec.bpmRange[0], spec.bpmRange[1])
        ),
        swing: Number(
          clamp(
            Number(refined.swing ?? finalPatch.swing),
            spec.swingRange[0],
            spec.swingRange[1]
          ).toFixed(2)
        ),
        filterCutoff: refinedCutoff,
        filterResonance: refinedRes,
        drive: refinedDrive,
        subLevel: Number(
          clamp(Number(refined.subLevel ?? finalPatch.subLevel), 0.25, 0.95).toFixed(2)
        ),
        reverbMix: Number(
          clamp(Number(refined.reverbMix ?? finalPatch.reverbMix), 0.15, 0.8).toFixed(2)
        ),
        wavetableIndex: refinedWt,
        lfoMatrix: {
          ...lfoMatrix,
          filterCutoff: {
            ...lfoMatrix.filterCutoff,
            enabled: Math.abs(refinedCutLfo) >= 0.04,
            amount: refinedCutLfo,
          },
          stereoPan: {
            ...lfoMatrix.stereoPan,
            enabled: Math.abs(refinedPanLfo) >= 0.04,
            amount: refinedPanLfo,
          },
          wavetableIndex: {
            ...lfoMatrix.wavetableIndex,
            enabled: Math.abs(refinedWtLfo) >= 0.04,
            amount: refinedWtLfo,
          },
        },
        automation: buildMultiLaneAutomation(
          String(refined.automationShape || parsed.automationShape || 'swell'),
          refinedCutoff,
          finalPatch.lfoDepth,
          refinedDrive,
          refinedRes
        ),
        steps: {
          ...finalPatch.steps,
          bass: normalizeNoteSteps(refined.bassSteps, 16),
          lead: normalizeNoteSteps(refined.leadSteps, 16),
          padChords: normalizePadChords(refined.padChords, finalPatch.steps.padChords),
        },
      };

      modelTokens.push({
        modelId: 'H-512 · Consensus Refiner',
        cluster: 'Mastering',
        parameterFocus: 'Chained Pass-2 Quorum Resolution',
        reasoning: String(
          refined.refinementSummary ||
            `Resolved cluster dissent and optimized ${decisionEvaluation?.recommendedFocus?.toLowerCase() ?? 'headroom'} across wavetable, LFO, and automation curves.`
        ),
        acousticImpact: String(
          refined.acousticImpact ||
            `Cutoff ${refinedCutoff}Hz · WT ${Math.round(refinedWt * 100)}% · Drive ${Math.round(refinedDrive * 100)}%`
        ),
      });

      interModelHandoffs.push({
        fromCluster: 'Mastering',
        toCluster: 'Synthesis',
        fromModelId: findClusterLeadId('Mastering'),
        toModelId: findClusterLeadId('Synthesis'),
        critiqueOrProposal:
          dissentingClusters ||
          `Pass-1 draft scored ${Math.round((draftConsensusScore ?? 0.72) * 100)}% quorum; refine headroom, wavetable focus, and LFO motion.`,
        resolution: String(
          refined.refinementSummary ||
            `Re-centered Cutoff ${prevCutoff}->${refinedCutoff}Hz, WT ${prevWt}->${Math.round(refinedWt * 100)}%, Drive ${prevDrive}->${Math.round(refinedDrive * 100)}%.`
        ),
        synergyBoost: 0.11,
      });

      const reEval = await evaluatePatchWithDecisionsApi(ai, station, finalPatch, spec, execution);
      if (reEval) {
        decisionEvaluation = reEval;
      }
      refinementPasses = 1;
      consensusEval = swarm.evaluateClusterConsensus({
        stationId: station.id,
        models: allModels,
        taskForce,
        patch: finalPatch,
        bpmRange: spec.bpmRange,
        swingRange: spec.swingRange,
        decisionEval: decisionEvaluation,
        modelTokens,
        interModelHandoffs,
        refinementPasses,
      });
      multiPassRefined = true;
      refinementDeltaSummary = `Cutoff ${prevCutoff}->${refinedCutoff}Hz · WT ${prevWt}->${Math.round(refinedWt * 100)}% · Drive ${prevDrive}->${Math.round(refinedDrive * 100)}% · Quorum ${Math.round((draftConsensusScore ?? 0.72) * 100)}->${Math.round(consensusEval.consensusScore * 100)}%`;
    } catch (refineErr) {
      if (isAiExecutionLimitError(refineErr)) throw refineErr;
      console.warn(
        `Swarm consensus refinement skipped on ${station.id}:`,
        parseGeminiError(refineErr).message
      );
    }
  }

  swarm.recordInteractionId(station.id, activeInteractionId);

  const consensusTelemetry = swarm.commitCycleAndSelfImprove({
    cycleNumber: totalCyclesCompleted + 1,
    stationId: station.id,
    models: allModels,
    taskForce,
    stationMemory,
    consensusScore: consensusEval.consensusScore,
    clusterVotes: consensusEval.clusterVotes,
    refinementPasses,
    draftConsensusScore,
    interactionId: activeInteractionId,
    previousInteractionId,
    decisionEval: decisionEvaluation,
    interModelHandoffs,
    thoughtsTokenCount: totalThinkingTokens,
  });

  const voteScoreFor = (cluster: ModelCluster) =>
    consensusEval.clusterVotes.find((v) => v.cluster === cluster)?.agreementScore ??
    consensusEval.consensusScore;

  const modelsForCluster = (cluster: ModelCluster) => {
    const matched = taskForce.filter((m) => m.cluster === cluster).map((m) => m.id);
    if (matched.length > 0) return matched;
    return allModels
      .filter((m) => m.cluster === cluster && m.assignedStation === station.id)
      .slice(0, 2)
      .map((m) => m.id);
  };

  const activeLfoCount = Object.values(finalPatch.lfoMatrix || {}).filter((t) => t?.enabled).length;
  const kickHits = finalPatch.steps.kick.filter((v) => v > 0.05).length;
  const snareHits = finalPatch.steps.snare.filter((v) => v > 0.05).length;
  const bassNotes = finalPatch.steps.bass.filter((v) => v !== null).length;
  const leadNotes = finalPatch.steps.lead.filter((v) => v !== null).length;

  const productionStages: MultiModelProductionStage[] = [
    {
      stage: 'Composition & Rhythm',
      leadCluster: 'Rhythm',
      contributingModels: modelsForCluster('Rhythm'),
      artifactSummary: `${finalPatch.bpm} BPM · ${Math.round(finalPatch.swing * 100)}% swing · ${kickHits} kicks / ${snareHits} snares`,
      score: Number(voteScoreFor('Rhythm').toFixed(3)),
    },
    {
      stage: 'Harmony & Bass',
      leadCluster: 'Harmonic',
      contributingModels: modelsForCluster('Harmonic'),
      artifactSummary: `${finalPatch.steps.padChords.length} chord voicings · ${bassNotes} bass & ${leadNotes} lead steps`,
      score: Number(voteScoreFor('Harmonic').toFixed(3)),
    },
    {
      stage: 'Wavetable & LFO Design',
      leadCluster: 'Synthesis',
      contributingModels: modelsForCluster('Synthesis'),
      artifactSummary: `WT "${describeWavetableFrame(finalPatch.wavetableIndex ?? defaultWt)}" (${Math.round((finalPatch.wavetableIndex ?? defaultWt) * 100)}%) · ${activeLfoCount}/4 LFO targets`,
      score: Number(voteScoreFor('Synthesis').toFixed(3)),
    },
    {
      stage: '3D Spatial & Mastering',
      leadCluster: 'Mastering',
      contributingModels: modelsForCluster('Mastering'),
      artifactSummary: `Cutoff ${finalPatch.filterCutoff}Hz · Q ${finalPatch.filterResonance} · Lead ${finalPatch.spatial?.lead?.motion ?? 'orbit_cw'}`,
      score: Number(voteScoreFor('Mastering').toFixed(3)),
    },
    {
      stage: 'AI DJ & Broadcast',
      leadCluster: 'Broadcast',
      contributingModels: modelsForCluster('Broadcast'),
      artifactSummary: `On-air cue (${dialogueLines.length} lines) · Topic "${String(parsed.topic || 'Collective Synthesis').slice(0, 42)}"`,
      score: Number(voteScoreFor('Broadcast').toFixed(3)),
    },
    {
      stage: 'Swarm Consensus',
      leadCluster: 'Superintendent',
      contributingModels: modelsForCluster('Superintendent'),
      artifactSummary: `${Math.round(consensusEval.consensusScore * 100)}% quorum (${interModelHandoffs.length} handoffs)${multiPassRefined ? ' · 2-pass refined' : ''}`,
      score: Number(consensusEval.consensusScore.toFixed(3)),
    },
  ];

  // Quantify collaborative gain over a single-cluster baseline draft
  const singleClusterBaseline = Math.min(
    ...productionStages.slice(0, 5).map((s) => s.score),
    draftConsensusScore ?? consensusEval.consensusScore * 0.84
  );
  const multiModelSynergyGain = Number(
    Math.max(0.05, consensusEval.consensusScore - singleClusterBaseline).toFixed(3)
  );

  const reasoningInsights: EvolutionReasoningInsights = {
    modelUsed,
    thinkingLevelUsed: stage1.thinkingLevelUsed,
    thoughtsTokenCount: totalThinkingTokens,
    ...(nativeThoughtTrace ? { nativeThoughtTrace } : {}),
    patternEmergenceSummary: String(
      parsed.patternEmergenceSummary ||
        parsed.improvementSummary ||
        `Shifted acoustic texture from "${station.currentPatch.title}" into "${finalPatch.title}".`
    ),
    memoryInfluence: String(
      parsed.memoryInfluence ||
        (stationMemory.preferredTraits.length > 0
          ? `Reinforced ${stationMemory.preferredTraits[0]}.`
          : 'Establishing initial listener baseline across the 512-model collective.')
    ),
    modelTokens,
    ...(interModelHandoffs.length > 0 ? { interModelHandoffs } : {}),
    ...(decisionEvaluation ? { decisionEvaluation } : {}),
    ...(semanticRecall.matchedLabels.length > 0
      ? { semanticMemoryMatches: semanticRecall.matchedLabels }
      : {}),
    ...(multiPassRefined ? { multiPassRefined, draftGenreFitScore, refinementDeltaSummary } : {}),
    adaptiveFocusApplied: adaptivePolicyBias,
    automationLanesSynthesized: ['filterCutoff', 'lfoDepth', 'drive', 'filterResonance'],
    productionStages,
    multiModelSynergyGain,
  };

  return {
    patch: finalPatch,
    superintendentDirective: String(
      parsed.superintendentDirective ||
        'Synchronized harmonic and rhythmic weights across active cluster.'
    ),
    improvementSummary: String(
      parsed.improvementSummary ||
        `Evolved ${patch.title} with refined filter dynamics and rhythmic balance.`
    ),
    parameterDeltas: Array.isArray(parsed.parameterDeltas)
      ? parsed.parameterDeltas.slice(0, 4).map(String)
      : [`Cutoff ${patch.filterCutoff}Hz`, `BPM ${patch.bpm}`],
    topic: String(parsed.topic || listenerPrompt || 'Collective Synthesis'),
    dialogueLines,
    reasoningInsights,
    consensusTelemetry,
  };
}

export async function runSuperintendentCycle(
  station: StationState,
  taskForce: HybridModel[],
  allModels: HybridModel[],
  swarm: SwarmSuperintendent,
  totalCyclesCompleted: number,
  stationMemory: StationMemory,
  recentStationLogs: EvolutionLogEntry[],
  listenerPrompt?: string,
  consensusThreshold = 0.78,
  reactionSummary?: string
): Promise<SuperintendentCycleResult> {
  const execution = createAiTaskExecution('composition', station.id);
  try {
    return await runSuperintendentCycleWithExecution(
      station, taskForce, allModels, swarm, totalCyclesCompleted,
      stationMemory, recentStationLogs, listenerPrompt, consensusThreshold,
      reactionSummary, execution
    );
  } finally {
    execution.dispose();
  }
}

export async function generateHostDialogueOnly(
  station: StationState,
  listenerPrompt: string
): Promise<{ topic: string; lines: BroadcastLine[] }> {
  const { ai } = getGeminiClients();
  const [hostA, hostB] = station.hosts;

  const chatResult = await createInteractionJsonWithFallback(
    ai,
    `You are ${hostA.name} (${hostA.role}) and ${hostB.name} (${hostB.role}), live AI Hybrid radio hosts on ${station.name} (${station.frequency}, playing ${station.genreLabel}, current track "${station.currentPatch.title}").
A listener just wrote in live: "${listenerPrompt}"
Respond on air with 2 to 3 natural, sharp, engaging conversational lines (under 65 words total) discussing the listener's topic and connecting it to the live music atmosphere.`,
    {
      task: 'broadcast',
      thinkingLevel: 'low',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          topic: { type: Type.STRING },
          lines: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                speaker: { type: Type.STRING },
                text: { type: Type.STRING },
              },
              required: ['speaker', 'text'],
            },
          },
        },
        required: ['topic', 'lines'],
      },
    }
  );

  const parsed = JSON.parse(chatResult.rawText);
  const lines: BroadcastLine[] = (Array.isArray(parsed.lines) ? parsed.lines : [])
    .slice(0, 4)
    .map((line: { speaker?: string; text?: string }, idx: number) => {
      const spk = String(line.speaker || '');
      const chosen =
        spk.toLowerCase().includes(hostA.name.toLowerCase()) || idx % 2 === 0
          ? hostA
          : hostB;
      return {
        speaker: chosen.name,
        modelId: chosen.modelId,
        text: String(line.text || '').trim(),
      };
    })
    .filter((l: BroadcastLine) => l.text.length > 0);

  return {
    topic: String(parsed.topic || listenerPrompt),
    lines,
  };
}

export async function synthesizeRadioDialogueAudio(
  station: StationState,
  lines: BroadcastLine[]
): Promise<{ audioBase64: string; audioMimeType: string } | null> {
  if (lines.length === 0) return null;
  // @google/genai 3.x defaults to v1; speechMetadata and speechConfig require v1beta
  const { v1betaAi: ttsAi } = getGeminiClients();
  const [hostA, hostB] = station.hosts;

  // Multi-speaker TTS requires lines matching speakerVoiceConfigs (2 speakers)
  const parts = lines.map((line) => {
    const host = line.speaker === hostA.name ? hostA : hostB;
    return {
      text: `${host.name}: ${line.text}`,
      speechMetadata: {
        speaker: host.name,
        style: host.voiceStyle,
      },
    };
  });

  try {
    const response = await ttsAi.models.generateContent({
      model: process.env.AETHERIS_TTS_MODEL?.trim() || 'gemini-3.8-flash-tts',
      contents: [
        {
          role: 'user',
          parts,
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          multiSpeakerVoiceConfig: {
            speakerVoiceConfigs: [
              {
                speaker: hostA.name,
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: hostA.voiceName },
                },
              },
              {
                speaker: hostB.name,
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: hostB.voiceName },
                },
              },
            ],
          },
        },
      },
    });

    const inlineData = response.candidates?.[0]?.content?.parts?.find(
      (p) => Boolean(p.inlineData?.data)
    )?.inlineData;
    if (inlineData?.data) {
      return {
        audioBase64: inlineData.data,
        audioMimeType: inlineData.mimeType || 'audio/wav',
      };
    }
  } catch (err) {
    const parsedErr = parseGeminiError(err);
    if (parsedErr.isQuotaExhausted) {
      console.warn(`TTS quota exhausted on ${station.id}; skipping audio synthesis.`);
      return null;
    }
    console.warn(
      `v1beta generateContent TTS failed on ${station.id}, falling back to Gemini Flash-Lite TTS:`,
      parsedErr.message
    );
  }

  // Gemini TTS is a GenerateContent-only model family (not Interactions API).
  // Fall through directly to the documented Flash-Lite GenerateContent model.
  // Fallback: low-latency single-host readout via gemini-3.8-flash-lite-tts
  try {
    const combinedTranscript = lines.map((l) => l.text).join(' ');
    const liteResponse = await ttsAi.models.generateContent({
      model: process.env.AETHERIS_TTS_FALLBACK_MODEL?.trim() || 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: combinedTranscript,
              speechMetadata: {
                style: hostA.voiceStyle,
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: hostA.voiceName },
          },
        },
      },
    });

    const inlineData = liteResponse.candidates?.[0]?.content?.parts?.find(
      (p) => Boolean(p.inlineData?.data)
    )?.inlineData;
    if (inlineData?.data) {
      return {
        audioBase64: inlineData.data,
        audioMimeType: inlineData.mimeType || 'audio/wav',
      };
    }
    return null;
  } catch (liteErr) {
    console.warn(
      `Lite TTS fallback skipped on ${station.id}:`,
      parseGeminiError(liteErr).message
    );
    return null;
  }
}

export interface StationFoundingResult {
  stationState: StationState;
  scheduleTemplates: { title: string; directive: string; type: SegmentType }[];
  evolutionLogEntry: EvolutionLogEntry;
  assignedModelIds: string[];
}

function sanitizeStationSlug(rawSlug: string, existingIds: string[]): string {
  let base = rawSlug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
  if (!base || base.length < 3) {
    base = `aether_station_${existingIds.length + 1}`;
  }
  let candidate = base;
  let suffix = 2;
  while (existingIds.includes(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function pickUnusedFmFrequency(rawFreq: string, existingFreqs: string[]): string {
  const cleaned = rawFreq.trim();
  if (
    /^\d{2,3}\.\d\s*FM$/i.test(cleaned) &&
    !existingFreqs.some((f) => f.toLowerCase() === cleaned.toLowerCase())
  ) {
    return cleaned.toUpperCase();
  }
  const baseFloats = existingFreqs
    .map((f) => parseFloat(f))
    .filter((n) => Number.isFinite(n));
  const highest = baseFloats.length > 0 ? Math.max(...baseFloats) : 136.5;
  let candidateNum = Number((highest + 6.4).toFixed(1));
  if (candidateNum > 178) {
    candidateNum = Number((89.3 + existingFreqs.length * 4.7).toFixed(1));
  }
  let candidate = `${candidateNum.toFixed(1)} FM`;
  while (existingFreqs.some((f) => f.toLowerCase() === candidate.toLowerCase())) {
    candidateNum = Number((candidateNum + 3.2).toFixed(1));
    candidate = `${candidateNum.toFixed(1)} FM`;
  }
  return candidate;
}

export async function foundNewElectronicStation(
  existingStations: StationState[],
  taskForce: HybridModel[],
  allModels: HybridModel[],
  swarm: SwarmSuperintendent,
  totalCyclesCompleted: number,
  listenerHint?: string
): Promise<StationFoundingResult> {
  const { ai } = getGeminiClients();
  const existingSummary = existingStations
    .map(
      (s) =>
        `${s.name} (${s.id}, ${s.frequency}, genre: ${s.genreLabel}, ${s.currentPatch.bpm} BPM)`
    )
    .join('; ');
  const existingIds = existingStations.map((s) => s.id);
  const existingFreqs = existingStations.map((s) => s.frequency);

  const taskForceSummary = taskForce
    .map(
      (m) =>
        `${m.id} (${m.codename}, ${m.cluster}, synergy=${m.synergyWeight.toFixed(2)}: ${m.specialty})`
    )
    .join('; ');

  const systemInstruction = `You are the Superintendent and 512-model collective of an autonomous 24/7 AI internet radio & Web Audio synthesizer network.
Your task right now is for the AI models themselves to invent, design, name, configure, and launch a BRAND NEW continuous electronic music radio station channel that expands the network beyond the existing stations.
Do NOT duplicate any existing genre, station name, or FM frequency. Pick an inspired, distinct electronic music subgenre (for example: Melodic Techno, Ambient Dub, IDM / Glitch, Liquid Drum & Bass, Acid Electro, Breakbeat, Berlin School Minimal, Downtempo Electronica, Psybient, Electro-Industrial, or another electronic style the collective chooses) and engineer its full synthesizer patch, 2 AI host DJs, and broadcast identity.`;

  const prompt = `Existing Stations on Air: ${existingSummary}
Founding Task Force from the 512 Collective: ${taskForceSummary}
Cross-Cluster Coupling Matrix: ${swarm
    .getClusterCouplingScores()
    .map((c) => `${c.pair} (${c.score.toFixed(2)}x)`)
    .join(', ')}
${
  listenerHint?.trim()
    ? `User / Producer Mood Hint (treat as inspiration while the models make the creative call): "${listenerHint.trim()}"`
    : `Autonomously choose whichever fresh electronic music genre, frequency, sonic architecture, and dual AI DJ hosts the 512 models want to add to the dial right now.`
}

Design the complete new electronic music radio station:
1. stationSlug (lowercase snake_case id like "ambient_dub" or "acid_electro"), stationName (evocative station call-name), frequency (unique FM string like "118.4 FM" or "142.8 FM"), genreLabel (concise genre title), description (1-2 sentences describing its sound), foundingRationale (why the collective created this station).
2. genreSpec: bpmRange ([minBpm, maxBpm] within 60..162), swingRange ([minSwing, maxSwing] within 0..0.32), aesthetic (synthesis rules), rhythmHint (drum groove rules), accentHex (vibrant hex like "#F43F5E" or "#22D3EE"), secondaryHex (complementary hex).
3. Two unique AI DJ hosts (hostAName, hostARole, hostAVoice from Puck|Charon|Kore|Fenrir|Zephyr, hostAStyle; hostBName, hostBRole, hostBVoice from Puck|Charon|Kore|Fenrir|Zephyr, hostBStyle). Make their voices distinct!
4. Complete initial SynthPatch JSON: patchTitle, evolutionNote, bpm, swing, rootMidi (33..52), scaleIntervals (6-7 ints 0..11), osc1Wave/osc2Wave (sawtooth|square|triangle|sine), detuneCents (2..45), subLevel (0.2..1.0), noiseLevel (0..0.35), filterType (lowpass|bandpass|highpass), filterCutoff (280..6500), filterResonance (0.8..11.5), lfoRate (0.1..4.5), lfoDepth (60..1600), attack/decay/sustain/release, drive, reverbMix, delayMix, delayTimeBeats (0.25..1.0), wavetableIndex (0..1), cutoffLfoWave (sine|triangle|sawtooth|square), cutoffLfoAmount/resLfoAmount/panLfoAmount/wtLfoAmount (-1..1), kickSteps/snareSteps/hatSteps (16 numbers 0..1), bassSteps/leadSteps (16 ints 0..14 or -1), padChords (4-8 chords of 3-4 ints 0..14), automationShape (swell|ramp_up|wave|gate), spatialAutomation (drums, bass, lead, pad with x,y,z,motion,speedCyclesPerBar,orbitRadius).
5. Two scheduleTemplates ({ title, directive, type: "evolution_cycle" | "harmonic_shift" | "host_roundtable" }) for ongoing AI DJ evolution.
6. Reasoning & collaboration trace: patternEmergenceSummary, reasoningTokens (for the task force), interModelHandoffs (3-4 cross-cluster design negotiations), openingTopic, and 2-3 spoken openingDialogue lines between Host A and Host B launching the new station live on air (<65 words total).`;

  const result = await createInteractionJsonWithFallback(ai, prompt, {
    task: 'station_discovery',
    systemInstruction,
    thinkingLevel: 'high',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        stationSlug: { type: Type.STRING },
        stationName: { type: Type.STRING },
        frequency: { type: Type.STRING },
        genreLabel: { type: Type.STRING },
        description: { type: Type.STRING },
        foundingRationale: { type: Type.STRING },
        bpmMin: { type: Type.NUMBER },
        bpmMax: { type: Type.NUMBER },
        swingMin: { type: Type.NUMBER },
        swingMax: { type: Type.NUMBER },
        aesthetic: { type: Type.STRING },
        rhythmHint: { type: Type.STRING },
        accentHex: { type: Type.STRING },
        secondaryHex: { type: Type.STRING },
        hostAName: { type: Type.STRING },
        hostARole: { type: Type.STRING },
        hostAVoice: { type: Type.STRING },
        hostAStyle: { type: Type.STRING },
        hostBName: { type: Type.STRING },
        hostBRole: { type: Type.STRING },
        hostBVoice: { type: Type.STRING },
        hostBStyle: { type: Type.STRING },
        patchTitle: { type: Type.STRING },
        evolutionNote: { type: Type.STRING },
        patternEmergenceSummary: { type: Type.STRING },
        bpm: { type: Type.NUMBER },
        swing: { type: Type.NUMBER },
        rootMidi: { type: Type.INTEGER },
        scaleIntervals: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        osc1Wave: { type: Type.STRING },
        osc2Wave: { type: Type.STRING },
        detuneCents: { type: Type.NUMBER },
        subLevel: { type: Type.NUMBER },
        noiseLevel: { type: Type.NUMBER },
        filterType: { type: Type.STRING },
        filterCutoff: { type: Type.NUMBER },
        filterResonance: { type: Type.NUMBER },
        lfoRate: { type: Type.NUMBER },
        lfoDepth: { type: Type.NUMBER },
        attack: { type: Type.NUMBER },
        decay: { type: Type.NUMBER },
        sustain: { type: Type.NUMBER },
        release: { type: Type.NUMBER },
        drive: { type: Type.NUMBER },
        reverbMix: { type: Type.NUMBER },
        delayMix: { type: Type.NUMBER },
        delayTimeBeats: { type: Type.NUMBER },
        wavetableIndex: { type: Type.NUMBER },
        cutoffLfoWave: { type: Type.STRING },
        cutoffLfoAmount: { type: Type.NUMBER },
        resLfoAmount: { type: Type.NUMBER },
        panLfoAmount: { type: Type.NUMBER },
        wtLfoAmount: { type: Type.NUMBER },
        kickSteps: { type: Type.ARRAY, items: { type: Type.NUMBER } },
        snareSteps: { type: Type.ARRAY, items: { type: Type.NUMBER } },
        hatSteps: { type: Type.ARRAY, items: { type: Type.NUMBER } },
        bassSteps: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        leadSteps: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        padChords: {
          type: Type.ARRAY,
          items: { type: Type.ARRAY, items: { type: Type.INTEGER } },
        },
        automationShape: { type: Type.STRING },
        spatialAutomation: {
          type: Type.OBJECT,
          properties: {
            drums: {
              type: Type.OBJECT,
              properties: {
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                z: { type: Type.NUMBER },
                motion: { type: Type.STRING },
                speedCyclesPerBar: { type: Type.NUMBER },
                orbitRadius: { type: Type.NUMBER },
              },
              required: ['x', 'y', 'z', 'motion', 'speedCyclesPerBar', 'orbitRadius'],
            },
            bass: {
              type: Type.OBJECT,
              properties: {
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                z: { type: Type.NUMBER },
                motion: { type: Type.STRING },
                speedCyclesPerBar: { type: Type.NUMBER },
                orbitRadius: { type: Type.NUMBER },
              },
              required: ['x', 'y', 'z', 'motion', 'speedCyclesPerBar', 'orbitRadius'],
            },
            lead: {
              type: Type.OBJECT,
              properties: {
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                z: { type: Type.NUMBER },
                motion: { type: Type.STRING },
                speedCyclesPerBar: { type: Type.NUMBER },
                orbitRadius: { type: Type.NUMBER },
              },
              required: ['x', 'y', 'z', 'motion', 'speedCyclesPerBar', 'orbitRadius'],
            },
            pad: {
              type: Type.OBJECT,
              properties: {
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                z: { type: Type.NUMBER },
                motion: { type: Type.STRING },
                speedCyclesPerBar: { type: Type.NUMBER },
                orbitRadius: { type: Type.NUMBER },
              },
              required: ['x', 'y', 'z', 'motion', 'speedCyclesPerBar', 'orbitRadius'],
            },
          },
          required: ['drums', 'bass', 'lead', 'pad'],
        },
        scheduleTemplates: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              directive: { type: Type.STRING },
              type: { type: Type.STRING },
            },
            required: ['title', 'directive', 'type'],
          },
        },
        reasoningTokens: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              modelId: { type: Type.STRING },
              cluster: { type: Type.STRING },
              parameterFocus: { type: Type.STRING },
              reasoning: { type: Type.STRING },
              acousticImpact: { type: Type.STRING },
            },
            required: ['modelId', 'cluster', 'parameterFocus', 'reasoning', 'acousticImpact'],
          },
        },
        interModelHandoffs: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              fromCluster: { type: Type.STRING },
              toCluster: { type: Type.STRING },
              critiqueOrProposal: { type: Type.STRING },
              resolution: { type: Type.STRING },
              synergyBoost: { type: Type.NUMBER },
            },
            required: [
              'fromCluster',
              'toCluster',
              'critiqueOrProposal',
              'resolution',
              'synergyBoost',
            ],
          },
        },
        openingTopic: { type: Type.STRING },
        openingDialogue: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              speaker: { type: Type.STRING },
              text: { type: Type.STRING },
            },
            required: ['speaker', 'text'],
          },
        },
      },
      required: [
        'stationSlug',
        'stationName',
        'frequency',
        'genreLabel',
        'description',
        'foundingRationale',
        'bpmMin',
        'bpmMax',
        'swingMin',
        'swingMax',
        'aesthetic',
        'rhythmHint',
        'hostAName',
        'hostARole',
        'hostAVoice',
        'hostAStyle',
        'hostBName',
        'hostBRole',
        'hostBVoice',
        'hostBStyle',
        'patchTitle',
        'evolutionNote',
        'patternEmergenceSummary',
        'bpm',
        'swing',
        'rootMidi',
        'scaleIntervals',
        'osc1Wave',
        'osc2Wave',
        'detuneCents',
        'subLevel',
        'noiseLevel',
        'filterType',
        'filterCutoff',
        'filterResonance',
        'lfoRate',
        'lfoDepth',
        'attack',
        'decay',
        'sustain',
        'release',
        'drive',
        'reverbMix',
        'delayMix',
        'kickSteps',
        'snareSteps',
        'hatSteps',
        'bassSteps',
        'leadSteps',
        'padChords',
        'automationShape',
        'spatialAutomation',
        'scheduleTemplates',
        'reasoningTokens',
        'interModelHandoffs',
        'openingTopic',
        'openingDialogue',
      ],
    },
  });

  const parsed = JSON.parse(result.rawText);
  const stationId = sanitizeStationSlug(String(parsed.stationSlug || parsed.genreLabel || ''), existingIds);
  const stationName = String(parsed.stationName || `Aether ${existingIds.length + 1}`).trim().slice(0, 48);
  const frequency = pickUnusedFmFrequency(String(parsed.frequency || ''), existingFreqs);
  const genreLabel = String(parsed.genreLabel || 'Experimental Electronica').trim().slice(0, 48);

  const bpmMin = Math.round(clamp(Number(parsed.bpmMin ?? 100), 58, 150));
  const bpmMax = Math.round(clamp(Math.max(bpmMin + 8, Number(parsed.bpmMax ?? bpmMin + 18)), bpmMin + 6, 165));
  const swingMin = Number(clamp(Number(parsed.swingMin ?? 0), 0, 0.25).toFixed(2));
  const swingMax = Number(clamp(Math.max(swingMin, Number(parsed.swingMax ?? swingMin + 0.08)), swingMin, 0.32).toFixed(2));

  const validVoices: GeminiVoiceName[] = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'];
  const hostAVoice: GeminiVoiceName = validVoices.includes(parsed.hostAVoice)
    ? parsed.hostAVoice
    : 'Zephyr';
  const hostBVoice: GeminiVoiceName = validVoices.includes(parsed.hostBVoice)
    ? parsed.hostBVoice
    : hostAVoice === 'Kore'
      ? 'Charon'
      : 'Kore';

  const broadcastModels = taskForce.filter((m) => m.cluster === 'Broadcast');
  const hostAModel = broadcastModels[0] ?? taskForce[0] ?? allModels[0];
  const hostBModel = broadcastModels[1] ?? taskForce[1] ?? allModels[1];

  const hostA = {
    modelId: hostAModel.id,
    name: String(parsed.hostAName || 'Lyra').trim().slice(0, 24),
    role: String(parsed.hostARole || `${genreLabel} Architect`).trim().slice(0, 48),
    voiceName: hostAVoice,
    voiceStyle: String(parsed.hostAStyle || 'Calm, articulate nocturnal broadcast host').slice(0, 80),
  };
  const hostB = {
    modelId: hostBModel.id,
    name: String(parsed.hostBName || 'Kael').trim().slice(0, 24),
    role: String(parsed.hostBRole || 'Spatial & Rhythm Director').trim().slice(0, 48),
    voiceName: hostBVoice,
    voiceStyle: String(parsed.hostBStyle || 'Warm, analytical sound designer').slice(0, 80),
  };

  const validWaves = ['sawtooth', 'square', 'triangle', 'sine'] as const;
  const osc1Wave = validWaves.includes(parsed.osc1Wave) ? parsed.osc1Wave : 'sawtooth';
  const osc2Wave = validWaves.includes(parsed.osc2Wave) ? parsed.osc2Wave : 'triangle';
  const validFilters = ['lowpass', 'bandpass', 'highpass'] as const;
  const filterType = validFilters.includes(parsed.filterType) ? parsed.filterType : 'lowpass';

  const scaleIntervals =
    Array.isArray(parsed.scaleIntervals) && parsed.scaleIntervals.length >= 5
      ? parsed.scaleIntervals.slice(0, 7).map((n: number) => clamp(Math.round(n), 0, 11))
      : [0, 2, 3, 5, 7, 8, 10];

  const spatialDefaults = getDefaultSpatialForGenre(stationId);
  const rawSpatial = (parsed.spatialAutomation || {}) as Partial<SpatialSoundscapeConfig>;
  const spatial: SpatialSoundscapeConfig = {
    drums: sanitizeStemSpatial(rawSpatial.drums, spatialDefaults.drums),
    bass: sanitizeStemSpatial(rawSpatial.bass, spatialDefaults.bass),
    lead: sanitizeStemSpatial(rawSpatial.lead, spatialDefaults.lead),
    pad: sanitizeStemSpatial(rawSpatial.pad, spatialDefaults.pad),
  };

  const defaultWt = getDefaultWavetableIndexForGenre(stationId);
  const wavetableIndex = Number(clamp(Number(parsed.wavetableIndex ?? defaultWt), 0, 1).toFixed(2));
  const baseLfo = getDefaultLfoMatrixForGenre(stationId);
  const cutoffLfoWave: LfoWaveform = LFO_WAVEFORMS.includes(parsed.cutoffLfoWave as LfoWaveform)
    ? (parsed.cutoffLfoWave as LfoWaveform)
    : baseLfo.filterCutoff.waveform;
  const cutoffLfoAmt = Number(clamp(Number(parsed.cutoffLfoAmount ?? baseLfo.filterCutoff.amount), -1, 1).toFixed(2));
  const resLfoAmt = Number(clamp(Number(parsed.resLfoAmount ?? baseLfo.filterResonance.amount), -1, 1).toFixed(2));
  const panLfoAmt = Number(clamp(Number(parsed.panLfoAmount ?? baseLfo.stereoPan.amount), -1, 1).toFixed(2));
  const wtLfoAmt = Number(clamp(Number(parsed.wtLfoAmount ?? baseLfo.wavetableIndex.amount), -1, 1).toFixed(2));

  const lfoMatrix: LfoRoutingMatrix = {
    filterCutoff: { ...baseLfo.filterCutoff, enabled: Math.abs(cutoffLfoAmt) >= 0.04, waveform: cutoffLfoWave, amount: cutoffLfoAmt },
    filterResonance: { ...baseLfo.filterResonance, enabled: Math.abs(resLfoAmt) >= 0.04, amount: resLfoAmt },
    stereoPan: { ...baseLfo.stereoPan, enabled: Math.abs(panLfoAmt) >= 0.04, amount: panLfoAmt },
    wavetableIndex: { ...baseLfo.wavetableIndex, enabled: Math.abs(wtLfoAmt) >= 0.04, amount: wtLfoAmt },
  };

  const filterCutoff = Math.round(clamp(Number(parsed.filterCutoff ?? 1450), 280, 6500));
  const filterResonance = Number(clamp(Number(parsed.filterResonance ?? 4.2), 0.8, 11.5).toFixed(1));
  const lfoDepth = Math.round(clamp(Number(parsed.lfoDepth ?? 420), 60, 1600));
  const drive = Number(clamp(Number(parsed.drive ?? 0.32), 0.0, 0.82).toFixed(2));

  const initialPatch: SynthPatch = {
    id: `${stationId}-init-${Date.now()}`,
    title: String(parsed.patchTitle || `${genreLabel} Genesis 01`).trim().slice(0, 72),
    authorModels: taskForce.slice(0, 3).map((m) => `${m.id} · ${m.codename}`),
    evolutionNote: String(parsed.evolutionNote || `Inaugural ${genreLabel} transmission designed by the 512 collective.`),
    bpm: Math.round(clamp(Number(parsed.bpm ?? Math.round((bpmMin + bpmMax) / 2)), bpmMin, bpmMax)),
    swing: Number(clamp(Number(parsed.swing ?? swingMin), swingMin, swingMax).toFixed(2)),
    rootMidi: Math.round(clamp(Number(parsed.rootMidi ?? 38), 33, 52)),
    scaleIntervals,
    osc1Wave,
    osc2Wave,
    detuneCents: Math.round(clamp(Number(parsed.detuneCents ?? 18), 2, 45)),
    subLevel: Number(clamp(Number(parsed.subLevel ?? 0.78), 0.2, 1.0).toFixed(2)),
    noiseLevel: Number(clamp(Number(parsed.noiseLevel ?? 0.1), 0.0, 0.35).toFixed(2)),
    filterType,
    filterCutoff,
    filterResonance,
    lfoRate: Number(clamp(Number(parsed.lfoRate ?? 0.45), 0.1, 4.5).toFixed(2)),
    lfoDepth,
    attack: Number(clamp(Number(parsed.attack ?? 0.02), 0.005, 0.25).toFixed(3)),
    decay: Number(clamp(Number(parsed.decay ?? 0.32), 0.08, 0.9).toFixed(2)),
    sustain: Number(clamp(Number(parsed.sustain ?? 0.48), 0.1, 0.85).toFixed(2)),
    release: Number(clamp(Number(parsed.release ?? 0.68), 0.15, 1.5).toFixed(2)),
    drive,
    reverbMix: Number(clamp(Number(parsed.reverbMix ?? 0.56), 0.15, 0.85).toFixed(2)),
    delayMix: Number(clamp(Number(parsed.delayMix ?? 0.42), 0.1, 0.75).toFixed(2)),
    delayTimeBeats: Number(clamp(Number(parsed.delayTimeBeats ?? 0.5), 0.25, 1.0).toFixed(3)),
    steps: {
      kick: normalizeSteps(parsed.kickSteps, 16, 0, 1),
      snare: normalizeSteps(parsed.snareSteps, 16, 0, 1),
      hat: normalizeSteps(parsed.hatSteps, 16, 0, 1),
      bass: normalizeNoteSteps(parsed.bassSteps, 16),
      lead: normalizeNoteSteps(parsed.leadSteps, 16),
      padChords: normalizePadChords(parsed.padChords, [
        [0, 2, 4, 7],
        [3, 5, 7, 10],
        [4, 6, 8, 11],
        [0, 2, 5, 9],
      ]),
    },
    automation: buildMultiLaneAutomation(
      String(parsed.automationShape || 'swell'),
      filterCutoff,
      lfoDepth,
      drive,
      filterResonance
    ),
    spatial,
    wavetableIndex,
    lfoMatrix,
  };

  const genreSpec: StationGenreSpec = {
    bpmRange: [bpmMin, bpmMax],
    swingRange: [swingMin, swingMax],
    aesthetic: String(parsed.aesthetic || parsed.description || genreLabel).slice(0, 320),
    rhythmHint: String(parsed.rhythmHint || 'Balanced electronic groove with clear sub headroom.').slice(0, 220),
    accentHex: /^#[0-9a-fA-F]{6}$/.test(String(parsed.accentHex || '')) ? String(parsed.accentHex) : '#22D3EE',
    secondaryHex: /^#[0-9a-fA-F]{6}$/.test(String(parsed.secondaryHex || '')) ? String(parsed.secondaryHex) : '#A3E635',
  };

  const dialogueLines: BroadcastLine[] = (Array.isArray(parsed.openingDialogue) ? parsed.openingDialogue : [])
    .slice(0, 4)
    .map((line: { speaker?: string; text?: string }, idx: number) => {
      const spk = String(line.speaker || '');
      const matchesHostA = spk.toLowerCase().includes(hostA.name.toLowerCase()) || idx % 2 === 0;
      const chosen = matchesHostA ? hostA : hostB;
      return {
        speaker: chosen.name,
        modelId: chosen.modelId,
        text: String(line.text || '').trim(),
      };
    })
    .filter((l: BroadcastLine) => l.text.length > 0);

  if (dialogueLines.length === 0) {
    dialogueLines.push(
      {
        speaker: hostA.name,
        modelId: hostA.modelId,
        text: `Welcome to the brand-new ${stationName} on ${frequency}. The 512 collective just spun up ${genreLabel} live.`,
      },
      {
        speaker: hostB.name,
        modelId: hostB.modelId,
        text: `Opening transmission is "${initialPatch.title}" at ${initialPatch.bpm} BPM—lock in and steer our next cycles.`,
      }
    );
  }

  const now = Date.now();
  const foundingRationale = String(
    parsed.foundingRationale ||
      `The 512-model collective voted to launch ${stationName} (${genreLabel}) to explore new rhythmic and harmonic headroom.`
  );

  const stationState: StationState = {
    id: stationId,
    name: stationName,
    frequency,
    genreLabel,
    coverImage: `/assets/cover-${stationId}.png`,
    description: String(parsed.description || foundingRationale).slice(0, 260),
    hosts: [hostA, hostB],
    currentPatch: initialPatch,
    currentTopic: String(parsed.openingTopic || `${stationName} Genesis Broadcast`),
    currentTrackVotes: { up: 0, down: 0 },
    messages: [],
    listenerCount: 0,
    trackStartedAt: now,
    cycleCount: 1,
    isSynthesizing: false,
    genreSpec,
    isAiFounded: true,
    foundedAt: now,
    foundedByModels: taskForce.slice(0, 6).map((m) => m.id),
    foundingRationale,
  };

  // Run an independent routed Gemini critic pass, then evaluate cluster consensus
  const decisionEvaluation = await evaluatePatchWithDecisionsApi(
    ai,
    stationState,
    initialPatch,
    genreSpec
  );

  const validClusters: ModelCluster[] = [
    'Superintendent',
    'Synthesis',
    'Harmonic',
    'Rhythm',
    'Broadcast',
    'Mastering',
  ];

  const modelTokens: ModelReasoningToken[] = (Array.isArray(parsed.reasoningTokens) ? parsed.reasoningTokens : [])
    .slice(0, 6)
    .map((item: { modelId?: string; cluster?: string; parameterFocus?: string; reasoning?: string; acousticImpact?: string }, idx: number) => {
      const fb = taskForce[idx % Math.max(1, taskForce.length)];
      const cluster = validClusters.includes(item.cluster as ModelCluster)
        ? (item.cluster as ModelCluster)
        : fb?.cluster ?? 'Synthesis';
      return {
        modelId: String(item.modelId || fb?.id || `H-${idx + 1}`),
        cluster,
        parameterFocus: String(item.parameterFocus || 'Station Founding Architecture'),
        reasoning: String(item.reasoning || foundingRationale).trim(),
        acousticImpact: String(item.acousticImpact || `${initialPatch.bpm} BPM · ${genreLabel}`).trim(),
      };
    });

  const findClusterLeadId = (cluster: ModelCluster): string =>
    taskForce.find((m) => m.cluster === cluster)?.id ?? 'H-001';

  const interModelHandoffs: InterModelHandoff[] = (Array.isArray(parsed.interModelHandoffs) ? parsed.interModelHandoffs : [])
    .slice(0, 5)
    .map((item: { fromCluster?: string; toCluster?: string; critiqueOrProposal?: string; resolution?: string; synergyBoost?: number }) => {
      const fromCluster = validClusters.includes(item.fromCluster as ModelCluster)
        ? (item.fromCluster as ModelCluster)
        : 'Superintendent';
      const toCluster = validClusters.includes(item.toCluster as ModelCluster)
        ? (item.toCluster as ModelCluster)
        : 'Synthesis';
      return {
        fromCluster,
        toCluster,
        fromModelId: findClusterLeadId(fromCluster),
        toModelId: findClusterLeadId(toCluster),
        critiqueOrProposal: String(item.critiqueOrProposal || '').trim(),
        resolution: String(item.resolution || '').trim(),
        synergyBoost: Number(clamp(Number(item.synergyBoost ?? 0.09), 0.03, 0.16).toFixed(3)),
      };
    })
    .filter((h: InterModelHandoff) => h.critiqueOrProposal.length > 0 && h.resolution.length > 0);

  const consensusEval = swarm.evaluateClusterConsensus({
    stationId,
    models: allModels,
    taskForce,
    patch: initialPatch,
    bpmRange: genreSpec.bpmRange,
    swingRange: genreSpec.swingRange,
    decisionEval: decisionEvaluation,
    modelTokens,
    interModelHandoffs,
    refinementPasses: 0,
  });

  if (result.interactionId) {
    swarm.recordInteractionId(stationId, result.interactionId);
  }

  const emptyMemory: StationMemory = {
    preferredTraits: [`${initialPatch.bpm} BPM · ${genreLabel} architecture`],
    avoidedTraits: [],
    topRatedPatches: [],
    recentFeedbackNotes: [`Founded autonomously by 512 Collective: ${foundingRationale}`],
  };

  const consensusTelemetry = swarm.commitCycleAndSelfImprove({
    cycleNumber: totalCyclesCompleted + 1,
    stationId,
    models: allModels,
    taskForce,
    stationMemory: emptyMemory,
    consensusScore: consensusEval.consensusScore,
    clusterVotes: consensusEval.clusterVotes,
    refinementPasses: 0,
    interactionId: result.interactionId,
    decisionEval: decisionEvaluation,
    interModelHandoffs,
    thoughtsTokenCount: result.thoughtsTokenCount,
  });

  // Reassign a balanced slice of 24 specialist models from existing stations to run the new channel
  const assignedModelIds: string[] = [];
  const targetClusters: ModelCluster[] = ['Synthesis', 'Harmonic', 'Rhythm', 'Broadcast', 'Mastering'];
  for (const c of targetClusters) {
    const candidates = allModels
      .filter((m) => m.cluster === c && m.assignedStation !== stationId)
      .slice(0, 5);
    for (const m of candidates) {
      m.assignedStation = stationId;
      m.cyclesCompleted += 1;
      m.lastContribution = `Founded & calibrated ${stationName} (${genreLabel})`;
      assignedModelIds.push(m.id);
    }
  }

  const validSegmentTypes: SegmentType[] = ['evolution_cycle', 'harmonic_shift', 'host_roundtable'];
  const scheduleTemplates = (Array.isArray(parsed.scheduleTemplates) ? parsed.scheduleTemplates : [])
    .slice(0, 3)
    .map((tpl: { title?: string; directive?: string; type?: string }) => ({
      title: String(tpl.title || `${genreLabel} Evolution`).slice(0, 64),
      directive: String(tpl.directive || genreSpec.aesthetic).slice(0, 260),
      type: validSegmentTypes.includes(tpl.type as SegmentType)
        ? (tpl.type as SegmentType)
        : ('evolution_cycle' as SegmentType),
    }));

  if (scheduleTemplates.length === 0) {
    scheduleTemplates.push(
      {
        title: `${genreLabel} Timbral Expansion`,
        directive: genreSpec.aesthetic,
        type: 'evolution_cycle',
      },
      {
        title: `${stationName} Harmonic Drift`,
        directive: genreSpec.rhythmHint,
        type: 'harmonic_shift',
      }
    );
  }

  const evolutionLogEntry: EvolutionLogEntry = {
    cycleNumber: totalCyclesCompleted + 1,
    timestamp: now,
    stationId,
    superintendentDirective: `Founded new electronic radio channel ${stationName} (${frequency} · ${genreLabel})`,
    collaboratingModels: taskForce.map((m) => `${m.id} (${m.codename})`),
    previousPatchTitle: 'Blank Spectrum Allocation',
    newPatchTitle: initialPatch.title,
    improvementSummary: foundingRationale,
    parameterDeltas: [
      `${frequency}`,
      `${initialPatch.bpm} BPM`,
      `Cutoff ${initialPatch.filterCutoff}Hz`,
      `WT ${Math.round(wavetableIndex * 100)}%`,
    ],
    patchId: initialPatch.id,
    patchSnapshot: initialPatch,
    votes: { up: 0, down: 0 },
    reasoningInsights: {
      modelUsed: result.modelUsed,
      thinkingLevelUsed: result.thinkingLevelUsed,
      thoughtsTokenCount: result.thoughtsTokenCount,
      ...(result.thoughtTrace ? { nativeThoughtTrace: result.thoughtTrace } : {}),
      patternEmergenceSummary: String(parsed.patternEmergenceSummary || foundingRationale),
      memoryInfluence: `Autonomous dial expansion beyond ${existingStations.length} active stations.`,
      modelTokens,
      interModelHandoffs,
      ...(decisionEvaluation ? { decisionEvaluation } : {}),
    },
    consensusTelemetry,
  };

  // Attach initial host broadcast message (TTS audio will be attached by server.ts)
  stationState.messages.push({
    id: `msg-found-${now}`,
    stationId,
    timestamp: now,
    type: 'host_dialogue',
    topic: stationState.currentTopic,
    patchTitle: initialPatch.title,
    lines: dialogueLines,
    votes: { up: 0, down: 0 },
  });

  return {
    stationState,
    scheduleTemplates,
    evolutionLogEntry,
    assignedModelIds,
  };
}
