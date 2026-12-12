# AI model and orchestration audit

**Date:** 2026-12-12  
**Base:** `integration/ai-radio-mainline` at `b2722a0`  
**Branch:** `agent/manus/model-orchestration-audit`  
**Scope:** Provider/model routing, orchestration stages, specialist roles, evaluation, reliability, latency and cost telemetry. This is a static code and documentation review; no provider credentials were used and no live AI calls were made.

## Findings by priority

### P1 — Provider timeouts and total cycle latency are not bounded

`server/geminiOrchestrator.ts` calls `ai.interactions.create()` sequentially across route candidates. The helper can retry a model, then try further fallbacks, but it sets no explicit request deadline or cancellation signal. Optional embedding, evaluation, refinement, re-evaluation and TTS calls add further serial work in an evolution cycle. A slow provider request can therefore hold a station cycle longer than the broadcast task's low-latency intent. The server's `lastCycleDurationMs` is captured after `runSuperintendentCycle()` and before TTS synthesis, queueing and broadcast completion (`server.ts`, around the `runEvolutionCycle` success path), so it is not end-to-end cycle latency.

### P1 — Some provider errors bypass fallback

The fallback loop moves on for quota, selected transient-unavailable and model-not-found errors. Other errors are thrown immediately. Permission/access failures and many connection or generic server failures can therefore stop a task even when a later configured candidate might work. The special retry for rejected thinking-level configuration uses different cooldown durations: it assigns 90 seconds to model-missing failures, while the main loop assigns 30 minutes; its quota cooldown is fixed at 15 minutes rather than applying the main loop's provider retry-after logic (`server/geminiOrchestrator.ts`, `createInteractionJsonWithFallback`). The error parser and route behavior have unit coverage only for model-unavailable recognition, not for the orchestration paths.

### P1 — Quality gates can accept an unevaluated or low-scoring patch

The `SwarmSuperintendent` consensus score is primarily derived from deterministic checks on patch fields and role metadata, not independent model votes or rendered audio analysis (`server/swarmSuperintendent.ts`). Some evaluation axes use optimistic defaults when critic results are missing. Refinement errors are caught and the draft continues through cycle commit. No minimum quality threshold blocks publication, restores the prior patch, or marks an evolution degraded. The current quality score is useful as a heuristic, but it is not a validated acoustic-quality measure.

### P1 — Specialist participation is represented more strongly than runtime inference supports

The registry explicitly says its 512 H-### entries are logical roles, not 512 independently hosted model instances (`server/collectiveRegistry.ts`). A selected task force is sent as context to a small number of provider calls. The composition response supplies specialist-style reasoning, handoffs and cluster attributions, which are then displayed in the UI. Those attributions do not establish independent inference by each listed specialist. The code does have task-routed Gemini calls and an optional critic council, but the role-level contribution trail should be labeled as generated role simulation unless independent calls are added.

### P1 — Latency and cost telemetry omit material provider work

`server/modelRouter.ts` keeps in-memory attempt counts, success/failure counts, lifetime average latency, cooldown and last error by model. It resets on process restart and is not split by task, primary/fallback/retry role, or time window. It has no token/cost accounting, tail latency, per-cycle trace, or accounting for embeddings and TTS. The optional critic council can add a second model call, but is disabled unless `AETHERIS_AI_COUNCIL_ENABLED=true`; `ARCHITECTURE.md` currently describes the two-model council as the default. Avoid enabling extra calls without an explicit cost decision.

### P2 — Health ranking is coarse and long-lived

Fallback ordering uses each model's lifetime success rate and mean latency. It is shared across tasks, does not decay old outcomes, and uses failures in the mean-latency denominator. A broadcast failure history can influence composition routing, and a model can remain penalized by old errors after current health improves. The behavior is covered by basic sort/cooldown tests but not by task-specific or time-window tests.

### P2 — Runtime configuration accepts unchecked model overrides

`AETHERIS_MODEL_*`, the preferred model and council model strings are accepted without validation against task capabilities or supported API features. Unknown IDs are eventually handled by provider error fallback, but configuration mistakes are not surfaced early and there are no focused tests for invalid or incompatible overrides. Current Google documentation lists the default Gemini 4, Gemini 3.8/3.5, embedding and TTS model IDs used in the router; project-level access, quota and API support still depend on the configured Google AI project.

### P2 — Response normalization protects audio fields better than contribution provenance

