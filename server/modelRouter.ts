export type AiTask =
  | 'composition'
  | 'refinement'
  | 'evaluation'
  | 'broadcast'
  | 'station_discovery';

export type ThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface ModelRoute {
  task: AiTask;
  primary: string;
  fallbacks: string[];
  thinkingLevel: ThinkingLevel;
  rationale: string;
}

interface ModelStats {
  attempts: number;
  successes: number;
  failures: number;
  totalLatencyMs: number;
  lastUsedAt: number | null;
  lastSuccessAt: number | null;
  lastError: string | null;
  cooldownUntil: number;
  tasks: Record<string, number>;
}

const ROUTES: Record<AiTask, Omit<ModelRoute, 'task'>> = {
  composition: {
    primary: 'gemini-4-carbon',
    fallbacks: ['gemini-4-argon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    thinkingLevel: 'high',
    rationale: 'Highest-depth multi-step composition and Superintendent patch design.',
  },
  refinement: {
    primary: 'gemini-4-neon',
    fallbacks: ['gemini-4-argon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    thinkingLevel: 'high',
    rationale: 'Independent critique, structured evaluation and targeted refinement.',
  },
  evaluation: {
    primary: 'gemini-4-neon',
    fallbacks: ['gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    thinkingLevel: 'medium',
    rationale: 'Consistent rubric scoring and mix-readiness checks.',
  },
  broadcast: {
    primary: 'gemini-4-hydrogen',
    fallbacks: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    thinkingLevel: 'low',
    rationale: 'Low-latency live listener responses and short DJ dialogue.',
  },
  station_discovery: {
    primary: 'gemini-4-carbon',
    fallbacks: ['gemini-4-argon', 'gemini-4-neon', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    thinkingLevel: 'high',
    rationale: 'Long-horizon station concept, identity and instrument design.',
  },
};

const MODEL_ENV: Record<AiTask, string> = {
  composition: 'AETHERIS_MODEL_COMPOSITION',
  refinement: 'AETHERIS_MODEL_REFINEMENT',
  evaluation: 'AETHERIS_MODEL_EVALUATION',
  broadcast: 'AETHERIS_MODEL_BROADCAST',
  station_discovery: 'AETHERIS_MODEL_STATION_DISCOVERY',
};

export const DEFAULT_AI_INTERACTION_TIMEOUT_MS = 45_000;
const MIN_AI_INTERACTION_TIMEOUT_MS = 5_000;
const MAX_AI_INTERACTION_TIMEOUT_MS = 120_000;

export function getAiInteractionTimeoutMs(): number {
  const raw = process.env.AETHERIS_AI_INTERACTION_TIMEOUT_MS?.trim();
  if (!raw) return DEFAULT_AI_INTERACTION_TIMEOUT_MS;

  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_AI_INTERACTION_TIMEOUT_MS;
  return Math.min(
    MAX_AI_INTERACTION_TIMEOUT_MS,
    Math.max(MIN_AI_INTERACTION_TIMEOUT_MS, Math.round(parsed))
  );
}

const stats = new Map<string, ModelStats>();

function getStats(modelId: string): ModelStats {
  let entry = stats.get(modelId);
  if (!entry) {
    entry = {
      attempts: 0,
      successes: 0,
      failures: 0,
      totalLatencyMs: 0,
      lastUsedAt: null,
      lastSuccessAt: null,
      lastError: null,
      cooldownUntil: 0,
      tasks: {},
    };
    stats.set(modelId, entry);
  }
  return entry;
}

function configuredModel(task: AiTask): string {
  const override = process.env[MODEL_ENV[task]]?.trim();
  return override || ROUTES[task].primary;
}

export function getModelRoute(task: AiTask): ModelRoute {
  const route = ROUTES[task];
  const primary = configuredModel(task);
  const fallbacks = [...new Set([...(primary === route.primary ? [] : [route.primary]), ...route.fallbacks])]
    .filter((modelId) => modelId !== primary);
  return { task, primary, fallbacks, thinkingLevel: route.thinkingLevel, rationale: route.rationale };
}

export function getModelCandidates(task: AiTask, preferredModel?: string): string[] {
  const route = getModelRoute(task);
  const primary = preferredModel?.trim() || route.primary;
  const fallbacks = [...new Set([route.primary, ...route.fallbacks])]
    .filter((modelId) => modelId && modelId !== primary);
  const originalOrder = new Map(fallbacks.map((modelId, index) => [modelId, index]));
  const now = Date.now();

  fallbacks.sort((a, b) => {
    const aStats = stats.get(a);
    const bStats = stats.get(b);
    const aCooling = Boolean(aStats && aStats.cooldownUntil > now);
    const bCooling = Boolean(bStats && bStats.cooldownUntil > now);
    if (aCooling !== bCooling) return aCooling ? 1 : -1;

    const aHasHistory = Boolean(aStats?.attempts);
    const bHasHistory = Boolean(bStats?.attempts);
    if (aHasHistory && bHasHistory) {
      const aSuccessRate = aStats!.successes / aStats!.attempts;
      const bSuccessRate = bStats!.successes / bStats!.attempts;
      if (aSuccessRate !== bSuccessRate) return bSuccessRate - aSuccessRate;

      const aLatency = aStats!.totalLatencyMs / aStats!.attempts;
      const bLatency = bStats!.totalLatencyMs / bStats!.attempts;
      if (aLatency !== bLatency) return aLatency - bLatency;
    }

    return (originalOrder.get(a) ?? 0) - (originalOrder.get(b) ?? 0);
  });

  return [primary, ...fallbacks];
}

export function resolveThinkingLevel(modelId: string, requested: ThinkingLevel): ThinkingLevel {
  const model = modelId.toLowerCase();
  if (model.includes('gemini-4-carbon') || model.includes('gemini-4-argon')) {
    if (requested === 'xhigh') return 'high';
    if (requested === 'minimal') return 'low';
    return requested;
  }
  if (model.includes('gemini-4-neon') || model.includes('gemini-4-hydrogen')) {
    return requested === 'minimal' ? 'low' : requested;
  }
  if (model.includes('flash-lite')) return 'minimal';
  return requested === 'xhigh' || requested === 'minimal' ? 'high' : requested;
}

export function isModelTemporarilyUnavailable(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  return (
    message.includes('404') ||
    message.includes('not_found') ||
    message.includes('not found') ||
    message.includes('unknown model') ||
    message.includes('model is not available') ||
    message.includes('model not available') ||
    message.includes('unsupported model') ||
    message.includes('model does not exist')
  );
}

export function recordModelAttempt(
  modelId: string,
  task: AiTask,
  outcome: 'success' | 'failure',
  latencyMs: number,
  errorMessage?: string
): void {
  const entry = getStats(modelId);
  entry.attempts += 1;
  entry.totalLatencyMs += Math.max(0, latencyMs);
  entry.lastUsedAt = Date.now();
  entry.tasks[task] = (entry.tasks[task] ?? 0) + 1;
  if (outcome === 'success') {
    entry.successes += 1;
    entry.lastSuccessAt = entry.lastUsedAt;
    entry.lastError = null;
    entry.cooldownUntil = 0;
  } else {
    entry.failures += 1;
    entry.lastError = (errorMessage ?? 'Model request failed').slice(0, 180);
  }
}

export function coolDownModel(modelId: string, durationMs: number, reason: string): void {
  const entry = getStats(modelId);
  entry.cooldownUntil = Math.max(entry.cooldownUntil, Date.now() + Math.max(0, durationMs));
  entry.lastError = reason.slice(0, 180);
}

export function getAiModelTelemetry() {
  const now = Date.now();
  const tasks = (Object.keys(ROUTES) as AiTask[]).map((task) => {
    const route = getModelRoute(task);
    return {
      task,
      primary: route.primary,
      fallbacks: route.fallbacks,
      thinkingLevel: route.thinkingLevel,
      rationale: route.rationale,
    };
  });
  const models = [...stats.entries()].map(([modelId, value]) => ({
    modelId,
    attempts: value.attempts,
    successes: value.successes,
    failures: value.failures,
    successRate: value.attempts ? Number((value.successes / value.attempts).toFixed(3)) : null,
    averageLatencyMs: value.attempts ? Math.round(value.totalLatencyMs / value.attempts) : null,
    lastUsedAt: value.lastUsedAt,
    lastSuccessAt: value.lastSuccessAt,
    cooldownUntil: value.cooldownUntil > now ? value.cooldownUntil : null,
    lastError: value.lastError,
    tasks: value.tasks,
  }));
  return {
    provider: 'Google Gemini',
    routingMode: 'capability-aware with health-scored fallback ordering',
    telemetryScope: 'since process start; in-memory only; resets on server restart',
    specialistLayer: {
      logicalAgents: 512,
      note: 'The 512 H-### entries are logical specialist roles in the application registry. They are orchestrated through the runtime model routes below; they are not 512 separately provisioned Gemini model instances.',
    },
    modelCouncil: {
      enabled: process.env.AETHERIS_AI_COUNCIL_ENABLED === 'true',
      secondOpinionModel: process.env.AETHERIS_AI_COUNCIL_MODEL?.trim() || 'gemini-4-argon',
      policy: 'Parallel independent patch critique; a single healthy result is accepted when the second model is unavailable.',
    },
    tasks,
    models,
  };
}
