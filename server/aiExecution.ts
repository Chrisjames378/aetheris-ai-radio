import type { AiTask } from './modelRouter.ts';

export type AiWorkTask = AiTask | 'embedding' | 'tts';
export type AiCallUsage = {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  inputCharacters?: number;
};

export type AiExecutionLimitReason = 'deadline' | 'model_calls' | 'output_tokens';

export class AiExecutionLimitError extends Error {
  readonly reason: AiExecutionLimitReason;

  constructor(reason: AiExecutionLimitReason, message: string) {
    super(message);
    this.name = 'AiExecutionLimitError';
    this.reason = reason;
  }
}

export function isAiExecutionLimitError(error: unknown): error is AiExecutionLimitError {
  return error instanceof AiExecutionLimitError;
}

interface TaskPolicy {
  maxCalls: number;
  maxOutputTokens: number | null;
}

const DEFAULT_TASK_POLICIES: Record<AiWorkTask, TaskPolicy> = {
  composition: { maxCalls: 8, maxOutputTokens: 65_536 },
  refinement: { maxCalls: 8, maxOutputTokens: 65_536 },
  evaluation: { maxCalls: 12, maxOutputTokens: 65_536 },
  broadcast: { maxCalls: 4, maxOutputTokens: 16_384 },
  station_discovery: { maxCalls: 8, maxOutputTokens: 65_536 },
  embedding: { maxCalls: 1, maxOutputTokens: null },
  tts: { maxCalls: 2, maxOutputTokens: null },
};

interface TaskUsageState {
  calls: number;
  outputTokens: number;
  pendingOutputTokens: number;
  maxCalls: number;
  maxOutputTokens: number | null;
}

interface ProviderUsageAggregate {
  provider: 'google-gemini';
  model: string;
  task: AiWorkTask;
  stationId: string;
  calls: number;
  successes: number;
  failures: number;
  cancellations: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  inputCharacters: number;
  usageUnavailableCalls: number;
  unpricedCalls: number;
  estimatedCostUsd: number | null;
  lastCallAt: number;
}

const usageAggregates = new Map<string, ProviderUsageAggregate>();
const activeExecutions = new Map<string, AiTaskExecution>();
const MAX_USAGE_AGGREGATES = 256;
const MAX_ACTIVE_EXECUTIONS = 128;
let executionSequence = 0;

function envInteger(name: string, fallback: number, minimum = 0): number {
  const raw = process.env[name];
  if (!raw?.trim()) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum) return fallback;
  return value;
}

