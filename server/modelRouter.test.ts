import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getModelRoute,
  getModelCandidates,
  recordModelAttempt,
  coolDownModel,
  isModelTemporarilyUnavailable,
  resolveThinkingLevel,
  getAiModelTelemetry,
} from './modelRouter.ts';

const envKeys = [
  'AETHERIS_MODEL_COMPOSITION',
  'AETHERIS_MODEL_REFINEMENT',
  'AETHERIS_MODEL_EVALUATION',
  'AETHERIS_MODEL_BROADCAST',
  'AETHERIS_MODEL_STATION_DISCOVERY',
];

function withCleanModelOverrides(run: () => void) {
  const previous = new Map(envKeys.map((key) => [key, process.env[key]]));
  try {
    for (const key of envKeys) delete process.env[key];
    run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('routes specialist tasks to distinct Gemini capability tiers', () => {
  withCleanModelOverrides(() => {
    assert.equal(getModelRoute('composition').primary, 'gemini-4-carbon');
    assert.equal(getModelRoute('refinement').primary, 'gemini-4-neon');
    assert.equal(getModelRoute('evaluation').primary, 'gemini-4-neon');
    assert.equal(getModelRoute('broadcast').primary, 'gemini-4-hydrogen');
    assert.equal(getModelRoute('station_discovery').primary, 'gemini-4-carbon');
  });
});

test('supports environment model overrides without duplicate fallbacks', () => {
  const previous = process.env.AETHERIS_MODEL_COMPOSITION;
  try {
    process.env.AETHERIS_MODEL_COMPOSITION = 'custom-composition-model';
    const route = getModelRoute('composition');
    assert.equal(route.primary, 'custom-composition-model');
    assert.equal(new Set(route.fallbacks).size, route.fallbacks.length);
    assert.ok(route.fallbacks.includes('gemini-4-carbon'));
    assert.ok(!route.fallbacks.includes('custom-composition-model'));
  } finally {
    if (previous === undefined) delete process.env.AETHERIS_MODEL_COMPOSITION;
    else process.env.AETHERIS_MODEL_COMPOSITION = previous;
  }
});

test('downshifts thinking levels for models without XHIGH support', () => {
  assert.equal(resolveThinkingLevel('gemini-4-carbon', 'xhigh'), 'high');
  assert.equal(resolveThinkingLevel('gemini-4-argon', 'xhigh'), 'high');
  assert.equal(resolveThinkingLevel('gemini-4-neon', 'xhigh'), 'xhigh');
  assert.equal(resolveThinkingLevel('gemini-4-hydrogen', 'xhigh'), 'xhigh');
  assert.equal(resolveThinkingLevel('gemini-4-carbon', 'minimal'), 'low');
  assert.equal(resolveThinkingLevel('gemini-4-argon', 'minimal'), 'low');
  assert.equal(resolveThinkingLevel('gemini-4-hydrogen', 'minimal'), 'low');
  assert.equal(resolveThinkingLevel('gemini-3.5-flash-lite', 'minimal'), 'minimal');
});

test('recognises unavailable or retired model identifiers for safe fallback', () => {
  assert.equal(isModelTemporarilyUnavailable(new Error('404 NOT_FOUND: model not found')), true);
  assert.equal(isModelTemporarilyUnavailable(new Error('unknown model gemini-x')), true);
  assert.equal(isModelTemporarilyUnavailable(new Error('403 PERMISSION_DENIED')), false);
});

test('keeps the task primary first and ranks healthy fallbacks by success rate then latency', () => {
  withCleanModelOverrides(() => {
    const route = getModelRoute('broadcast');
    const [slowerFallback, fasterFallback] = route.fallbacks;
    recordModelAttempt(slowerFallback, 'broadcast', 'failure', 900);
    recordModelAttempt(slowerFallback, 'broadcast', 'success', 900);
    recordModelAttempt(fasterFallback, 'broadcast', 'success', 120);
    recordModelAttempt(fasterFallback, 'broadcast', 'success', 100);

    const candidates = getModelCandidates('broadcast');
    assert.equal(candidates[0], route.primary);
    assert.equal(candidates[1], fasterFallback);
  });
});

test('moves cooling fallback models behind available models', () => {
  withCleanModelOverrides(() => {
    const route = getModelRoute('evaluation');
    const coolingFallback = route.fallbacks[0];
    const availableFallback = route.fallbacks[1];
    coolDownModel(coolingFallback, 60_000, 'test cooldown');

    const candidates = getModelCandidates('evaluation');
    assert.ok(candidates.indexOf(availableFallback) < candidates.indexOf(coolingFallback));
  });
});

test('ranks fallback models using task-specific outcomes, not another task history', () => {
  withCleanModelOverrides(() => {
    const route = getModelRoute('composition');
    const flash = route.fallbacks[3];
    const lite = route.fallbacks[4];
    for (let i = 0; i < 3; i++) {
      recordModelAttempt(flash, 'composition', 'success', 500);
      recordModelAttempt(lite, 'composition', 'failure', 100);
      // Fast successes on a different task must not make lite outrank flash
      // for composition.
      recordModelAttempt(lite, 'broadcast', 'success', 80);
    }
    const candidates = getModelCandidates('composition');
    assert.equal(candidates[0], route.primary);
    assert.equal(candidates.indexOf(flash) < candidates.indexOf(lite), true);
    const telemetry = getAiModelTelemetry();
    const liteStats = telemetry.models.find((model) => model.modelId === lite);
    assert.equal(liteStats?.taskPerformance.composition.successRate, 0);
    assert.equal(liteStats?.taskPerformance.broadcast.successRate, 1);
  });
});

test('does not reorder task fallback candidates on tiny task-specific samples', () => {
  withCleanModelOverrides(() => {
    const route = getModelRoute('evaluation');
    const [firstFallback, secondFallback] = route.fallbacks;
    recordModelAttempt(secondFallback, 'evaluation', 'success', 20);
    const candidates = getModelCandidates('evaluation');
    assert.equal(candidates[1], firstFallback);
  });
});
