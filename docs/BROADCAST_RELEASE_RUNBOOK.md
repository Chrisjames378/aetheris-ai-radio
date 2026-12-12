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
- Implemented dependency-injected route: `server/broadcastUploadRouter.ts`, mounted by `createApp` only when explicit `broadcastUpload` dependencies are supplied.
- Uses Firebase bearer verification, derives owner identity exclusively from the verified UID, applies an upload rate limit, accepts bounded raw WAV/MP3/OGG audio, requires explicit rights confirmation and calls the shared ingest service.
- Route tests cover missing authentication, spoofed owner headers, rights confirmation and station authorization. CI test command: `bun run testBroadcastUploadRouter`.
- Still required before deployment: instantiate a verifier with the production Firebase project ID, provide a durable tenant-aware station ACL, mount the durable adapters on an encrypted persistent volume and pass these dependencies to `createApp`. The normal server bootstrap deliberately does not enable the route until those deployment-specific dependencies are configured.

## 4. Server-side playback
- Implemented foundations: `server/audioAssetDecoder.ts` performs bounded WAV/MP3/OGG decoding to 44.1 kHz stereo signed-16 PCM using fixed FFmpeg arguments, stdin-only media input, a 25 MiB compressed-input cap, five-minute output cap and timeout.
- `StationStreamChannel` in `server/audioStreamPipeline.ts` accepts decoded PCM through a bounded per-station queue and mixes it with the synthesised bed using smoothed gain; the queue capacity is five minutes of stereo PCM.
- `BroadcastPlaybackWorker` leases one station queue item, retrieves and re-verifies the owner/station-scoped asset manifest and SHA-256, checks broadcast rights, decodes, submits PCM, waits for the station queue to drain, then completes or retries the queue record.
- `FileBroadcastAssetStore.getAsset` revalidates asset identity, format, length and SHA-256 on each read.
- Still outstanding: the worker is not started by normal server bootstrap; there is no configured durable volume or production station ACL; FFmpeg process resource limits rely on the container's CPU/memory limits plus the decoder timeout/output cap; and actual FFmpeg-produced audio has not yet been verified end-to-end through an external listener.

## 5. Continuous broadcast and listener tests
- Required: real deployment with persistent volume, stream endpoint smoke tests for MP3/OGG/WAV, reconnect/backpressure tests, multi-hour silence/continuity monitoring and external listener playback verification.
- CI can validate code and build artifacts; it cannot establish public internet audio continuity.

## 6. OPPO A6x device verification
- Required after a test preview is available: Android Chrome playback, screen lock/background behavior, Wi-Fi/mobile handoff, reconnect, Bluetooth output, EQ/crossfade listening and battery/thermal observation.
- Also package and validate browser/PWA first. Native iOS/macOS/Windows/Fire TV wrappers are separate release targets.

## Deployment safety
- No production secrets, volume, database, route, deployment or DNS are changed by this branch.
- Do not deploy until a persistent volume is mounted, Firebase project configuration and durable station authorization are provided, and CI plus end-to-end audio checks pass.


### Upload API contract (when explicitly enabled)

`POST /api/broadcast/library/:stationId/:trackId` with `Authorization: Bearer <Firebase ID token>`, raw audio body and one supported Content-Type (`audio/wav`, `audio/x-wav`, `audio/mpeg`, `audio/mp3`, `audio/ogg`, `application/ogg`). Required headers: `X-Track-Title`, `X-Track-Genre`, `X-Duration-Seconds`, `X-Rights-Status` (`approved` or `on_air`), `X-Usage-Permission` (`broadcast` or `commercial`), and `X-Rights-Confirmed: true`. Owner identity is always the verified token UID; any client-supplied owner field is ignored. Upload body is capped at 25 MiB and requests are rate-limited. This is an API contract, not a currently enabled public endpoint.


### Queue-to-stream implementation status

- Added `server/audioAssetDecoder.ts`: fixed-argument FFmpeg decoding of WAV/MP3/OGG to 44.1 kHz stereo signed-16 PCM, with stdin/stdout pipes, one decoder thread, a 45-second default timeout, 25 MiB compressed-input limit and five-minute PCM output ceiling.
- Added the station PCM queue/mixer to `server/audioStreamPipeline.ts`. It mixes decoded tracks with a reduced synthesiser bed and smoothed gain, with queue-drain and cancellation operations.
- Added `FileBroadcastAssetStore.getAsset`, which reads only the requested owner/station path and rechecks manifest identity, byte length and SHA-256.
- Added `server/broadcastPlaybackWorker.ts`: leases one queue item for eight minutes, verifies owner/station and explicit broadcast rights, decodes the stored master, submits PCM to the station mixer, waits for the queue to drain and only then marks the queue record complete. Failures are retried; stalled playback clears queued PCM before retrying.
- Decoder and worker tests cover malformed/missing assets, rejected mixer handoff, retry behavior and stalled-playback cleanup.
- Integration is not complete: normal server startup does not start the worker, the durable volume and production ACL are not configured, and real FFmpeg audio has not been confirmed through an external listener.
- Added `server/broadcastPlaybackService.ts` as an explicit opt-in lifecycle coordinator. It initializes the asset store and station queue before starting the supervisor, prevents duplicate starts, and exposes bounded graceful shutdown. It is intentionally not connected to normal server startup; deployment-specific authorization and persistent-volume configuration remain prerequisites. Lifecycle tests: `bun run testBroadcastPlaybackService`. Do not enable public upload or claim live music broadcasting until those gates and a physical listener test pass.
