# Server-side Music Library broadcast ingest

## Implemented boundary

`server/broadcastLibraryIngest.ts` provides a server-side ingest contract for transferring an approved master from a user's library into an explicitly authorized station:

1. Validate bounded metadata, station identifier, audio size and duration.
2. Require a trusted caller identity and an authorization adapter to confirm that identity may publish to the target station.
3. Require `approved` or `on_air` status, explicit `broadcast` or `commercial` usage permission, and a rights confirmation attributed to the authenticated actor.
4. Verify the audio file signature against the declared WAV, MP3 or OGG MIME type.
5. Calculate a SHA-256 content digest and create a normalized asset/provenance manifest.
6. Derive a stable SHA-256 idempotency key from the authenticated owner, station, track ID and content digest. The queue adapter receives this key and must enforce atomic deduplication across retries; the service does not pretend an in-memory check is durable. The default storage asset ID is derived from the same key, so identical retries converge on the same object; a custom ID factory must preserve that property.
7. Store the asset through an injected storage adapter.
8. Hand the stored asset and idempotency key to an injected station queue adapter.
9. If queue handoff fails, request deletion of the stored asset and return a typed failure.

Limits: 25 MiB per asset, five minutes per track. Storage and station queue adapters are deliberately injected; the module has no ephemeral-memory or local-disk fallback.

## Firebase identity verification foundation

The application already signs users in with Firebase Authentication. `server/firebaseIdToken.ts` now provides server-side verification for Firebase ID tokens using Google's Secure Token signing certificates and Node's built-in cryptography. It checks the RS256 signature, signing key ID, Firebase project audience and issuer, subject, issue/expiry times and authentication time. Certificates are cached for a short bounded period. The verifier returns a principal UID; callers must use that verified UID rather than any actor/user ID supplied in request JSON.

The verifier is not yet mounted as Express middleware or connected to an upload route. It has no privileged Firebase Admin credentials and does not yet prove station ownership. A durable authorization adapter must still enforce that the verified UID owns or is permitted to publish to a station.

## Security and deployment gates still required

This is a tested service boundary, not an enabled HTTP upload endpoint. Before exposing it to users:

- Integrate the project's real authentication provider and verify tokens server-side. CORS and IP rate limiting are not authentication.
- Implement owner/station authorization against a durable database with tenant isolation.
- Implement object storage with private-by-default access, encryption, retention/deletion and lifecycle policy. `put` must be idempotent for the same asset ID and verify that an existing object's content hash matches rather than silently overwriting different bytes.
- Implement a durable station queue that atomically enforces the supplied idempotency key, bounded capacity and transactional or compensating handoff.
- Add authenticated upload transport (streaming/multipart) with request-size limits, timeouts, rate limits and abuse protection; do not accept base64 audio in JSON.
- Validate audio by decoding it in a resource-limited worker; header signatures alone do not prove that the entire file is safe or decodable.
- Add audit events, operator review/withdrawal, provenance records and rights dispute handling.
- Configure persistent storage and secrets only after explicit production approval.

No public endpoint calls this module yet. The existing public radio pipeline continues to render its synthesized station audio; it does not yet stream uploaded Music Library masters to listeners.

## Tests

`bun run testBroadcastLibraryIngest` covers station authorization, explicit rights, MIME/signature matching, size and duration limits, storage failure, queue failure rollback, supported audio signatures, deterministic idempotency-key stability and content-sensitive key changes. These tests validate the adapter contract, not a live authentication provider or cloud storage integration.

## Reusable Firebase bearer middleware

`server/firebaseAuthMiddleware.ts` now wraps the verified-token function as fail-closed Express middleware. It accepts only a Bearer authorization header, verifies the token, and places the resulting principal in `res.locals.firebasePrincipal`. It never trusts an actor ID from request JSON and returns a generic 401 response for invalid tokens without exposing verifier internals.

The middleware is covered by `bun run testFirebaseAuthMiddleware` for valid tokens, missing/malformed authorization headers, rejected tokens and unexpected verifier errors. It is not mounted on an ingest route yet. The route remains gated until durable station authorization, private object storage and a durable queue adapter exist; no public upload endpoint is enabled.


### Retry-safe rollback behavior

The asset-store `put` contract returns `true` only when the current request created the object and `false` when it verified an identical pre-existing object. Queue handoff rollback may delete only an object created by that request. This prevents a failed duplicate retry from deleting an asset referenced by an earlier successful queue item. Store adapters must preserve this return contract.
