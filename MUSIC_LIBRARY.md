# Device-local music library

The Library workspace adds production-project and audio-asset management without changing Aetheris's existing synth presets, procedural engine, broadcast, DJ, or orchestration storage. Its records live in an IndexedDB database named `aetheris-music-library` on the current web origin.

## What is stored

- Production projects with description, genre, and project stage.
- Track/master assets and linked stem assets, including MP3, WAV, and other browser-recognized audio uploads. The per-audio-file limit is 100 MiB; the browser/device may impose a lower total quota.
- Audio blobs, optional artwork blobs, format/size, title, genre, tempo, key, mood, provider/model, creative-direction/source notes, recorded license and rights-holder fields, user-recorded usage permission, and production status.
- Per-track favorites, project membership, version-family identifiers and sequence numbers, and device-local playlists.
- The Creator workspace can save the exact returned generated audio bytes and separately typed provider text output to this library. Saving does not call the music provider again. The generated track's prompt and provider/model provenance are retained; where the provider only returns an approximate requested duration, the library does not claim it as a measured duration.

A new version is created by importing an asset and selecting a compatible existing version family; master and stem families cannot be mixed, and stem revisions must remain linked to the same parent master. Asset status and favorite changes update that version's record; the audio blob itself is not edited in place. Deleting a master retains its child stem audio and metadata but clears their parent link so they do not remain attached to a missing master.

## Durability and privacy boundaries

IndexedDB is local to the browser profile, device, and web origin. It does not use Firebase, server storage, a cloud database, or cross-device sync. Data remains available across application/backend server restarts when the same origin and browser profile are used; changing hostnames/origins, ports in development, browser profiles, or devices creates a different store.

The UI warns that browser/site-data clearing, private-browsing cleanup, device cleanup, storage pressure/eviction, profile removal, or device loss can remove the data. A user can request `navigator.storage.persist()` from the Library page; the browser may decline, and a grant is not a backup guarantee. Export/restore and cloud backup are not implemented. Keep original files and an independent backup.

Audio and artwork stay in the browser. They are not sent to Aetheris servers by library operations. Existing cloud-auth/preset functions are not used for music-library assets.

## Rights and provider notes

Provider, model, license, rights-holder, and usage-permission fields are records supplied by the user or the Creator result; Aetheris does not verify ownership, determine license scope, or grant a commercial or broadcast license. New imports default to unknown permission. Review provider terms and your rights before broadcasting, distributing, or monetizing any file.

PR #17's full-song provider remains disabled by default and requires its owner-controlled server gate and separate per-request cost consent. This Library feature makes no provider calls and no production configuration changes. It does not create isolated stems from the Lyria master; stems can be imported and associated with a master when available from another authorized source.

## Validation

Run `npm run testMusicLibrary` to exercise the actual IndexedDB database in headless Chromium. The test runner uses `CHROMIUM_BIN` if set, otherwise `chromium` on `PATH`; it creates a temporary browser profile, writes a project/master/artwork/version/stem/playlist, exits Chromium, starts a new Chromium process with the same profile, and verifies the records and blobs survived. It does not make audio playable-content or provider-generation claims. The test uses small fixture blobs, not production audio.
