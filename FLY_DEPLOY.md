# Aetheris AI Radio — Fly.io streaming backend

Vercel remains the frontend host. Fly.io runs the persistent Express/WebSocket process and FFmpeg encoders required by the continuous MP3, Ogg/Opus and WAV endpoints.

## Install the Fly CLI

The Android Termux attempt using `npm install -g flyctl` did not install the native Fly CLI. Use the official Windows installer on the Surface Pro 6, or the official Linux installer in a supported Linux/WSL environment:

**Windows PowerShell:**

```powershell
iwr https://fly.io/install.ps1 -useb | iex
fly version
fly auth login
```

**Linux / WSL:**

```sh
curl -L https://fly.io/install.sh | sh
fly version
fly auth login
```

Fly's installer and platform-specific instructions are documented in the [official Fly.io CLI installation guide](https://fly.io/docs/flyctl/install/).

## 1. Create and deploy the Fly app

From the repository root, with the Fly.io CLI installed and authenticated:

```sh
fly auth login
fly launch --no-deploy --copy-config
```

The committed `fly.toml` names the app `aetheris-ai-radio-stream` in the Sydney region. If that app name is unavailable, choose a globally unique Fly app name and update `fly.toml` before launch. It is configured for one always-on shared-CPU 2x Machine with 2 GB RAM so continuous radio streams are not stopped when idle. Fly is pay-as-you-go, so review the current pricing and approve the expected ongoing charge before creating or deploying the Machine.

Set the server-side Gemini key and allowlist the Vercel frontend origin. The two-model critic council is disabled by default to avoid doubling evaluation requests; enable it only when you want the additional model usage. The verified production Vercel domain is `https://aetheris-ai-radio.vercel.app`; add any additional Vercel preview origins as comma-separated values:

```sh
fly secrets set GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
fly secrets set FRONTEND_ORIGINS="https://aetheris-ai-radio.vercel.app"
```

Do not put the Gemini key in Vercel's `VITE_*` variables or commit it to Git. `FRONTEND_ORIGINS` is a public-origin allowlist, not an API credential.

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
curl -fsS https://aetheris-ai-radio-stream.fly.dev/api/ai/models/status
curl -fsS https://aetheris-ai-radio-stream.fly.dev/api/streams/status
curl -I https://aetheris-ai-radio-stream.fly.dev/api/stream/witchhouse.mp3
curl -I https://aetheris-ai-radio-stream.fly.dev/api/stream/witchhouse.ogg
curl -I https://aetheris-ai-radio-stream.fly.dev/api/stream/witchhouse.wav
```

From Termux, WSL, macOS or Linux you can run the same checks with the included script:

```sh
bash scripts/verify-radio.sh https://aetheris-ai-radio-stream.fly.dev
```

Expected audio content types are `audio/mpeg`, `audio/ogg`, and `audio/wav`. The stream endpoints are long-lived responses; an HTTP 200 header check confirms routing, not audible playback. Test each stream in a browser or media player and inspect Fly logs for FFmpeg errors.

## 3. Connect the complete Vercel frontend

In Vercel Project → Settings → Environment Variables, set both variables for Production (and Preview if you use preview deployments):

```
VITE_RADIO_API_BASE_URL=https://aetheris-ai-radio-stream.fly.dev
VITE_RADIO_STREAM_BASE_URL=https://aetheris-ai-radio-stream.fly.dev
```

Both values should be the Fly HTTPS origin with no trailing slash. The API base is used for REST state, AI model status, station controls, the model directory and the WebSocket connection. The stream base is used for direct MP3/Ogg/WAV and M3U URLs.

Redeploy the Vercel frontend after setting them. The Fly service must have `FRONTEND_ORIGINS` configured to match each browser origin exactly.

## Operational notes

- Keep at least one Fly Machine running: this is a continuously generating radio service, not an on-demand serverless function.
- The health check uses `/api/health`; model routing telemetry is available at `/api/ai/models/status`.
- The Fly backend serves all stateful REST and WebSocket requests as well as the audio endpoints. The Vercel API placeholder is not used after `VITE_RADIO_API_BASE_URL` is configured.
- Keep the frontend Vercel origin in Fly's `FRONTEND_ORIGINS` allowlist; add preview origins when required.
- Monitor CPU and memory during all four stations' simultaneous encoding. Increase VM memory/CPU if sustained load or out-of-memory restarts occur.
- The Gemini API key is optional for basic synthesized audio; it is required for Gemini-powered host/orchestration calls.
- Never share secrets in issue comments, logs, or source control.

## Durable uploaded-track broadcasting — separate release gate

The continuously generated station streams above are independent of the authenticated uploaded-track library. A successful `/api/stream/:stationId.mp3` response does **not** prove that uploaded masters are being ingested, queued, decoded or broadcast.

The durable uploaded-track runtime is intentionally opt-in. The default server bootstrap calls `createApp({ withWebSocket: true })` without a `broadcastPlayback` service, and therefore does not mount `/api/broadcast/library` or start durable playback workers. The health response exposes this distinction through:

- `durableBroadcastPlayback: false`
- `broadcastPlaybackMode: "not-configured"`

Do not change those values manually or treat them as deployment switches. Enabling the feature requires a reviewed server bootstrap that composes `createBroadcastRuntime` with all of the following real dependencies:

1. An absolute, mounted, persistent **encrypted single-writer** data directory. Do not point the file adapters at the container's ephemeral filesystem or share them between multiple writer Machines.
2. An explicit Firebase project ID and production Firebase ID-token verification configuration.
3. A tenant-aware station authorization callback that checks the verified UID against the station's durable ownership/ACL records. Never replace it with an allow-all callback.
4. The actual station audio pipeline used by the listener endpoints, so worker output reaches the same station mixer.
5. A lifecycle hand-off to `createApp({ broadcastUpload: runtime.upload, broadcastPlayback: runtime.playbackService })`, including graceful shutdown.

Before enabling this in a live environment, add and pass a bootstrap-level integration test that proves: unauthenticated upload is rejected; a user cannot publish to another tenant's station; accepted bytes are persisted and queued; the worker decodes and enqueues PCM into the listener pipeline; and shutdown drains workers safely. Verify the health fields change only when the service is actually injected. Do not create a Fly volume, deploy, or incur infrastructure charges without explicit owner approval.

Until those gates are satisfied, use the existing live synthesiser streams only and report durable uploaded-track playback as not configured.