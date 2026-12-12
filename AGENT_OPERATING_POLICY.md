# Aetheris AI Radio — Independent Agent Development Policy

## Purpose

Allow independent coding agents (including Manus) and GitHub Actions to continue improving Aetheris AI Radio without requiring an active ChatGPT session, while keeping the owner in control of integration, production, credentials and spending.

## Authority model: review-only

Agents may:
- Read the repository, inspect CI failures and diagnose defects.
- Create their own feature/fix branches from the latest approved integration branch.
- Implement changes on those branches and run the repository's checks.
- Open draft or ready-for-review pull requests with a clear summary, test evidence, risks and rollback notes.
- Respond to review feedback and update their own branch.

Agents must not:
- Push directly to `main` or `integration/ai-radio-mainline`.
- Merge, enable auto-merge, close or retarget another agent's pull request without owner approval.
- Deploy to Fly.io, Vercel or any production environment.
- Create, resize or start paid infrastructure, databases, machines or subscriptions.
- Change billing, account plans, repository secrets, environment variables, access controls or production data.
- Expose, copy, log or commit API keys, tokens, cookies, private user data or credentials.
- Disable CI, weaken security checks, or bypass required approvals.
- Treat a passing build as proof of live audio playback or production readiness.

## Branch and pull-request protocol

1. Use a unique branch per task, named `agent/<agent-name>/<short-task>` or `fix/<short-task>`.
2. Start from the latest `integration/ai-radio-mainline` unless the owner specifies another base.
3. Never have two agents edit the same branch concurrently.
4. Keep pull requests small and focused. Prefer draft PRs while work is incomplete.
5. Target `integration/ai-radio-mainline` for review first. Only the owner decides whether work is promoted to `main`.
6. Include: problem statement, files changed, architecture impact, tests run and results, known limitations, security implications, cost implications, and rollback steps.
7. Do not claim a test passed unless its actual command or CI run completed successfully. Report skipped tests explicitly.

## Priority order

1. AI model quality and orchestration: provider/model compatibility, task routing, fallback behavior, timeout/retry policy, structured outputs, model health and latency/cost telemetry.
2. AI DJ and broadcast reliability: dialogue continuity, safe content handling, queue transitions and recovery.
3. Live audio and stream reliability: persistent backend behavior, reconnects, format compatibility and audible end-to-end tests.
4. Security, rate limits, observability, persistence and mobile operator experience.

AI quality improvements must not silently increase paid model usage. Prefer configurable model selection, bounded retries, explicit opt-in for multi-model councils, and visible per-task cost/latency telemetry.

## Required validation for each PR

Run the applicable repository checks:
- `bun install --frozen-lockfile`
- `bun run lint`
- `bun run testAI`
- `bun run build`
- `bash -n scripts/verify-radio.sh`
- `docker build --tag aetheris-ai-radio:ci .`

For server/API changes, add or update focused tests. For audio/stream changes, document actual endpoint checks and a separate audible playback test; HTTP success alone is insufficient. For model changes, test primary selection, fallback ordering, cooldowns, timeout/error handling and safe behavior when credentials are absent.

## GitHub Actions and deployment boundary

- CI may run automatically for pushes and pull requests and may build/test disposable artifacts.
- CI must use least-privilege permissions and must not receive production secrets for ordinary validation.
- Production deployment remains a manually initiated workflow from `main` with the exact confirmation `DEPLOY AETHERIS RADIO`, a configured GitHub production environment, and an app-scoped Fly token.
- No agent may trigger that workflow or provide the deployment confirmation on the owner's behalf.
- Keep production resources unchanged until the owner reviews expected recurring costs and explicitly approves.

## Manus onboarding checklist

The repository owner should connect `Chrisjames378/aetheris-ai-radio` in Manus using Manus's GitHub integration, then provide Manus with this policy and ask it to:
1. Read this policy, `README.md`, `TERMUX_MOBILE_GUIDE.md`, and the open integration PR.
2. Confirm the GitHub connection can create branches and pull requests, but do not grant or use deployment credentials.
3. Create a dedicated branch for each task and open PRs for owner review.
4. Begin with an AI-model quality audit and propose a prioritized, testable plan before making broad architectural changes.
5. Never request secrets in chat; report missing credentials by variable name only.

If Manus offers permission scopes, select repository read/write sufficient for branches and PRs only where possible. Do not grant organization administration, secrets management, billing, or deployment access. The exact scopes available depend on Manus's current GitHub integration.

## Owner approval gates

Owner approval is required before:
- Merging any pull request.
- Promoting integration changes to `main`.
- Deploying to any live environment.
- Adding paid services, increasing resource sizes, or enabling higher-cost model usage.
- Changing secrets, auth, production database schemas or user data.
- Changing this policy or the agent permission model.

## Agent completion report template

- Task and branch:
- Pull request:
- Summary:
- Tests run and exact results:
- AI quality / latency / cost impact:
- Security and data impact:
- Known limitations:
- Deployment status: not deployed unless the owner explicitly approved and verified it.
- Owner decisions required:
