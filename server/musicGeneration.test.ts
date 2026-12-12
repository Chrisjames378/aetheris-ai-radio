import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLyriaPrompt,
  generateLyriaTrack,
  MusicGenerationError,
  validateLyriaRequest,
  type LyriaTrackRequest,
} from './musicGeneration.ts';

function validRequest(overrides: Partial<LyriaTrackRequest> = {}) {
  return {
    title: 'Neon Afterglow',
    genre: 'Future Garage',
    tempoBpm: 128,
    key: 'A minor',
    mood: 'nocturnal and hopeful',
    durationSeconds: 120,
    creativeDirection: 'Rhodes chords and swung drums, with a warm gradual build.',
    instrumentalOnly: true,
    format: 'wav' as const,
    confirmPaidGeneration: true,
    ...overrides,
  };
}

function assertMusicError(action: () => unknown, code: string) {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof MusicGenerationError);
    assert.equal(error.code, code);
    return true;
  });
}

function assertRejectsMusicError(action: () => Promise<unknown>, code: string) {
  return assert.rejects(action, (error: unknown) => {
    assert.ok(error instanceof MusicGenerationError);
    assert.equal(error.code, code);
    return true;
  });
}

test('paid consent is mandatory before provider configuration is inspected', () => {
  assertMusicError(() => validateLyriaRequest(validRequest({ confirmPaidGeneration: false })), 'paid_consent_required');
});

test('input validation rejects unsupported ranges and formats', () => {
  assertMusicError(() => validateLyriaRequest(validRequest({ tempoBpm: 221 })), 'invalid_request');
  assertMusicError(() => validateLyriaRequest(validRequest({ durationSeconds: 181 })), 'invalid_request');
  assertMusicError(() => validateLyriaRequest({ ...validRequest(), format: 'flac' }), 'invalid_request');
});

test('instrumental prompt is explicit and marks duration approximate', () => {
  const request = validateLyriaRequest(validRequest());
  const prompt = buildLyriaPrompt(request);
  assert.match(prompt, /Instrumental only/);
  assert.match(prompt, /120-second/);
  assert.match(prompt, /approximate, not guaranteed/);
});

test('disabled provider gate rejects before any generation call', async () => {
  let calls = 0;
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), {
      enabled: false,
      createInteraction: async () => { calls += 1; return {}; },
    }),
    'provider_disabled'
  );
  assert.equal(calls, 0);
});

test('provider-generated WAV audio and text output remain separate typed fields', async () => {
  const audioBase64 = Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVEfmt ', 'ascii').toString('base64');
  let receivedParams: unknown;
  const result = await generateLyriaTrack(validRequest(), {
    enabled: true,
    createInteraction: async (params) => {
      receivedParams = params;
      return {
        output_audio: { type: 'audio', data: audioBase64, mime_type: 'audio/wav' },
        output_text: '[Verse]\nGenerated lyric line',
      };
    },
  });
  assert.equal(result.type, 'audio-track');
  assert.equal(result.mimeType, 'audio/wav');
  assert.equal(result.generatedText, '[Verse]\nGenerated lyric line');
  assert.equal(result.audioBytes, Buffer.from(audioBase64, 'base64').byteLength);
  assert.equal(result.stemsAvailable, false);
  assert.equal(result.priceUsd, 0.08);
  assert.equal((receivedParams as { store: boolean }).store, false);
  assert.deepEqual((receivedParams as { response_format: unknown }).response_format, {
    type: 'audio', mime_type: 'audio/wav',
  });
});

test('MP3 output is requested and validated as actual audio bytes', async () => {
  const audioBase64 = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00]).toString('base64');
  let mimeType = '';
  const result = await generateLyriaTrack(validRequest({ format: 'mp3' }), {
    enabled: true,
    createInteraction: async (params) => {
      mimeType = params.response_format.mime_type;
      return { output_audio: { type: 'audio', data: audioBase64, mime_type: 'audio/mp3' } };
    },
  });
  assert.equal(mimeType, 'audio/mp3');
  assert.equal(result.mimeType, 'audio/mp3');
  assert.equal(result.generatedText, '');
});

test('text-only response never becomes a fake audio track', async () => {
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), {
      enabled: true,
      createInteraction: async () => ({ output_text: 'This is only text.' }),
    }),
    'audio_missing'
  );
});

test('malformed provider WAV and MP3 payloads are rejected', async () => {
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), {
      enabled: true,
      createInteraction: async () => ({
        output_audio: { type: 'audio', data: Buffer.from('not a wave').toString('base64'), mime_type: 'audio/wav' },
      }),
    }),
    'audio_invalid'
  );
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest({ format: 'mp3' }), {
      enabled: true,
      createInteraction: async () => ({
        output_audio: { type: 'audio', data: Buffer.from('not mp3').toString('base64'), mime_type: 'audio/mp3' },
      }),
    }),
    'audio_invalid'
  );
});

test('malformed response objects, malformed steps, invalid base64, and MIME mismatches are safe typed errors', async () => {
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), { enabled: true, createInteraction: async () => null as never }),
    'audio_missing'
  );
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), {
      enabled: true,
      createInteraction: async () => ({ steps: [{ type: 'model_output', content: 'invalid' }] } as never),
    }),
    'audio_missing'
  );
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), {
      enabled: true,
      createInteraction: async () => ({ output_audio: { data: 'not-base64!' } }),
    }),
    'audio_invalid'
  );
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), {
      enabled: true,
      createInteraction: async () => ({
        output_audio: { data: Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVE').toString('base64'), mime_type: 'audio/mp3' },
      }),
    }),
    'audio_format_mismatch'
  );
});

test('audio in a model-output step is extracted and text remains separate', async () => {
  const audioBase64 = Buffer.from('RIFF\u0000\u0000\u0000\u0000WAVEfmt ', 'ascii').toString('base64');
  const result = await generateLyriaTrack(validRequest(), {
    enabled: true,
    createInteraction: async () => ({
      steps: [{ type: 'model_output', content: [
        { type: 'audio', data: audioBase64, mime_type: 'audio/wav' },
        { type: 'text', text: 'separate generated lyric' },
      ] }],
    }),
  });
  assert.equal(result.audioBase64, audioBase64);
  assert.equal(result.generatedText, 'separate generated lyric');
});

test('provider failures are sanitized and are not retried as another model or text task', async () => {
  let calls = 0;
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), {
      enabled: true,
      createInteraction: async () => {
        calls += 1;
        throw new Error('private provider detail secret-sentinel');
      },
    }),
    'provider_failed'
  );
  assert.equal(calls, 1);
  await assertRejectsMusicError(
    () => generateLyriaTrack(validRequest(), {
      enabled: true,
      createInteraction: async () => { throw new Error('private provider detail secret-sentinel'); },
    }).catch((error: unknown) => {
      assert.ok(error instanceof MusicGenerationError);
      assert.equal(error.message.includes('secret-sentinel'), false);
      assert.equal(error.message.includes('private provider detail'), false);
      throw error;
    }),
    'provider_failed'
  );
});
