# OPPO A6x device acceptance and release gates

**Purpose:** provide a repeatable, low-risk physical-device test procedure for Aetheris AI Radio.
**Status:** test procedure only. No OPPO device result is implied by this document.
**Safety:** use a non-production preview and synthetic or already-owned test audio. Keep paid music generation disabled.

## 1. Record the test environment

Before testing, record:

- Exact device model shown in Settings → About device (do not infer hardware from the marketing name).
- Android and ColorOS versions.
- Available internal storage.
- Chrome version and whether Aetheris is installed as a PWA or opened in a browser tab.
- Aetheris preview URL, build/commit SHA, date and local time.
- Battery level, power-saving mode, network type and signal quality.

Do not include account credentials, API keys, private notifications or personal audio in screenshots or reports.

## 2. Test safety and baseline

- [ ] Confirm the URL is a non-production preview and identify the exact build SHA.
- [ ] Confirm the Lyria paid-generation feature is disabled; do not enable it for this test.
- [ ] Confirm no production secrets or account settings are being changed.
- [ ] Start with a short, known-good synthetic WAV or MP3 file.
- [ ] For large-file tests, first confirm at least 1 GiB of free device storage.
- [ ] Keep a separate copy of every test audio file and exported backup.

If the preview cannot be identified or the paid-generation gate cannot be confirmed, stop and mark the test **BLOCKED**.

## 3. Creator and local playback

Use synthetic audio or an existing file; do not submit a paid generation request.

- [ ] Open AI Creator and confirm the screen renders without a blank panel or console-visible crash.
- [ ] Confirm provider status clearly reports that paid generation is disabled.
- [ ] Load or play the available test audio.
- [ ] Test play, pause, seek, volume and repeated play/pause.
- [ ] Confirm the displayed title, format and duration are sensible.
- [ ] Navigate to another workspace and return; confirm the page remains responsive.
- [ ] Confirm a save-to-library action does not call the generation endpoint again.

Record any unsupported format or decoding error with the file type and approximate file size.

## 4. Music Library persistence

- [ ] Save a test project and audio track.
- [ ] Confirm metadata, format, file size and project association.
- [ ] Create a new version and verify its version-family relationship.
- [ ] Close the Aetheris tab, fully close Chrome, reopen Chrome and return to the same origin/profile.
- [ ] Confirm the project, track and version are still present and the audio still plays.
- [ ] Test search, favorites and playlist operations if available.
- [ ] Confirm deleting or unlinking an asset produces the documented result.

The library is browser-profile and origin local. Clearing site data, changing browser profiles or origins, browser eviction, or losing the device can remove it. IndexedDB persistence is not a cloud backup.

## 5. Backup and restore

- [ ] Export a library ZIP and note its file size.
- [ ] Keep a copy outside the browser library, preferably on separate storage.
- [ ] Restore into a disposable test profile/library where possible; restore replaces the current library.
- [ ] Confirm projects, tracks, versions, playlists and artwork are present.
- [ ] Play restored audio.
- [ ] If a checksum tool is available, compare the restored media SHA-256 with the original.
- [ ] Confirm a tampered or oversized archive is rejected and existing library data remains intact.

Do not test restore against the only copy of valuable music.

## 6. Radio playback and Android lifecycle

Run these tests separately from local-file playback.

- [ ] Start a live radio stream and confirm audible output.
- [ ] Switch stations and confirm the old stream stops and the selected station plays.
- [ ] Stop playback manually and confirm it does not reconnect by itself.
- [ ] Background Chrome, return to the app, and record whether playback continued.
- [ ] Lock the screen briefly, unlock and record whether playback continued or recovered.
- [ ] Briefly interrupt network connectivity, restore it and observe reconnection.
- [ ] Repeat a controlled network interruption and check for duplicate audio streams.
- [ ] Leave the stream running for 15–30 minutes and note stalls, silence, heat, battery use and recovery.
- [ ] Trigger a DJ interaction during playback and confirm it does not corrupt or permanently interrupt the music stream.

Android/ColorOS battery optimisation and browser background restrictions may affect playback. Record observed behaviour; do not assume background playback is guaranteed.

## 7. Results and defect reporting

For every test, record one result:

- **PASS** — completed on the physical OPPO and evidence was observed.
- **FAIL** — reproduced defect; include steps, timestamp and safe screenshot/recording.
- **BLOCKED** — could not test because a prerequisite, preview or permission was unavailable.
- **NOT RUN** — not attempted.

Include the build SHA and device/browser details with every report. Separate automated test results, desktop-browser results and physical OPPO results. Never label a synthetic fixture as a real generated song or a desktop browser test as an Android device test.

## 8. Release gates

Do not call Aetheris production-ready until all of the following are satisfied:

1. PRs #17 → #18 → #19 have been reviewed and integrated in dependency order; PR #20 is reviewed independently.
2. CI, type checking, lint and relevant automated tests pass on the final integration commit.
3. Real provider generation has been explicitly cost-authorised, tested in a non-production environment, and verified to return playable audio. Until then, keep the paid provider gate disabled.
4. Creator → Library → version → export → restore → playback has been tested with real playable test audio on the target Android device.
5. Radio lifecycle, station switching, manual stop, network recovery and sustained playback have been tested on the target device.
6. Security, secret handling, rate limits, storage limits, error handling and operational telemetry have been reviewed.
7. The owner explicitly approves any production secret/configuration changes, paid infrastructure, merge to protected main, or deployment.

A passing synthetic browser workflow is valuable regression evidence, but it does not satisfy the real-provider or physical-device release gates.
