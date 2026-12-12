# Aetheris AI Radio — Broadcast Release Runbook

This runbook defines the safe path from the tested broadcast components to a real listener test. It deliberately does not enable production broadcasting.

## Current implementation boundary

The server-side broadcast foundation includes:
- WAV, MP3 and OGG/Opus listener output.
- FFmpeg decoding of WAV, MP3 and OGG/Opus source masters to bounded 44.1 kHz stereo PCM.
- Private durable file storage and a persistent station queue adapter.
- An opt-in playback runtime composition factory.
- Per-station playback workers and supervisor lifecycle controls.
- Listener-aware encoder recovery, silence telemetry and guarded silence recovery.

The runtime is intentionally not started by the normal server bootstrap. Upload and playback services must not be exposed until the deployment prerequisites below are met.

## Required deployment prerequisites

Do not enable the broadcast runtime until every item is verified:

1. **Persistent storage:** provision an encrypted persistent volume and mount it at a dedicated absolute path. Do not use the filesystem root, an ephemeral container layer, or a shared multi-writer filesystem with the current single-writer file adapter.
2. **Firebase identity:** configure the exact Firebase project ID and verify ID-token issuer/audience checks against that project.
3. **Tenant authorization:** provide a durable station ACL that checks the authenticated owner and station for every upload and playback operation. Never substitute a permissive allow-all callback.
4. **Station mapping:** ensure external station identifiers map explicitly to the worker/queue station keys. Reject unknown station IDs before writing audio or queue records.
5. **Broadcast rights:** require an affirmative rights/permission record for every uploaded master before it can be queued for public broadcast.
6. **Resource limits:** retain upload byte limits, decoder input/output limits, bounded PCM queues, encoder retry caps and per-station isolation.
7. **Operational monitoring:** capture listener count, encoder state, retry count, sustained-silence state, queue depth, worker lease age and process health without logging tokens or private audio.

## Pre-release verification

Run the repository CI workflow and require every job to pass, including:
- TypeScript validation and frontend build.
- Broadcast reliability and silence policy tests.
- Durable storage and queue tests.
- Auth and upload-route tests.
- Real FFmpeg source decoding tests for WAV, MP3 and OGG/Opus.
- Real FFmpeg listener encoding tests for MP3 and OGG/Opus.
- Concurrent listener, disconnect/reconnect and graceful-shutdown tests.
- Container build with FFmpeg installed.

A successful container build is not a production deployment and is not proof of audible listener playback.

## Staged listener test

After the prerequisites are satisfied, deploy only to an isolated test environment first:

1. Start with one test station and one authorized test account.
2. Upload a short audio master with explicit broadcast rights.
3. Verify the stored manifest hash and byte length.
4. Verify one queue item is claimed by exactly one station worker.
5. Verify decoded PCM reaches the station mixer and the queue item completes.
6. Connect a WAV listener, then MP3 and OGG/Opus listeners; verify non-silent audio and correct content types.
7. Disconnect/reconnect listeners and verify counters return to baseline.
8. Exercise encoder failure, timeout, retry exhaustion and graceful shutdown.
9. Run a longer soak before opening access to additional test listeners.

## OPPO A6x acceptance checklist

Use the phone only after an isolated preview is available and the server-side checks above pass.

- [ ] Open the test station over Wi-Fi and confirm audible playback.
- [ ] Confirm playback continues with the screen locked.
- [ ] Test Bluetooth output and reconnect.
- [ ] Switch between Wi-Fi and mobile data; confirm recovery.
- [ ] Background and foreground the browser/app.
- [ ] Listen for at least 30 minutes and note interruptions.
- [ ] Record battery use, device temperature and data consumption.
- [ ] Confirm the player recovers after a temporary network loss.

A phone test is complete only after a human confirms audible playback on the physical device.

## Safety and release controls

- Keep PR #30 open and unmerged until reviewed and explicitly approved.
- Do not alter production secrets, production configuration, paid infrastructure or production deployments as part of this runbook.
- Do not create a persistent volume or incur hosting charges without explicit approval.
- Treat a green CI run, a built preview, an audible server stream and a verified phone test as four separate milestones.
