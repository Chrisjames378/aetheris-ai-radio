import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

const previousEnv = {
  VERCEL: process.env.VERCEL,
  NODE_ENV: process.env.NODE_ENV,
  AETHERIS_LYRIA_ENABLED: process.env.AETHERIS_LYRIA_ENABLED,
};
process.env.VERCEL = '1';
process.env.NODE_ENV = 'production';
process.env.AETHERIS_LYRIA_ENABLED = 'false';

const { createApp } = await import('../server.ts');

function restoreEnv(name: keyof typeof previousEnv) {
  const previous = previousEnv[name];
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
}

test('music API exposes disabled status and blocks the live paid call path', async () => {
  const app = await createApp({ withWebSocket: false });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const statusResponse = await fetch(`${base}/api/music/generation/status`);
    assert.equal(statusResponse.status, 200);
    const status = await statusResponse.json() as { enabled: boolean; priceUsdPerTrack: number };
    assert.equal(status.enabled, false);
    assert.equal(status.priceUsdPerTrack, 0.08);

    const generationResponse = await fetch(`${base}/api/music/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Test track',
        genre: 'Ambient',
        tempoBpm: 90,
        key: 'C minor',
        mood: 'calm',
        durationSeconds: 60,
        creativeDirection: 'Soft pads and a steady pulse.',
        instrumentalOnly: true,
        format: 'mp3',
        confirmPaidGeneration: true,
      }),
    });
    assert.equal(generationResponse.status, 503);
    const body = await generationResponse.json() as { code: string };
    assert.equal(body.code, 'provider_disabled');
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    restoreEnv('VERCEL');
    restoreEnv('NODE_ENV');
    restoreEnv('AETHERIS_LYRIA_ENABLED');
  }
});