Patch values are clamped and normalized, but raw JSON is parsed without comprehensive runtime schema validation. Reasoning-token model IDs and some role labels are accepted from generated output without confirming that the attributed ID belongs to the selected task force. This can make the UI's contribution and consensus explanations inaccurate even where the final patch remains within numeric limits.

### Documentation mismatch — Council default and TTS API support

`ARCHITECTURE.md` describes the critic council as running by default, while runtime enables it only through `AETHERIS_AI_COUNCIL_ENABLED=true`. It also describes Gemini 3.8 TTS as GenerateContent-only and unsupported by Interactions. Google's current [TTS documentation](https://ai.google.dev/gemini-api/docs/speech-generation) includes both Interactions API examples and supported multi-speaker TTS for Gemini 3.8 Flash TTS and Flash-Lite TTS; the broader [Interactions API guide](https://ai.google.dev/gemini-api/docs/interactions) lists supported models but is not an exhaustive statement of all feature/model combinations. The current GenerateContent TTS path should be validated against the current SDK and API guide, and the architecture wording should be corrected rather than repeated as a restriction.

## Current strengths

- Task-specific primary models, fallback lists, model overrides and thinking-level normalization are separated in `server/modelRouter.ts`.
- Known model-not-found and quota/unavailable paths can cool down a model and try candidates after it.
- The Gemini route status is exposed through `/api/ai/models/status` on the persistent server, and health-ranked routing tests exist.
- Patch parameters are bounded and station tempo/swing ranges are enforced during normalization.
- The 512-role registry explicitly documents its logical-role limitation, and architecture materials describe the actual provider routing.
- TTS failures are caught independently from the patch-generation path, allowing broadcast text/state to continue without voice audio.

## Follow-up work as separate review tasks

1. **Fallback reliability tests and bounded calls:** Add injectable provider/client seams and tests for candidate ordering, 403/5xx/network errors, quota retry-after, thinking-level retry, previous interaction expiry, timeout/cancellation, cooldown expiry and absent credentials. Define a per-task deadline and ensure remaining fallback time is bounded. Keep the behavior change in a separate PR.
2. **Evaluation and specialist-trace truthfulness:** Distinguish heuristic cluster scores from independent model evaluations in API/UI language. Add runtime schemas and enforce task-force identity in attribution. Define an explicit degraded/fail-open policy for missing critics and refinement errors; add tests before changing publication behavior.
3. **Offline quality benchmark:** Render representative generated patches and score mechanical constraints (tempo, clipping/headroom, density and genre rules) against fixture cases. Add a small human-rated listening set before claiming perceptual quality improvements. No credentials should be required to run this suite.
4. **End-to-end latency and cost telemetry:** Add per-cycle stage timing and explicit provider-call records for composition, critics, embeddings, refinement and TTS. Capture usage/cost only when supplied by provider responses; expose percentiles and fallback path. Keep storage bounded and make any persistent telemetry opt-in.
5. **Routing health and compatibility metadata:** Track health by task with bounded rolling windows, encode model capabilities in metadata rather than model-name substring tests, and add a scheduled/manual compatibility check against official provider documentation without including production secrets.
6. **Documentation correction:** Align the architecture's council default and TTS API statements with the deployed code and current official docs in a standalone docs PR.

## Validation and limitations

| Check | Result |
| --- | --- |
| `bun install --frozen-lockfile` | Passed with Bun 1.4.5; 448 packages installed. Bun reported two blocked package postinstalls. |
| `bun run lint` | Passed (`tsc --noEmit`). |
| `bun run testAI` | Passed: 10 tests, 0 failures, 0 skipped. Tests cover basic model routing and rate limiting only. |
| `bun run build` | Passed. Vite built 1,768 modules; emitted a warning that the minified JavaScript chunk is about 1.99 MB (561 KB gzip), above the 500 KB warning threshold. |
| `bash -n scripts/verify-radio.sh` | Passed. |
| `docker build --tag aetheris-ai-radio:ci .` | Not run: Docker CLI is not installed in this environment (`docker: command not found`). |

No live provider calls, authenticated endpoint checks, TTS generation or audible playback tests were performed. No production secrets were read, added, logged or changed. No deployment or production data was touched. The existing tests do not validate actual model access, synthesis quality, audio playback, or total AI cost.

## Review and rollback

This branch adds only this audit document. It changes no runtime code, dependencies, model configuration, credentials or infrastructure. Rollback is to revert the single documentation commit. No deployment is applicable.
