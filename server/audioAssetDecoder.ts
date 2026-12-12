import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { BroadcastAudioFormat } from './broadcastLibraryIngest.ts';

export const DECODE_SAMPLE_RATE = 44_100;
export const DECODE_CHANNELS = 2;
export const MAX_DECODE_SECONDS = 300;
export const MAX_DECODED_PCM_BYTES = DECODE_SAMPLE_RATE * DECODE_CHANNELS * 2 * MAX_DECODE_SECONDS;
export const MAX_DECODE_INPUT_BYTES = 25 * 1024 * 1024;
export const DEFAULT_DECODE_TIMEOUT_MS = 45_000;

export interface AudioDecodeOptions {
  timeoutMs?: number;
  spawnProcess?: typeof nodeSpawn;
}

export class AudioDecodeError extends Error {
  constructor(public readonly code: 'INVALID_INPUT' | 'DECODE_TIMEOUT' | 'DECODE_FAILED' | 'OUTPUT_LIMIT' | 'PROCESS_ERROR') {
    super('Audio could not be decoded safely for broadcast.');
    this.name = 'AudioDecodeError';
  }
}

/** Fixed arguments only: never interpolate user-controlled strings into an FFmpeg command. */
export function buildAudioDecodeArgs(format: BroadcastAudioFormat): string[] {
  const demuxer = format === 'wav' ? 'wav' : format === 'mp3' ? 'mp3' : 'ogg';
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error',
    '-protocol_whitelist', 'pipe',
    '-threads', '1', '-filter_threads', '1',
    '-f', demuxer, '-i', 'pipe:0',
    '-map', '0:a:0', '-vn', '-sn', '-dn',
    '-t', String(MAX_DECODE_SECONDS),
    '-ac', String(DECODE_CHANNELS), '-ar', String(DECODE_SAMPLE_RATE),
    '-c:a', 'pcm_s16le', '-f', 's16le',
    '-flush_packets', '1', 'pipe:1',
  ];
}

/**
 * Decodes one bounded, already-ingested audio asset to 44.1kHz stereo PCM.
 * FFmpeg runs without a shell, reads only stdin, has a fixed demuxer and a
 * strict output/timeout budget. The caller must schedule this in a bounded
 * worker pool and must not expose this function directly to HTTP clients.
 */
export async function decodeBroadcastAudio(
  input: Uint8Array,
  format: BroadcastAudioFormat,
  options: AudioDecodeOptions = {},
): Promise<Buffer> {
  if (!(input instanceof Uint8Array) || input.byteLength < 4 || input.byteLength > MAX_DECODE_INPUT_BYTES) {
    throw new AudioDecodeError('INVALID_INPUT');
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_DECODE_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 120_000) {
    throw new AudioDecodeError('INVALID_INPUT');
  }

  return new Promise<Buffer>((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = (options.spawnProcess ?? nodeSpawn)('ffmpeg', buildAudioDecodeArgs(format), {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }) as ChildProcessWithoutNullStreams;
    } catch {
      reject(new AudioDecodeError('PROCESS_ERROR'));
      return;
    }

    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;
    let overflow = false;
    const finish = (error?: AudioDecodeError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        try { if (!child.killed) child.kill('SIGKILL'); } catch { /* process may have exited */ }
        reject(error);
        return;
      }
      const output = Buffer.concat(chunks, outputBytes);
      if (output.length < 4 || output.length % (DECODE_CHANNELS * 2) !== 0) {
        reject(new AudioDecodeError('DECODE_FAILED'));
      } else {
        resolve(output);
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      finish(new AudioDecodeError('DECODE_TIMEOUT'));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (settled) return;
      outputBytes += chunk.length;
      if (outputBytes > MAX_DECODED_PCM_BYTES) {
        overflow = true;
        finish(new AudioDecodeError('OUTPUT_LIMIT'));
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes = Math.min(4096, stderrBytes + chunk.length);
    });
    child.stdin.on('error', () => {
      if (!settled) finish(new AudioDecodeError('PROCESS_ERROR'));
    });
    child.on('error', () => {
      if (!settled) finish(new AudioDecodeError('PROCESS_ERROR'));
    });
    child.on('close', (code) => {
      if (settled) return;
      if (timedOut) finish(new AudioDecodeError('DECODE_TIMEOUT'));
      else if (overflow) finish(new AudioDecodeError('OUTPUT_LIMIT'));
      else if (code !== 0) finish(new AudioDecodeError('DECODE_FAILED'));
      else finish();
    });

    try {
      child.stdin.end(Buffer.from(input));
    } catch {
      finish(new AudioDecodeError('PROCESS_ERROR'));
    }
  });
}
