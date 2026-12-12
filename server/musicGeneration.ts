import { GoogleGenAI } from '@google/genai';

export const LYRIA_PRICE_USD_PER_TRACK = 0.08;
export const LYRIA_MODEL_ID = 'lyria-3.5';
export const LYRIA_TASK_TIMEOUT_MS = 180_000;
const MAX_PROMPT_CHARS = 4_000;
const MAX_AUDIO_BYTES = 40 * 1024 * 1024;

export type MusicFormat = 'mp3' | 'wav';

export interface LyriaTrackRequest {
  title: string;
  genre: string;
  tempoBpm: number;
  key: string;
  mood: string;
  durationSeconds: number;
  creativeDirection: string;
  instrumentalOnly: boolean;
  lyrics?: string;
  format: MusicFormat;
  confirmPaidGeneration: boolean;
}

export interface GeneratedMusicTrack {
  type: 'audio-track';
  provider: 'Google Lyria 3.5';
  model: typeof LYRIA_MODEL_ID;
  title: string;
  mimeType: string;
  audioBase64: string;
  audioBytes: number;
  prompt: string;
  generatedText: string;
  requestedDurationSeconds: number;
  durationIsApproximate: true;
  priceUsd: number;
  stemsAvailable: false;
}

export interface LyriaCreateParams {
  model: typeof LYRIA_MODEL_ID;
  input: string;
  response_format: { type: 'audio'; mime_type: 'audio/mp3' | 'audio/wav' };
  store: false;
}

export type LyriaInteractionResult = {
  output_audio?: { data?: string; mime_type?: string };
  output_text?: string;
  steps?: Array<{
    type?: string;
    content?: Array<{
      type?: string;
      data?: string;
      mime_type?: string;
      text?: string;
    }>;
  }>;
};

export type LyriaCreateInteraction = (
  params: LyriaCreateParams
) => Promise<LyriaInteractionResult>;

export class MusicGenerationError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string
  ) {
    super(message);
    this.name = 'MusicGenerationError';
  }
}

function boundedText(value: unknown, label: string, maxChars: number): string {
  if (typeof value !== 'string') {
    throw new MusicGenerationError(`${label} is required.`, 400, 'invalid_request');
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxChars) {
    throw new MusicGenerationError(
      `${label} must be between 1 and ${maxChars} characters.`,
      400,
      'invalid_request'
    );
  }
  return trimmed;
}

export function validateLyriaRequest(input: unknown): LyriaTrackRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MusicGenerationError('A music-generation request is required.', 400, 'invalid_request');
  }
  const body = input as Record<string, unknown>;
  const title = boundedText(body.title, 'Title', 100);
  const genre = boundedText(body.genre, 'Genre', 80);
  const key = boundedText(body.key, 'Key', 24);
  const mood = boundedText(body.mood, 'Mood', 120);
  const creativeDirection = boundedText(body.creativeDirection, 'Creative direction', 1_000);
  const tempoBpm = Number(body.tempoBpm);
  const durationSeconds = Number(body.durationSeconds);
  if (!Number.isInteger(tempoBpm) || tempoBpm < 40 || tempoBpm > 220) {
    throw new MusicGenerationError('Tempo must be an integer from 40 to 220 BPM.', 400, 'invalid_request');
  }
  if (!Number.isInteger(durationSeconds) || durationSeconds < 30 || durationSeconds > 180) {
    throw new MusicGenerationError('Duration must be an integer from 30 to 180 seconds.', 400, 'invalid_request');
  }
  if (body.format !== 'mp3' && body.format !== 'wav') {
    throw new MusicGenerationError('Choose MP3 or WAV output.', 400, 'invalid_request');
  }
  if (typeof body.instrumentalOnly !== 'boolean') {
    throw new MusicGenerationError('Choose whether the track is instrumental.', 400, 'invalid_request');
  }
  const lyrics = body.lyrics === undefined ? undefined : boundedText(body.lyrics, 'Lyrics', 2_000);
  if (body.confirmPaidGeneration !== true) {
    throw new MusicGenerationError('Confirm the disclosed per-track provider cost before generating.', 402, 'paid_consent_required');
  }
  return {
    title,
    genre,
    tempoBpm,
    key,
    mood,
    durationSeconds,
    creativeDirection,
    instrumentalOnly: body.instrumentalOnly,
    ...(lyrics ? { lyrics } : {}),
    format: body.format,
    confirmPaidGeneration: true,
  };
}

export function buildLyriaPrompt(request: LyriaTrackRequest): string {
  const vocalDirection = request.instrumentalOnly
    ? 'Instrumental only. No singing, spoken words, or vocal samples.'
    : request.lyrics
      ? `Use these user-provided lyrics verbatim where musically appropriate:\n${request.lyrics}`
      : 'A vocal song with original sung lyrics; do not include spoken narration.';
  return [
    `Create one complete, original ${request.durationSeconds}-second ${request.genre} song titled "${request.title}". The requested duration is approximate, not guaranteed.`,
    `Tempo: ${request.tempoBpm} BPM. Key: ${request.key}. Mood: ${request.mood}.`,
    `Creative direction: ${request.creativeDirection}`,
    'Give it a clear musical arrangement with an intro, evolving main sections, and a coherent ending. Keep the mix listenable and avoid abrupt truncation.',
    vocalDirection,
  ].join('\n\n');
}

