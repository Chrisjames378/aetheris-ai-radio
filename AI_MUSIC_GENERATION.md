# AI Music Creation: Lyria 3.5 adapter

## Scope

The AI Creator workspace adds a full-song generation adapter for Google Lyria 3.5. It does not replace Aetheris's existing procedural synthesizer, patch composition, DJ, radio, MIDI hardware control, or existing TTS paths. Generated audio is returned as an `audio-track`; any provider-generated lyrics or arrangement text is kept in a separate `generatedText` field. A text-only result is an error, not a substitute for audio.

Current controls include title, genre, tempo, key, mood, approximate target duration, creative direction/arrangement, instrumental-only versus vocals, optional custom lyrics, and MP3/WAV. The adapter requests one stereo master. Isolated stems and MIDI-file export are not claimed or exposed. Exact duration is prompt-directed and not guaranteed.

## Provider cost and approval controls

Google's official Lyria 3.5 model documentation lists the full-song model at **$0.08 per song**, with no free tier. This figure was checked on 2026-12-13 and can change; the provider's current pricing is authoritative. Before a request can be attempted, both conditions are required:

1. `AETHERIS_LYRIA_ENABLED=true` must be configured by the server owner. It is `false` by default in `.env.example` and is not enabled in this change.
2. The user must explicitly check the per-request price-consent box in the Creator UI; the API independently rejects a request without `confirmPaidGeneration: true`.

The server uses the existing server-only `GEMINI_API_KEY`; it is never sent to the browser or included in responses. The provider call uses `store: false`, a 180-second request timeout, and a `strategy: none` retry policy. No fallback to another paid model occurs. An HTTP error after a provider request begins can still leave a provider-side charge; the UI and API do not promise refunds or idempotent billing.

No production secret, provider account, environment toggle, or production service was changed. No paid provider request was made during implementation or testing. Turning the feature on must be an explicit owner-controlled configuration and usage decision.

## Provider source review

- [Lyria 3.5 music generation guide](https://aistudio.google.com/docs/music-generation): full-length songs, approximate duration prompt control, vocals/lyrics, 44.1 kHz stereo output, Interactions API, and MP3/WAV response options.
- [Gemini API pricing](https://aistudio.google.com/docs/pricing): listed per-song full generation cost.
- The current guide says Lyria RealTime / Live Music API are deprecated with a scheduled 2026-12-15 shutdown. This adapter intentionally targets the non-real-time `lyria-3.5` model.

Provider technical capability is based on published documentation, not a live provider-call verification. Licensing, ownership, and commercial-use rights must be checked against the account's current Google AI terms before commercial release; this PR does not make a rights determination.

## Verification status

- **Implemented:** server-side provider adapter, request validation, explicit consent gate, owner-controlled feature gate, bounded request fields, provider output format checks, MP3/WAV response handling, audio/text type separation, no automatic paid retries/fallbacks, and a dedicated limit of one paid request per minute per client IP.
- **Implemented but not exercised against a live provider:** real Lyria API invocation path. The live provider requires a configured paid Google AI project and explicit authorization.
- **Verified in automated tests:** provider gate rejects before the injected provider function is called; consent is mandatory; prompt controls; WAV/MP3 request contract; valid sample audio signatures; malformed or missing audio failures; provider errors sanitized and no fallback is attempted.
- **Awaiting paid provider authorization:** one real full-song generation, returned-audio listening/quality evaluation, and actual provider licensing review.
- **Not included:** local/server-side durable track library, project/version management, artwork, isolated stems, and end-to-end device testing. Those belong in subsequent isolated PRs.
