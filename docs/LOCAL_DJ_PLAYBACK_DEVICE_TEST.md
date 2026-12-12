# Aetheris AI Radio — Local DJ Playback Device Acceptance

## Purpose

Validate the browser-local Music Library queue player on real Android hardware before describing it as mobile-ready. Automated tests and desktop builds do not establish Android playback reliability.

## Current implementation boundaries

- Plays audio Blobs already saved in the current browser's IndexedDB library.
- Uses Web Audio buffer decoding and scheduled equal-power crossfades.
- Optional RMS-based track gain matching and adjustable master volume.
- Eight-track queue maximum, five-minute per-track maximum, 25 MiB per source and 24 million decoded channel samples per session.
- Audio remains on the device; this feature does not upload audio or start a server broadcast.
- Browser tab should remain open until background and locked-screen behaviour is proven.
- No broadcast rights or licence status is verified.

## OPPO A6x acceptance procedure

### 1. Prepare test material

1. Open the Aetheris preview on the OPPO A6x in the target Android browser.
2. Create or select a Music Library project with at least three playable audio tracks.
3. Include a short track, a longer track, and tracks with visibly different source levels.
4. Confirm each track plays individually in the Library before using the DJ player.
5. Record browser version, Android/ColorOS version, device free storage and battery state.

### 2. Queue and playback

1. Open Producer / DJ and inspect the generated queue order.
2. Start the automatic queue from a direct user tap.
3. Confirm the first track starts, the current-track label advances, and the progress indicator moves.
4. Listen across at least two transitions; confirm there is no unintended silence, abrupt jump or audible clipping.
5. Adjust master volume during playback and confirm smooth response.
6. Pause and resume; confirm the audio timeline resumes without restarting or duplicating tracks.
7. Stop playback; confirm audio stops and the player returns to idle.
8. Start the queue again and confirm the player can be reused.

### 3. Interruptions and lifecycle

Test separately and record results:
- Switch to another app for 30 seconds, then return.
- Lock the screen for 60 seconds.
- Receive a phone call or notification that takes audio focus.
- Turn Wi-Fi off and on (local playback should not need network after assets are loaded).
- Navigate to another project and verify playback stops.
- Reload the page and verify playback does not falsely report continuing.
- Close the tab and reopen it; confirm the library remains available and no stale audio plays.

### 4. Resource and thermal checks

1. Run a one-track session, then two, four and eight tracks.
2. Use longer tracks only within the stated five-minute limit.
3. Observe browser memory pressure, device temperature, battery drain and UI responsiveness.
4. Verify over-budget queues fail with a clear message rather than crashing the tab.
5. Repeat after a fresh browser restart.

## Pass criteria

- All selected tracks decode or fail clearly before playback starts.
- Queue order and track labels are correct.
- Crossfades are audible and free from obvious clipping or dropouts.
- Pause, resume, stop and restart behave consistently.
- Project changes stop the previous playback session.
- The browser remains responsive and does not crash under the documented limits.
- Library assets remain unchanged after playback.

## Release decision

Do not mark OPPO A6x acceptance complete until every relevant test above is performed on the physical device and results are recorded. Any locked-screen or background-audio failure must remain a documented limitation; do not claim reliable background playback based only on desktop CI.
