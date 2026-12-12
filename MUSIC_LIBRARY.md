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

The UI warns that browser/site-data clearing, private-browsing cleanup, device cleanup, storage pressure/eviction, profile removal, or device loss can remove the data. A user can request `navigator.storage.persist()` from the Library page; the browser may decline, and a grant is not a backup guarantee.

The Library can export a ZIP archive containing project/track/playlist metadata, original audio, artwork and SHA-256 digests. Restore checks the archive version, file set, metadata references, per-asset limits and every media digest before writing. A valid restore replaces the current browser library in one IndexedDB transaction. A failed validation or aborted transaction leaves existing records unchanged. Restore prompts the user before replacing the library. ZIP export is limited to 200 MiB and 2,000 tracks; total uncompressed media is limited to 256 MiB. Large assets can also be downloaded individually from their track cards. Keep backups on another device or storage service.

Audio and artwork stay in the browser until the user explicitly exports an archive or downloads an original. They are not sent to Aetheris servers by library operations. Supabase Storage is a future integration choice, not enabled by this PR; the app still has no cloud music bucket, cross-device media sync or cloud restore.

## Rights and provider notes

Provider, model, license, rights-holder, and usage-permission fields are records supplied by the user or the Creator result; Aetheris does not verify ownership, determine license scope, or grant a commercial or broadcast license. New imports default to unknown permission. Review provider terms and your rights before broadcasting, distributing, or monetizing any file.

PR #17's full-song provider remains disabled by default and requires its owner-controlled server gate and separate per-request cost consent. This Library feature makes no provider calls and no production configuration changes. It does not create isolated stems from the Lyria master; stems can be imported and associated with a master when available from another authorized source.

## Validation

Run `npm run testMusicLibrary` to exercise the actual IndexedDB database in headless Chromium. The test runner uses `CHROMIUM_BIN` if set, otherwise `chromium` on `PATH`; it creates a temporary browser profile, writes project/master/artwork/version/stem/playlist and 12 MiB audio plus 2 MiB artwork fixtures, exits Chromium, starts a new process with the same profile, and verifies persistence. It then round-trips a ZIP backup, checks media hashes and MIME metadata, rejects tampered audio, and checks that an aborted restore transaction does not clear records. The test fixtures are generated test bytes, not playable music, and do not test actual browser quota exhaustion or Android memory limits.
