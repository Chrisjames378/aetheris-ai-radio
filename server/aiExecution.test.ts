import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  AiExecutionLimitError,
  createAiTaskExecution,
  getAiExecutionTelemetry,
} from './aiExecution.ts';

const envKeys = [
  'AETHERIS_AI_BUDGET_COMPOSITION_MAX_CALLS',
  'AETHERIS_AI_BUDGET_COMPOSITION_MAX_OUTPUT_TOKENS',
  'AETHERIS_AI_TASK_DEADLINE_MS',
  'AETHERIS_AI_PRICE_TEST_MODEL_INPUT_USD_PER_MILLION_TOKENS',
  'AETHERIS_AI_PRICE_TEST_MODEL_OUTPUT_USD_PER_MILLION_TOKENS',
] as const;
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
afterEach(() => {
  for (const key of envKeys) {
    const original = originalEnv.get(key);
    if (original === undefined) delete process.env[key];
    else process.env[key] = original;
  }
});

function execution(timeoutMs = 10_000) {
  return createAiTaskExecution('composition', `test-${Date.now()}-${Math.random()}`, timeoutMs);
}

test('deadline aborts in-flight provider work and reports a deadline limit', async () => {
  const run = execution(15);
  try {
    await assert.rejects(
      run.runProviderCall('composition', 'test-model', null, ({ signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }), () => undefined),
      (error: unknown) => error instanceof AiExecutionLimitError && error.reason === 'deadline'
    );
  } finally {
    run.dispose();
  }
});

test('per-task model-call budget counts failed attempts across fallback models', async () => {
  process.env.AETHERIS_AI_BUDGET_COMPOSITION_MAX_CALLS = '2';
  const run = execution();
  try {
    for (const model of ['primary-model', 'fallback-model']) {
      await assert.rejects(run.runProviderCall('composition', model, null, async () => {
        throw new Error(`provider failure from ${model}`);
      }, () => undefined), /provider failure/);
    }
    await assert.rejects(
      run.runProviderCall('composition', 'second-fallback', null, async () => 'unexpected', () => undefined),
      (error: unknown) => error instanceof AiExecutionLimitError && error.reason === 'model_calls'
    );
    assert.equal(run.snapshot().callsByTask.composition.calls, 2);
  } finally {
    run.dispose();
  }
});

test('output-token allowance is reserved and carried across retries/fallback calls', async () => {
  process.env.AETHERIS_AI_BUDGET_COMPOSITION_MAX_CALLS = '4';
  process.env.AETHERIS_AI_BUDGET_COMPOSITION_MAX_OUTPUT_TOKENS = '10';
  const run = execution();
  try {
    let seenAllowance = 0;
    await run.runProviderCall('composition', 'primary-model', 8, async ({ maxOutputTokens }) => {
      seenAllowance = maxOutputTokens ?? 0;
      return { outputTokens: 7 };
    }, (result) => result);
    assert.equal(seenAllowance, 8);
    await run.runProviderCall('composition', 'fallback-model', 8, async ({ maxOutputTokens }) => {
      seenAllowance = maxOutputTokens ?? 0;
      return { outputTokens: 3 };
    }, (result) => result);
    assert.equal(seenAllowance, 3);
    await assert.rejects(
      run.runProviderCall('composition', 'next-model', 8, async () => ({}), () => undefined),
      (error: unknown) => error instanceof AiExecutionLimitError && error.reason === 'output_tokens'
    );
  } finally {
    run.dispose();
  }
});

test('partial provider failure is attributed while later fallback success retains usage attribution', async () => {
  const run = execution();
  try {
    await assert.rejects(run.runProviderCall('composition', 'failed-model', null, async () => {
      throw new Error('temporary failure');
    }, () => undefined), /temporary failure/);
    await run.runProviderCall('composition', 'success-model', null, async () => ({
      inputTokens: 11,
      outputTokens: 5,
      totalTokens: 16,
    }), (result) => result);
    const aggregates = getAiExecutionTelemetry().usageByProviderModelTaskStation;
    const failed = aggregates.find((entry) => entry.model === 'failed-model' && entry.stationId === run.stationId);
    const success = aggregates.find((entry) => entry.model === 'success-model' && entry.stationId === run.stationId);
    assert.equal(failed?.failures, 1);
    assert.equal(failed?.task, 'composition');
    assert.equal(failed?.provider, 'google-gemini');
    assert.equal(success?.successes, 1);
    assert.equal(success?.inputTokens, 11);
    assert.equal(success?.outputTokens, 5);
    assert.equal(success?.estimatedCostUsd, null);
  } finally {
    run.dispose();
  }
});

test('configured input/output rates produce a local estimate without pricing-service calls', async () => {
  process.env.AETHERIS_AI_PRICE_TEST_MODEL_INPUT_USD_PER_MILLION_TOKENS = '1';
  process.env.AETHERIS_AI_PRICE_TEST_MODEL_OUTPUT_USD_PER_MILLION_TOKENS = '2';
  const run = execution();
  try {
    await run.runProviderCall('composition', 'test-model', null, async () => ({
      inputTokens: 1_000_000,
      outputTokens: 500_000,
    }), (result) => result);
    const record = getAiExecutionTelemetry().usageByProviderModelTaskStation.find(
      (entry) => entry.model === 'test-model' && entry.stationId === run.stationId
    );
    assert.equal(record?.estimatedCostUsd, 2);
  } finally {
    run.dispose();
  }
});
