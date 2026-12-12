# Server broadcast reliability foundation

This module is a provider- and transport-independent reliability policy. It is deliberately not wired to the live server loop yet; that integration must bind real encoder, scheduler, source and writable-output signals rather than simulated health.

## Lifecycle
- `idle → starting`: operator or service requests a broadcast.
- `starting → live`: only after encoder, schedule, audio source and output are all ready.
- `live → degraded`: heartbeat or source failure is detected.
- `degraded → recovering`: bounded exponential retry is scheduled.
- `recovering → live`: a real recovery check succeeds.
- `recovering → stopped`: the configured attempt budget is exhausted.
- Any active lifecycle can be explicitly stopped.

## Safety and operational rules
- Recovery is bounded (five attempts by default) with exponential backoff capped at 30 seconds.
- Events require monotonic timestamps; error text is capped at 240 characters.
- A heartbeat is stale only when age is strictly greater than the timeout.
- A lifecycle state is not proof that listeners received audible audio. Production monitoring must separately observe encoder output, stream writes, client delivery and audio continuity.
- Do not connect browser IndexedDB assets directly to public broadcast. A future bridge requires authenticated upload, explicit rights confirmation, storage retention/quotas, and server-side format validation.
- Do not automatically restart paid AI generation or invoke paid model providers during recovery.

## Integration sequence
1. Wire encoder start/exit/error events and output-write progress.
2. Wire scheduler and audio-source availability.
3. Publish a truthful read-only status endpoint with readiness blockers and heartbeat age.
4. Add fault-injection tests for encoder crash, empty audio, stalled output, and restart exhaustion.
5. Run soak tests and OPPO A6x browser playback tests before release.

This commit provides the tested state machine and readiness contract only. It does not claim continuous broadcasting is complete.

## Read-only pipeline telemetry

The existing `GET /api/streams/status` response now includes a `pipeline` object sourced from the live AudioStreamPipeline instance:
- `running`: whether the pipeline scheduler is running.
- `channelCount`: configured station stream channels.
- `totalHttpListeners`: currently attached HTTP listeners.
- `renderedStationCount`: channels with at least one rendered second.
- per-station rendered duration, listener count, encoder flags, RMS and sample peak.

These are operational observations, not proof of listener-side audibility or uninterrupted delivery. The endpoint remains read-only; no new restart or deployment control is exposed.
