# Server broadcast reliability foundation

This document covers both a provider- and transport-independent lifecycle policy and the reliability mechanisms currently connected to the live stream pipeline. The lifecycle reducer/readiness contract is not yet wired as a single end-to-end broadcast controller; live encoder recovery, scheduler fault isolation and read-only telemetry are integrated separately.

## Lifecycle
- `idle → starting`: operator or service requests a broadcast.
- `starting → live`: only after encoder, schedule, audio source and output are all ready.
- `live → degraded`: heartbeat or source failure is detected.
- `degraded → recovering`: bounded exponential retry is scheduled.
- `recovering → live`: a real recovery check succeeds.
- `recovering → stopped`: the configured attempt budget is exhausted.
- Any active lifecycle can be explicitly stopped.

## Safety and operational rules
- The lifecycle policy supports bounded recovery (five attempts by default) with exponential backoff capped at 30 seconds.
- The live shared MP3 encoder now has station-local crash recovery: while listeners remain connected it retries up to five times with 1, 2, 4, 8 and 16 second delays. It does not restart when the station has no MP3 listeners, and an explicit fresh listener session can reset an exhausted retry budget.
- Each OGG/Opus listener encoder now has its own bounded recovery (up to five retries at 1, 2, 4, 8 and 16 seconds). The HTTP listener is retained during restart; exhaustion closes only that listener's response. Intentional disconnect/server stop cancels pending retries.
- MP3 and OGG process exits/failures and restart counts are exposed in station delivery health. Recovery does not restart the station synthesizer or other listeners.
- Encoder stdout handlers discard late buffered output from a process that is no longer the active MP3 encoder or the current per-listener OGG encoder. This prevents stale frames from a failed process being mixed into a replacement listener stream.
- WAV, MP3 and OGG listener cleanup is tied to the HTTP response `close` event, so the listener remains registered for the lifetime of the streaming response rather than being removed when the incoming request completes.
- Events require monotonic timestamps; error text is capped at 240 characters.
- A heartbeat is stale only when age is strictly greater than the timeout.
- A lifecycle state is not proof that listeners received audible audio. Production monitoring must separately observe encoder output, stream writes, client delivery and audio continuity.
- Do not connect browser IndexedDB assets directly to public broadcast. A future bridge requires authenticated upload, explicit rights confirmation, storage retention/quotas, and server-side format validation.
- Do not automatically restart paid AI generation or invoke paid model providers during recovery.

## Integration sequence
1. Add deterministic process-level fault-injection tests for MP3 and OGG spawn errors, process exits, duplicate error/exit events, retry exhaustion, disconnect and server-stop cancellation.
2. Connect the lifecycle reducer to real scheduler, audio-source, encoder and writable-output readiness signals.
3. Extend read-only status with actionable readiness blockers and heartbeat age once those signals are authoritative.
4. Test empty audio, stalled output, backpressure and recovery under multiple concurrent listeners.
5. Run soak tests and OPPO A6x browser playback tests before release.

This commit provides the tested state machine and readiness contract only. It does not claim continuous broadcasting is complete.

## Read-only pipeline telemetry

The existing `GET /api/streams/status` response now includes a `pipeline` object sourced from the live AudioStreamPipeline instance:
- `running`: whether the pipeline scheduler is running.
- `channelCount`: configured station stream channels.
- `totalHttpListeners`: currently attached HTTP listeners.
- `renderedStationCount`: channels with at least one rendered second.
- per-station rendered duration, listener count, encoder flags, RMS and sample peak.
- per-station delivery counters for WAV blocks, MP3 chunks and OGG chunks skipped under client backpressure, plus encoder input blocks skipped.
- per-station MP3 encoder restart/failure counts, current retry attempts and retry-exhaustion status.
- per-station OGG encoder restart/failure counts. OGG retries are tracked per listener internally; current per-listener retry attempts are not yet exposed as a detailed list.
- scheduler tick count, missed-deadline count, last tick timestamp and maximum observed scheduling lag.

These are operational observations, not proof of listener-side audibility or uninterrupted delivery. The endpoint remains read-only; no new restart or deployment control is exposed.


## Station render fault isolation

- The shared scheduler catches render exceptions per station rather than allowing one station's tick to abort the scheduler loop or prevent other stations from rendering.
- Per-station render health records total failures, consecutive failures, last failure time and a bounded error message. Repeated identical fault logs are rate-limited to one per 30 seconds per station.
- A successful subsequent render clears the consecutive-failure count and current error while preserving historical failure totals.
- This is fault containment, not automatic repair of a broken synthesizer. A station that continues to throw is retried on later scheduler ticks; a future controlled recovery layer should decide whether to reset/recreate that station's synth state.
