# Broadcast DJ Queue Replenishment

## Current implementation

`src/lib/radioQueueReplenishment.ts` provides two layers:

- `selectBroadcastQueueTracks` filters saved Music Library masters to approved/on-air assets with explicit `broadcast` or `commercial` permission.
- `BroadcastQueueReplenisher` loads a bounded next batch, excludes IDs already in the current queue and a bounded recent-play history, coalesces concurrent reads, and reports exhaustion instead of silently repeating the same tracks.

The queue is capped at eight tracks per batch. Audio assets are limited to 25 MiB and five minutes per track to align with the current mobile DJ playback limits. Genre filtering is optional.

## Playback-host integration contract

The playback host should:

1. Create one replenisher per DJ session, configured for the station genre.
2. Call `recordPlayed(trackId)` only after a track has actually started (not merely been queued).
3. Request `replenish(currentQueueTrackIds)` when the playback queue reaches its low-water mark.
4. Append returned tracks only through a playback-engine API that can schedule them safely ahead of the current end time.
5. If `exhausted` is true, surface a clear “no eligible cleared tracks” status and do not loop unapproved assets.
6. Reset recent history only when the operator explicitly starts a new rotation or enables repeat mode.

## Important current limitation

The current `LocalDjPlaybackEngine` schedules a fixed batch at session start. It does not yet expose a safe append/reschedule API while audio is running. Therefore the replenisher is a tested queue-service foundation, not yet continuous gapless automation. Do not call the system continuously broadcasting until the playback host can append decoded tracks before the final scheduled track ends and listener-side playback has been verified.

## Verification

The dedicated `testBroadcastQueueReplenishment` command is included in CI. Required coverage includes rights filtering, status filtering, genre selection, exclusions, bounded batches, invalid audio, duplicate IDs, concurrent read coalescing, exhaustion and zero-length history.


## Rolling playback integration

The local DJ engine now exposes `appendTracks()` for adding decoded assets to the active Web Audio graph. It schedules equal-power crossfades against the current tail, rejects late/duplicate/oversized appends, and keeps the live queue capped at eight tracks. Completed non-final tracks are pruned from the active queue and their decoded-sample accounting is released, allowing the host to request another batch as the queue falls below its low-water mark. The host must still orchestrate `BroadcastQueueReplenisher`, observe playback snapshots, record played IDs, and request a batch early enough for the crossfade lead time. Automated CI and physical-device playback validation are still required.
