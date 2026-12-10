# Vercel deployment

The Aetheris managed Preview is the development environment. Vercel should deploy the Vite build as static frontend assets and run `api/index.ts` as the Express serverless function for `/api/*` routes.

## GitHub branch

The existing `main` branch in `Chrisjames378/aetheris-ai-radio` contains a separate advanced audio/WebSocket implementation. The managed Phase 1 build is published separately as the `manus/phase1-vercel` branch so the existing main branch is not overwritten.

## Vercel setup

1. Import `https://github.com/Chrisjames378/aetheris-ai-radio` into Vercel.
2. Select the `manus/phase1-vercel` branch.
3. Keep the detected Vite framework and use the repository `vercel.json` configuration.
4. Add the environment variables below to Preview and Production as appropriate.
5. Deploy and verify `/api/health` before testing OAuth or contact delivery.

Required server variables:

- `DATABASE_URL`
- `MANUS_PROJECT_ID`
- `MANUS_JWT_SECRET`
- `MANUS_OAUTH_API_URL`
- `MANUS_OAUTH_PORTAL_URL`
- `APP_ORIGINS` with the exact Vercel production origin, for example `https://your-project.vercel.app`
- `RESEND_API_KEY`
- `EMAIL_FROM` using a sender verified in Resend, or the SMTP variables documented in `.env.example`

Optional variables:

- `CONTACT_TO` defaults to `aetheris.radio@gmail.com`
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`

Vercel Functions do not provide a persistent WebSocket server. The current managed Phase 1 build avoids the Vite HMR websocket in Preview and uses HTTP APIs. If the separate audio branch requires persistent WebSocket connections, keep that realtime service on a WebSocket-capable host and configure the frontend with its public `wss://` endpoint.
