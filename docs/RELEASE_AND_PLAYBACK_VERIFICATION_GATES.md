# Aetheris AI Radio — release and playback verification gates

This checklist separates automated validation from real listener evidence. Passing CI is necessary but does not prove that a listener hears continuous audio.

## Current verified baseline

- Pull request: [#30](https://github.com/Chrisjames378/aetheris-ai-radio/pull/30) — draft, open, unmerged.
- Branch: `feat/server-broadcast-reliability-foundation`.
- Head: `831a534ea1d8f1a8104490521019ac532d48dc74`.
- CI run: [49006188517](https://github.com/Chrisjames378/aetheris-ai-radio/actions/runs/49006188517) — success.
- The single validation job completed all 23 stages, including TypeScript, Termux script validation, broadcast reliability, queue replenishment, ingest and Firebase auth tests, producer/audio/DJ tests, frontend build and Fly container build.
- This result is code/build evidence only. No physical listener playback, long-running broadcast, or live Music Library-to-server audio path has been verified.

## Playback acceptance gates

### Gate A — local Producer/DJ playback (device test required)

- [ ] Open the preview on the OPPO A6x using a current Android browser.
- [ ] Confirm the browser grants audio playback after a user gesture.
- [ ] Play a known-good local master and verify audible output.
- [ ] Enable automatic queue replenishment before starting a session.
- [ ] Verify appended tracks are approved/on-air and have explicit broadcast/commercial rights.
- [ ] Listen through at least two replenishment boundaries and crossfades.
- [ ] Repeat with screen locked and app backgrounded; record browser/OS behavior rather than assuming support.
- [ ] Confirm stop, project change and tab close stop the queue controller cleanly.

### Gate B — public server stream

- [ ] Start a station with an explicit operator action.
- [ ] Confirm the status endpoint reports scheduler running, station render progress, non-silent RMS/peak, and active listener count.
- [ ] Connect at least two independent listeners and verify audio is audible on both.
- [ ] Inject encoder failure in a controlled test environment; verify bounded recovery and listener cleanup.
- [ ] Verify stalled output/backpressure does not create unbounded memory growth.
- [ ] Run a multi-hour soak test and record listener reconnects, silence windows, render errors and encoder restarts.
- [ ] Confirm graceful shutdown closes encoder processes and listener responses.

### Gate C — user's Music Library into public radio

This gate is blocked until all of the following exist and are tested together:
- Authenticated upload transport mounted behind Firebase bearer verification.
- Durable tenant-aware station ownership/authorization.
- Private durable object storage with quotas, retention and deletion.
- Full audio decode/validation in a resource-limited worker.
- Durable station queue with idempotency and bounded capacity.
- Rights/provenance audit trail and operator withdrawal controls.
- End-to-end listener test proving an uploaded library master—not synthesized station audio—is heard.

The current ingest module and middleware are tested service foundations, not an exposed upload API. Do not open an upload route until the entire security chain is implemented.

### Gate D — release and distribution

- [ ] Choose and verify a stable preview/release deployment.
- [ ] Verify health endpoint, stream endpoint and status endpoint on the deployed build.
- [ ] Android PWA install and OPPO A6x playback acceptance.
- [ ] iOS Safari/PWA acceptance.
- [ ] Desktop Chrome/Edge/Safari/Firefox smoke tests.
- [ ] Native Android/iOS/desktop/Fire TV packaging only after the browser experience is stable.
- [ ] Confirm privacy, music rights, station terms, monitoring and rollback procedures.

## Deployment constraint

Vercel's GitHub deployment comments reported the free-tier daily deployment cap (`api-deployments-free-per-day`). Do not trigger repeated preview deployments to work around that limit. CI can continue independently; resume deployment verification when the quota resets or the owner explicitly authorizes a plan change.

## Test reporting rule

For every run, record the commit SHA, device/browser, station/format, duration, listener count, whether audio was physically audible, interruptions, errors and result. Mark a gate complete only when its evidence is recorded.