function getAudioBlock(result: LyriaInteractionResult) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  if (result.output_audio?.data) return result.output_audio;
  if (!Array.isArray(result.steps)) return null;
  for (const step of result.steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) continue;
    if (step.type !== 'model_output') continue;
    if (!Array.isArray(step.content)) continue;
    for (const block of step.content) {
      if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
      if (block.type === 'audio' && block.data) return block;
    }
  }
  return null;
}

function readGeneratedText(result: LyriaInteractionResult): string {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return '';
  if (typeof result.output_text === 'string' && result.output_text.trim()) {
    return result.output_text.trim().slice(0, 12_000);
  }
  return (Array.isArray(result.steps) ? result.steps : [])
    .filter((step) => Boolean(step && typeof step === 'object' && !Array.isArray(step)))
    .filter((step) => step.type === 'model_output')
    .flatMap((step) => step.content ?? [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text!.trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 12_000);
}

export async function generateLyriaTrack(
  input: unknown,
  options: {
    enabled: boolean;
    apiKey?: string;
    createInteraction?: LyriaCreateInteraction;
  }
): Promise<GeneratedMusicTrack> {
  const request = validateLyriaRequest(input);
  if (!options.enabled) {
    throw new MusicGenerationError('Full-song provider generation is disabled on this server until an administrator enables it.', 503, 'provider_disabled');
  }
  if (!options.apiKey && !options.createInteraction) {
    throw new MusicGenerationError('The music provider is not configured on this server.', 503, 'provider_unconfigured');
  }
  const prompt = buildLyriaPrompt(request);
  if (prompt.length > MAX_PROMPT_CHARS) {
    throw new MusicGenerationError('The composed provider prompt is too long.', 400, 'invalid_request');
  }

  const params: LyriaCreateParams = {
    model: LYRIA_MODEL_ID,
    input: prompt,
    response_format: {
      type: 'audio',
      mime_type: request.format === 'wav' ? 'audio/wav' : 'audio/mp3',
    },
    store: false,
  };
  let interaction: LyriaInteractionResult;
  try {
    const createInteraction = options.createInteraction ?? (async (requestParams) => {
      const client = new GoogleGenAI({ apiKey: options.apiKey! });
      return await client.interactions.create(requestParams, {
        timeout_ms: LYRIA_TASK_TIMEOUT_MS,
        retries: { strategy: 'none' },
      }) as LyriaInteractionResult;
    });
    interaction = await createInteraction(params);
  } catch {
    // Keep provider diagnostics and secrets out of public responses.
    throw new MusicGenerationError('The music provider request failed or timed out. No fallback text response is treated as audio.', 502, 'provider_failed');
  }

  const audio = getAudioBlock(interaction);
  if (!audio?.data) {
    throw new MusicGenerationError('The music provider returned no audio. No track was created.', 502, 'audio_missing');
  }
  if (typeof audio.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(audio.data)) {
    throw new MusicGenerationError('The provider audio payload is not valid Base64.', 502, 'audio_invalid');
  }
  const audioBuffer = Buffer.from(audio.data, 'base64');
  if (audioBuffer.toString('base64') !== audio.data) {
    throw new MusicGenerationError('The provider audio payload is not valid Base64.', 502, 'audio_invalid');
  }
  if (!audioBuffer.length || audioBuffer.length > MAX_AUDIO_BYTES) {
    throw new MusicGenerationError('The provider audio payload is empty or exceeds the 40 MiB response limit.', 502, 'audio_invalid');
  }
  const mimeType = audio.mime_type || (request.format === 'wav' ? 'audio/wav' : 'audio/mp3');
  if (request.format === 'wav' && mimeType !== 'audio/wav') {
    throw new MusicGenerationError('The provider did not return the requested WAV format.', 502, 'audio_format_mismatch');
  }
  if (request.format === 'mp3' && mimeType !== 'audio/mp3' && mimeType !== 'audio/mpeg') {
    throw new MusicGenerationError('The provider did not return the requested MP3 format.', 502, 'audio_format_mismatch');
  }
  if (
    request.format === 'wav' &&
    (audioBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
      audioBuffer.toString('ascii', 8, 12) !== 'WAVE')
  ) {
    throw new MusicGenerationError('The provider WAV response is malformed.', 502, 'audio_invalid');
  }
  if (request.format === 'mp3') {
    const hasId3 = audioBuffer.toString('ascii', 0, 3) === 'ID3';
    const hasFrameSync = audioBuffer.length > 1 && audioBuffer[0] === 0xff && (audioBuffer[1] & 0xe0) === 0xe0;
    if (!hasId3 && !hasFrameSync) {
      throw new MusicGenerationError('The provider MP3 response is malformed.', 502, 'audio_invalid');
    }
  }

  return {
    type: 'audio-track',
    provider: 'Google Lyria 3.5',
    model: LYRIA_MODEL_ID,
    title: request.title,
    mimeType,
    audioBase64: audioBuffer.toString('base64'),
    audioBytes: audioBuffer.byteLength,
    prompt,
    generatedText: readGeneratedText(interaction),
    requestedDurationSeconds: request.durationSeconds,
    durationIsApproximate: true,
    priceUsd: LYRIA_PRICE_USD_PER_TRACK,
    stemsAvailable: false,
  };
}
