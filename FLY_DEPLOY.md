# Aetheris AI Radio — Fly.io streaming backend

Vercel remains the frontend host. Fly.io runs the persistent Express/WebSocket process and FFmpeg encoders required by the continuous MP3, Ogg/Opus and WAV endpoints.

## 1. Create and deploy the Fly app

From the repository root, with the Fly.io CLI installed and authenticated:

```sh
fly auth login
fly launch --no-deploy --copy-config
```

The committed `fly.toml` names the app `aetheris-ai-radio-stream` in the Sydney region. If that app name is unavailable, choose a globally unique Fly app name and update `fly.toml` before launch.

Set the server-side Gemini key only if AI host/orchestration features should be enabled:

```sh
fly secrets set GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
```

Do not put this key in Vercel's `VITE_*` variables or commit it to Git.

Deploy:

```sh
fly deploy
fly status
fly logs
```

The container installs FFmpeg and builds the Vite frontend, while the Express server listens on Fly's injected `PORT`.

## 2. Verify the backend

Replace the hostname with the deployed Fly app hostname:

```sh
curl -fsS https://aetheris-ai-radio-stream.fly.dev/api/health
curl -fsS https://aetheris-ai-radio-stream.fly.dev/api/streams/status
curl -I https://aetheris-ai-radio-stream.fly.dev/api/stream/witchhouse.mp3
curl -I https://aetheris-ai-radio-stream.fly.dev/api/stream/witchhouse.ogg
curl -I https://aetheris-ai-radio-stream.fly.dev/api/stream/witchhouse.wav
```

Expected audio content types are `audio/mpeg`, `audio/ogg`, and `audio/wav`. The stream endpoints are long-lived responses; an HTTP 200 header check confirms routing, not audible playback. Test each stream in a browser or media player and inspect Fly logs for FFmpeg errors.

## 3. Connect the Vercel frontend

In the Vercel project settings, add this environment variable for Production (and Preview if desired):

```
VITE_RADIO_STREAM_BASE_URL=https://aetheris-ai-radio-stream.fly.dev
```

Redeploy the Vercel frontend after setting it. The frontend constructs station stream and M3U URLs from this base URL.

## Operational notes

- Keep at least one Fly Machine running: this is a continuously generating radio service, not an on-demand serverless function.
- The health check uses `/api/health`.
- Monitor CPU and memory during all four stations' simultaneous encoding. Increase VM memory/CPU if sustained load or out-of-memory restarts occur.
- The Gemini API key is optional for basic synthesized audio; it is required for Gemini-powered host/orchestration calls.
- Never share secrets in issue comments, logs, or source control.
