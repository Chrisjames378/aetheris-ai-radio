# Broadcast DJ Queue Replenishment

## Current implementation

`src/lib/radioQueueReplenishment.ts` provides two layers:

- `selectBroadcastQueueTracks` filters saved Music Library masters to approved/on-air assets with explicit `broadcast` or `commercial` permission.
- `BroadcastQueueReplenisher` loads a bounded next batch, excludes IDs already in the current queue and a bounded recent-play history, coalesces concurrent reads, and reports exhaustion instead of silently repeating the same tracks.

The queue is capped at eight tracks per batch. Audio assets are limited to 25 MiB and five minutes per track to align with the current mobile DJ playback limits. Genre filtering is optional.

## Playback-host integration

The local Producer / DJ workspace now wires the service into `LocalDjPlaybackEngine` through `AutomaticBroadcastQueueController`.

- Automatic replenishment is an explicit opt-in before a local playback session starts.
- The controller observes playback snapshots and requests more tracks when two remain in the active queue (default low-water mark).
- It computes capacity up to the eight-track rolling queue ceiling, records distinct current-track IDs, and excludes queued/recent tracks.
- It appends only approved/on-air master recordings with explicit `broadcast` or `commercial` usage permission.
- The engine decodes and schedules appended tracks in the existing Web Audio context with the configured crossfade and level matching.
- Exhaustion, append errors and disposal are surfaced in the Producer DJ panel. The controller is stopped on playback end/error, manual stop, project change and workspace unmount.
- The user can change the opt-in only while playback is stopped.

## What this does — and does not — mean

This is continuous **device-local browser playback** when the tab remains active and the browser can keep its Web Audio context running. It is not yet a public internet radio source and does not feed saved Music Library audio into the server encoder pipeline.

The existing server stream pipeline currently synthesizes station audio and encodes it for listeners. Bridging user-owned Music Library recordings into that server pipeline is a separate architecture and security milestone: it needs authenticated upload/ingest, server-side durable storage, per-track rights/provenance checks, station queue ownership, bounded decode/mix resources, and safe operator controls. Browser IndexedDB assets are not automatically available to the server. Do not describe local DJ playback as a live public broadcast.

## Verification

The dedicated `testBroadcastQueueReplenishment` command is included in CI. Controller tests cover low-water activation, above-threshold no-op, distinct play-history recording, exhaustion latching, append errors and disposal during an in-flight library read. CI run [49004121975](https://github.com/Chrisjames378/aetheris-ai-radio/actions/runs/49004121975) passed all 20 validation steps for the controller/service revision.

The Producer UI wiring is on the same draft PR branch. CI run [49004433403](https://github.com/Chrisjames378/aetheris-ai-radio/actions/runs/49004433403) is validating the UI integration; the Fly container build was still in progress at the last check. The OPPO A6x device procedure is extended in `docs/LOCAL_DJ_PLAYBACK_DEVICE_TEST.md`; physical audible continuity and background/locked-screen behavior remain unverified.