function envRate(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function modelRateEnvName(model: string, direction: 'INPUT' | 'OUTPUT'): string {
  const modelToken = model.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  return `AETHERIS_AI_PRICE_${modelToken}_${direction}_USD_PER_MILLION_TOKENS`;
}

function cloneAggregate(aggregate: ProviderUsageAggregate) {
  return { ...aggregate };
}

export class AiTaskExecution {
  readonly id: string;
  readonly task: AiTask;
  readonly stationId: string;
  readonly startedAt: number;
  readonly deadlineAt: number;
  readonly signal: AbortSignal;

  private readonly controller = new AbortController();
  private readonly policies = new Map<AiWorkTask, TaskUsageState>();
  private readonly deadlineTimer: ReturnType<typeof setTimeout>;
  private disposed = false;

  constructor(task: AiTask, stationId: string, timeoutMs?: number) {
    this.task = task;
    this.stationId = stationId || 'unknown';
    this.startedAt = Date.now();
    const taskKey = task.toUpperCase();
    const configuredTimeout = envInteger(
      `AETHERIS_AI_DEADLINE_${taskKey}_MS`,
      envInteger('AETHERIS_AI_TASK_DEADLINE_MS', 300_000, 1),
      1
    );
    const timeout = timeoutMs === undefined ? configuredTimeout : Math.max(1, timeoutMs);
    this.deadlineAt = this.startedAt + timeout;
    this.id = `ai-${this.startedAt}-${++executionSequence}`;
    this.signal = this.controller.signal;
    this.deadlineTimer = setTimeout(() => {
      this.abort(new AiExecutionLimitError('deadline', `AI ${task} task exceeded its ${timeout}ms deadline.`));
    }, timeout);

    if (activeExecutions.size >= MAX_ACTIVE_EXECUTIONS) {
      const oldestId = activeExecutions.keys().next().value;
      if (oldestId) activeExecutions.delete(oldestId);
    }
    activeExecutions.set(this.id, this);
  }

  private stateFor(task: AiWorkTask): TaskUsageState {
    let state = this.policies.get(task);
    if (state) return state;

    const defaults = DEFAULT_TASK_POLICIES[task];
    const taskKey = task.toUpperCase();
    state = {
      calls: 0,
      outputTokens: 0,
      pendingOutputTokens: 0,
      maxCalls: envInteger(`AETHERIS_AI_BUDGET_${taskKey}_MAX_CALLS`, defaults.maxCalls),
      maxOutputTokens: defaults.maxOutputTokens === null
        ? null
        : envInteger(
            `AETHERIS_AI_BUDGET_${taskKey}_MAX_OUTPUT_TOKENS`,
            defaults.maxOutputTokens
          ),
    };
    this.policies.set(task, state);
    return state;
  }

  remainingMs(): number {
    return Math.max(0, this.deadlineAt - Date.now());
  }

  abort(reason: Error): void {
    if (!this.signal.aborted) this.controller.abort(reason);
  }

  assertActive(): void {
    if (this.signal.aborted) {
      const reason = this.signal.reason;
      if (isAiExecutionLimitError(reason)) throw reason;
      throw new AiExecutionLimitError('deadline', `AI ${this.task} task was cancelled.`);
    }
    if (this.remainingMs() <= 0) {
      const error = new AiExecutionLimitError('deadline', `AI ${this.task} task exceeded its deadline.`);
      this.abort(error);
      throw error;
    }
  }

  async runProviderCall<T>(
    task: AiWorkTask,
    model: string,
    requestedMaxOutputTokens: number | null,
    invoke: (options: { signal: AbortSignal; maxOutputTokens?: number }) => Promise<T>,
    readUsage: (result: T) => AiCallUsage | undefined
  ): Promise<T> {
    this.assertActive();
    const state = this.stateFor(task);
    if (state.calls >= state.maxCalls) {
      throw new AiExecutionLimitError(
        'model_calls',
        `AI ${task} task exhausted its ${state.maxCalls}-call model budget.`
      );
    }

    let tokenAllowance: number | undefined;
    if (requestedMaxOutputTokens !== null && state.maxOutputTokens !== null) {
      const remainingTokens = state.maxOutputTokens - state.outputTokens - state.pendingOutputTokens;
      if (remainingTokens <= 0) {
        throw new AiExecutionLimitError(
          'output_tokens',
          `AI ${task} task exhausted its ${state.maxOutputTokens}-token output budget.`
        );
      }
      tokenAllowance = Math.max(1, Math.min(Math.floor(requestedMaxOutputTokens), remainingTokens));
      state.pendingOutputTokens += tokenAllowance;
    }

    state.calls += 1;
    const startedAt = Date.now();
    let settled = false;
    const settle = (outcome: 'success' | 'failure' | 'cancelled', usage?: AiCallUsage) => {
      if (settled) return;
      settled = true;
      if (tokenAllowance !== undefined) {
        state.pendingOutputTokens = Math.max(0, state.pendingOutputTokens - tokenAllowance);
        // If a successful provider response omits usage, conservatively account
        // for its full granted output allowance so later fallbacks cannot evade the cap.
        state.outputTokens += usage?.outputTokens ?? (outcome === 'success' ? tokenAllowance : 0);
      }
      this.recordProviderUsage(task, model, outcome, usage);
      this.updateActiveSummary();
    };

    try {
      this.assertActive();
      const result = await invoke({
        signal: this.signal,
        ...(tokenAllowance !== undefined ? { maxOutputTokens: tokenAllowance } : {}),
      });
      const usage = readUsage(result);
      settle('success', usage);
      this.assertActive();
      return result;
    } catch (error) {
      const cancelled = this.signal.aborted || isAiExecutionLimitError(error);
      settle(cancelled ? 'cancelled' : 'failure');
      if (this.signal.aborted) {
        const reason = this.signal.reason;
        if (isAiExecutionLimitError(reason)) throw reason;
      }
      throw error;
    }
  }

  private recordProviderUsage(
    task: AiWorkTask,
    model: string,
    outcome: 'success' | 'failure' | 'cancelled',
    usage?: AiCallUsage
  ): void {
    const stationId = this.stationId;
    const key = `google-gemini\u0000${model}\u0000${task}\u0000${stationId}`;
    let aggregate = usageAggregates.get(key);
    if (!aggregate) {
      if (usageAggregates.size >= MAX_USAGE_AGGREGATES) {
        const oldestKey = usageAggregates.keys().next().value;
        if (oldestKey) usageAggregates.delete(oldestKey);
      }
      aggregate = {
        provider: 'google-gemini',
        model,
        task,
        stationId,
        calls: 0,
        successes: 0,
        failures: 0,
        cancellations: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        inputCharacters: 0,
        usageUnavailableCalls: 0,
        unpricedCalls: 0,
        estimatedCostUsd: 0,
        lastCallAt: 0,
      };
      usageAggregates.set(key, aggregate);
    }

    aggregate.calls += 1;
    if (outcome === 'success') aggregate.successes += 1;
    else if (outcome === 'failure') aggregate.failures += 1;
    else aggregate.cancellations += 1;
    aggregate.lastCallAt = Date.now();
    aggregate.inputCharacters += usage?.inputCharacters ?? 0;

    const hasTokenUsage = usage?.inputTokens !== undefined || usage?.outputTokens !== undefined || usage?.totalTokens !== undefined;
    if (hasTokenUsage) {
      aggregate.inputTokens += usage?.inputTokens ?? 0;
      aggregate.outputTokens += usage?.outputTokens ?? 0;
      aggregate.totalTokens += usage?.totalTokens ??
        (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
    } else {
      aggregate.usageUnavailableCalls += 1;
    }

    const inputRate = envRate(modelRateEnvName(model, 'INPUT'));
    const outputRate = envRate(modelRateEnvName(model, 'OUTPUT'));
    if (inputRate !== undefined && outputRate !== undefined && usage?.inputTokens !== undefined && usage.outputTokens !== undefined) {
      if (aggregate.estimatedCostUsd !== null) {
        aggregate.estimatedCostUsd +=
          (usage.inputTokens * inputRate + usage.outputTokens * outputRate) / 1_000_000;
      }
    } else {
      aggregate.unpricedCalls += 1;
      aggregate.estimatedCostUsd = null;
    }
  }

  private updateActiveSummary(): void {
    // Active task details are derived from the execution instance at query time.
  }

  snapshot() {
    return {
      id: this.id,
      task: this.task,
      stationId: this.stationId,
      startedAt: this.startedAt,
      deadlineAt: this.deadlineAt,
      callsByTask: Object.fromEntries(
        [...this.policies.entries()].map(([task, state]) => [task, {
          calls: state.calls,
          maxCalls: state.maxCalls,
          outputTokens: state.outputTokens,
          maxOutputTokens: state.maxOutputTokens,
        }])
      ),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.deadlineTimer);
    activeExecutions.delete(this.id);
  }
}

export function createAiTaskExecution(
  task: AiTask,
  stationId: string,
  timeoutMs?: number
): AiTaskExecution {
  return new AiTaskExecution(task, stationId, timeoutMs);
}

export function getAiExecutionTelemetry() {
  return {
    policy: {
      deadlineDefaultMs: envInteger('AETHERIS_AI_TASK_DEADLINE_MS', 300_000, 1),
      perTaskCallAndOutputTokenBudgets: Object.fromEntries(
        (Object.keys(DEFAULT_TASK_POLICIES) as AiWorkTask[]).map((task) => {
          const defaults = DEFAULT_TASK_POLICIES[task];
          return [task, {
            maxCalls: envInteger(`AETHERIS_AI_BUDGET_${task.toUpperCase()}_MAX_CALLS`, defaults.maxCalls),
            maxOutputTokens: defaults.maxOutputTokens === null
              ? null
              : envInteger(`AETHERIS_AI_BUDGET_${task.toUpperCase()}_MAX_OUTPUT_TOKENS`, defaults.maxOutputTokens),
          }];
        })
      ),
      note: 'Output token budgets are enforced only on Interactions requests; embedding and TTS models do not expose the same max-output-token control.',
      storage: 'bounded in-memory aggregates; resets on process restart',
    },
    activeTasks: [...activeExecutions.values()].map((execution) => execution.snapshot()),
    usageByProviderModelTaskStation: [...usageAggregates.values()].map(cloneAggregate),
  };
}
