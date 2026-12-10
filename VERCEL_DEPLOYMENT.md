# Vercel + persistent radio streaming

The Vite frontend can remain on Vercel, but continuous MP3/Ogg/WAV output must come from the Express radio server in `server.ts`. The Vercel catch-all API does not run that long-lived audio pipeline; its placeholder handler returns HTTP 501.

## Recommended split deployment

1. Deploy this repository as a **persistent Node.js service** on a host that supports long-running processes and FFmpeg child processes. The included `Dockerfile` installs FFmpeg and runs the production Express server.
2. Wait until the service is healthy and copy its HTTPS origin (for example, `https://your-radio-service.example`).
3. In the Vercel project's Environment Variables, set both `VITE_RADIO_API_BASE_URL` and `VITE_RADIO_STREAM_BASE_URL` to that origin, with no trailing slash.
4. On the persistent backend, allowlist the exact Vercel browser origin in `FRONTEND_ORIGINS` (comma-separated for multiple production/preview origins). The Express REST API and WebSocket server enforce this allowlist.
5. Redeploy the Vercel frontend so Vite includes the variables in the client bundle.
6. Test the persistent service:
   - `GET /api/streams/status` — JSON with the four stations.
   - `GET /api/stream/witchhouse.mp3` — HTTP 200, `Content-Type: audio/mpeg`.
   - `GET /api/stream/witchhouse.ogg` — HTTP 200, `Content-Type: audio/ogg`.
   - `GET /api/stream/witchhouse.wav` — HTTP 200, `Content-Type: audio/wav`.
7. Open the Vercel app, confirm state/model telemetry load from Fly, then press **Listen to Live Endpoint**. Test Ogg and WAV.

The backend serves REST state, station controls, model telemetry, WebSocket sync and audio from the persistent host. Keep Gemini credentials server-side; never put them in a `VITE_*` variable.

## Deploy the whole app on a persistent Node host

The included Dockerfile builds the Vite UI and runs the Express server in one long-lived process. In this arrangement, leave `VITE_RADIO_API_BASE_URL` and `VITE_RADIO_STREAM_BASE_URL` unset: the app uses the same origin. The host must allow open HTTP streaming responses and must not impose a short timeout on audio routes.

## Important limitation

Do not point `VITE_RADIO_STREAM_BASE_URL` at the Vercel deployment itself. Vercel's static frontend and serverless catch-all are not the persistent audio engine. A successful Vercel build alone does not prove that live audio is available.
