import assert from 'node:assert/strict';
import test from 'node:test';
import type { GoogleGenAI } from '@google/genai';
import { createInteractionJsonWithFallback, parseGeminiError } from './geminiOrchestrator.ts';
import { isModelTemporarilyUnavailable } from './modelRouter.ts';

function uniqueModel(label: string): string {
  return `test-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function createMockAi(
  create: (request: { model: string; previous_interaction_id?: string }) => Promise<unknown>
): GoogleGenAI {
  return {
    interactions: {
      create: (request: { model: string; previous_interaction_id?: string }) => create(request),
    },
  } as unknown as GoogleGenAI;
}

const config = {
  task: 'broadcast' as const,
  responseSchema: { type: 'object' },
};

test('normalizes structured HTTP and non-standard network provider errors', () => {
  const serverError = parseGeminiError({
    name: 'GoogleGenAIError',
    status: 502,
    message: 'gateway response',
  });
  assert.equal(serverError.statusCode, 502);
  assert.equal(serverError.isTransientUnavailable, true);

  const wrappedError = parseGeminiError({
    response: { statusCode: 504 },
    message: 'upstream gateway failed',
  });
  assert.equal(wrappedError.statusCode, 504);
  assert.equal(wrappedError.isTransientUnavailable, true);

  const networkError = parseGeminiError({
    message: 'request failed',
    cause: { code: 'ECONNRESET' },
  });
  assert.equal(networkError.isTransientUnavailable, true);

  const quotaError = parseGeminiError({
    status: 429,
    message: 'rate limit exceeded',
  });
  assert.equal(quotaError.isQuotaExhausted, true);
  assert.equal(quotaError.isTransientUnavailable, false);

  const authError = parseGeminiError({
    response: { status: 401 },
    message: 'unauthorized',
  });
  assert.equal(authError.statusCode, 401);
  assert.equal(authError.isTransientUnavailable, false);
});

test('recognizes model-not-found errors when the SDK exposes only a structured HTTP status', () => {
  assert.equal(isModelTemporarilyUnavailable({ response: { status: 404 } }), true);
  assert.equal(isModelTemporarilyUnavailable({ statusCode: 400 }), false);
});

test('retries a transient primary failure and recovers through the next configured model', async () => {
  const primary = uniqueModel('flaky-primary');
  const calls: string[] = [];
  const ai = createMockAi(async ({ model }) => {
    calls.push(model);
    if (model === primary) {
      throw Object.assign(new Error('upstream unavailable'), { status: 503 });
    }
    return { id: 'fallback-interaction', output_text: '{"recovered":true}' };
  });

  const result = await createInteractionJsonWithFallback(ai, 'radio prompt', {
    ...config,
    preferredModel: primary,
  });

  assert.equal(result.modelUsed, calls.at(-1));
  assert.notEqual(result.modelUsed, primary);
  assert.equal(result.rawText, '{"recovered":true}');
  assert.equal(calls[0], primary);
  assert.equal(calls[1], primary, 'transient primary should receive its bounded retry');
  assert.ok(calls.length >= 3, 'fallback candidate should be attempted after primary retries');
});

test('does not spend fallback calls on non-retryable client request errors', async () => {
  const primary = uniqueModel('invalid-request');
  const calls: string[] = [];
  const ai = createMockAi(async ({ model }) => {
    calls.push(model);
    throw Object.assign(new Error('request schema is invalid'), { status: 400 });
  });

  await assert.rejects(
    createInteractionJsonWithFallback(ai, 'radio prompt', {
      ...config,
      preferredModel: primary,
    }),
    /request schema is invalid/
  );
  assert.deepEqual(calls, [primary]);
});

test('moves past structured model-not-found responses without retrying the unavailable candidate', async () => {
  const primary = uniqueModel('missing-model');
  const calls: string[] = [];
  const ai = createMockAi(async ({ model }) => {
    calls.push(model);
    if (model === primary) {
      throw { status: 404, message: 'model is not enabled for this API project' };
    }
    return { id: 'fallback-after-404', output_text: '{"ok":true}' };
  });

  const result = await createInteractionJsonWithFallback(ai, 'radio prompt', {
    ...config,
    preferredModel: primary,
  });

  assert.notEqual(result.modelUsed, primary);
  assert.equal(calls.filter((model) => model === primary).length, 1);
  assert.equal(calls.at(-1), result.modelUsed);
});

test('recovers from an expired previous interaction by retrying the same model without its ID', async () => {
  const primary = 'gemini-4-hydrogen';
  const requests: Array<{ model: string; previous_interaction_id?: string }> = [];
  const ai = createMockAi(async (request) => {
    requests.push(request);
    if (request.previous_interaction_id) {
      throw new Error('previous_interaction_id expired');
    }
    return { id: 'fresh-interaction', output_text: '{"continued":true}' };
  });

  const result = await createInteractionJsonWithFallback(ai, 'radio prompt', {
    ...config,
    preferredModel: primary,
    previousInteractionId: 'expired-interaction',
  });

  assert.equal(result.modelUsed, primary);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].previous_interaction_id, 'expired-interaction');
  assert.equal(requests[1].previous_interaction_id, undefined);
});
