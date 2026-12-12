# Broadcast library production activation checklist

This checklist is a release gate, not a claim that library playback is already enabled in production. The default server bootstrap intentionally does not mount the upload route or start the library playback service.

## Current safety boundary

- The durable adapters are file-backed and require a persistent, encrypted, mounted volume.
- The current file-backed adapters are single-writer. Do not mount the same data directory read/write on multiple app machines.
- The runtime composition requires a Firebase project ID, a real Firebase ID-token verifier, a tenant-aware station authorization callback, and the actual station stream pipeline.
- Uploads require an authenticated Firebase UID, an explicit rights confirmation, supported audio MIME type, and station authorization.
- A successful CI build or HTTP stream-header response does not prove audible playback.

## Required release gates

### 1. Provision persistent storage

- Select a supported persistent volume in the same region as the single radio backend machine.
- Encrypt storage at rest and restrict filesystem access to the application identity.
- Mount it at a dedicated absolute, non-root path.
- Set `AETHERIS_BROADCAST_DATA_DIR` to that mount path only after the mount is verified writable and persistent across machine restarts.
- Confirm backup, retention, restore, capacity monitoring, and recovery procedures.
- Do not scale this file-backed runtime to multiple writers. A future multi-machine deployment needs a transactional/shared object-store adapter and distributed queue/locking.

### 2. Configure and verify Firebase authentication

- Use the intended production Firebase project ID.
- Configure the server-side Firebase Admin credential mechanism supported by the deployed environment; never commit credentials or expose them as Vite variables.
- Verify issuer, audience/project, signature, expiry, and revocation policy as required by the auth implementation.
- Test valid, expired, revoked, malformed, and wrong-project tokens.
- Confirm the verified UID is the sole actor identity used for upload and rights confirmation.

### 3. Implement the tenant-aware station ACL

- Supply a real authorization callback that checks the verified UID against the requested station and tenant in the authoritative database.
- Deny by default; do not infer permission from client-supplied owner, tenant, station, or rights fields.
- Test allowed owner, denied cross-tenant user, unknown station, disabled account, and revoked permission.
- Confirm ACL outages fail closed.

### 4. Enable runtime through explicit dependency injection

Only after gates 1–3 pass:
- Construct the actual stream pipeline.
- Call `createBroadcastRuntime` with the mounted data directory, Firebase options, tenant-aware ACL, and real pipeline.
- Pass the returned `upload` and `playbackService` into the existing `createApp` options.
- Keep this activation in a separately reviewed change; do not add placeholder credentials, permissive ACLs, ephemeral disk, or an in-memory production queue.
- Confirm service startup initializes the asset store and station queue before workers start, and graceful shutdown awaits worker termination.

### 5. Verify end-to-end playback

- Upload a test master for which the uploader has documented broadcast rights.
- Confirm idempotent retry, checksum/length verification, and durable queue state.
- Confirm the worker leases, decodes, mixes, drains, and completes the queue item; verify failure/retry and lease recovery.
- Connect simultaneous MP3 and OGG listeners and verify non-empty, continuing encoded audio.
- Verify reconnect, listener disconnect, encoder failure/recovery, silence alarms, and graceful shutdown.
- Run a sustained soak and inspect memory, CPU, disk, queue age, encoder state, and listener telemetry.

### 6. OPPO A6x physical acceptance

Only after a stable test stream is reachable:
- Test on the OPPO A6x over Wi-Fi and mobile data.
- Verify audible MP3 playback, screen lock/background playback, Bluetooth output, network handoff, reconnect, and battery/thermal behaviour.
- Record the app/browser, stream URL, test date, observed interruptions, and pass/fail result.
- Do not mark device verification complete until a real listener test has been reported.

## Release decision

Do not enable library upload/playback in the default production bootstrap until all gates above have evidence and the activation change has been reviewed. Existing CI validates automated code paths; it does not provision infrastructure, deploy the service, or verify physical-device audio.
