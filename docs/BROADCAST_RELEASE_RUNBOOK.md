# Aetheris AI Radio — Broadcast release runbook

This runbook tracks the six release gates. A code implementation is not proof of a deployed, continuously audible service.

## 1. Durable private audio storage
- Implemented adapter: `FileBroadcastAssetStore` in `server/broadcastDurableAdapters.ts`.
- Uses owner-only directory/file modes, content SHA-256 verification, atomic temp-file rename, retry identity checks and delete support.
- Required before deployment: mount an encrypted persistent volume and set `AETHERIS_BROADCAST_DATA_DIR` to its absolute mount path. Never put this directory under the public web root.
- This adapter is single-host storage, not a multi-region object store. Do not scale writers across machines with this adapter.

## 2. Persistent station queue
- Implemented adapter: `FileBroadcastStationQueue`.
- Queue writes use an exclusive lock file, bounded lock wait, atomic replacement, active queue capacity and idempotency-key deduplication.
- Queue state survives process restart when the configured volume survives.
- One writer host per volume is required. A transactional database queue is required before multi-host or multi-region scaling.

## 3. Authenticated upload endpoint
- Firebase token verification and fail-closed middleware are already implemented as independent modules.
- Still required: configure a Firebase project ID, connect middleware to the route, add a bounded multipart upload parser, verify station ownership in a durable authorization store, and audit rights confirmation. Do not expose an upload route until all checks are wired and tested end-to-end.

## 4. Server-side playback
- The stream pipeline currently renders station synthesis. The durable queue is not yet consumed by the audio pipeline.
- Required: safe media probing/decoding in a resource-limited FFmpeg worker, owner/station ACL check on every read, format normalization to 44.1 kHz stereo PCM, crossfade integration and a strict fallback policy.

## 5. Continuous broadcast and listener tests
- Required: real deployment with persistent volume, stream endpoint smoke tests for MP3/OGG/WAV, reconnect/backpressure tests, multi-hour silence/continuity monitoring and external listener playback verification.
- CI can validate code and build artifacts; it cannot establish public internet audio continuity.

## 6. OPPO A6x device verification
- Required after a test preview is available: Android Chrome playback, screen lock/background behavior, Wi-Fi/mobile handoff, reconnect, Bluetooth output, EQ/crossfade listening and battery/thermal observation.
- Also package and validate browser/PWA first. Native iOS/macOS/Windows/Fire TV wrappers are separate release targets.

## Deployment safety
- No production secrets, volume, database, route, deployment or DNS are changed by this branch.
- Do not deploy until a persistent volume is mounted, Firebase project configuration and durable station authorization are provided, and CI plus end-to-end audio checks pass.
