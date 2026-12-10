# Vercel deployment

The advanced Aetheris Hybrid Radio frontend is built as a Vite static bundle. Its Express API is exposed through `api/[...path].ts`, which reuses the routes in `server.ts` for `/api/state`, `/api/health`, `/api/models`, station evolution, votes, DJ controls, and cloud-vault discovery.

Vercel serverless functions do not provide a durable WebSocket server or a persistent audio stream process. The UI therefore continues to use its local Web Audio synthesizer and reconnects its `/ws` client when the deployment does not provide a WebSocket endpoint. Long-lived MP3/Ogg/WAV streaming requires the Node server deployment described in the main README or another persistent runtime.
