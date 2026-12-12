# AI execution budgets and attribution

AI orchestration uses a process-local execution controller to bound a task across provider retries and model fallbacks. Interactions attempts share the same deadline, per-work-task call counter, and output-token budget. A rejected provider attempt still consumes one model-call unit; successful responses consume reported output tokens, and successful responses without token usage conservatively consume their granted allowance.

## Configuration

All settings are optional environment variables. Invalid values fall back to defaults.

- `AETHERIS_AI_TASK_DEADLINE_MS` sets the default aggregate task deadline in milliseconds (default `300000`).
- `AETHERIS_AI_DEADLINE_<TASK>_MS` overrides the deadline for an orchestration task (`COMPOSITION`, `REFINEMENT`, `EVALUATION`, `BROADCAST`, or `STATION_DISCOVERY`).
- `AETHERIS_AI_BUDGET_<TASK>_MAX_CALLS` sets the aggregate provider-call limit for a work-task (`COMPOSITION`, `REFINEMENT`, `EVALUATION`, `BROADCAST`, `STATION_DISCOVERY`, or `EMBEDDING`).
- `AETHERIS_AI_BUDGET_<TASK>_MAX_OUTPUT_TOKENS` sets an output-token limit where that work-task supports it.
- `AETHERIS_AI_PRICE_<MODEL>_INPUT_USD_PER_MILLION_TOKENS` and `AETHERIS_AI_PRICE_<MODEL>_OUTPUT_USD_PER_MILLION_TOKENS` optionally provide local per-model rates. Replace non-alphanumeric characters in the model name with underscores and uppercase it.

Defaults are visible at `/api/ai/models/status` under `execution.policy`. That endpoint also reports active task snapshots and bounded aggregates under `execution.usageByProviderModelTaskStation`, grouped by provider, model, task, and station. These aggregates are in memory and reset on server restart. When rates are absent, token usage is reported but `estimatedCostUsd` is `null`; the application does not call pricing APIs or introduce a billing service. If any included call lacks usage or configured rates, the aggregate monetary estimate is null rather than pretending to be complete.

## Limits and operational notes

- Interactions output caps are enforced by setting `generation_config.max_output_tokens` to the remaining allowance. The budget is enforced locally across retries and fallbacks.
- Embeddings do not expose the same output-token cap; embedding calls are counted and receive the task abort signal. TTS remains on its existing GenerateContent path and is not yet included in these budgets or usage aggregates.
- SDK cancellation is best-effort. Aborting a client request does not guarantee that Google stopped server-side processing or that billing stopped.
- Usage and cost figures are attribution estimates, not invoices. They include only usage returned by the provider and local rates explicitly supplied by the operator.
- Existing station configuration persistence is unchanged; execution controls are process-local and do not rewrite saved station settings.
