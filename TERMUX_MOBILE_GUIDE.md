# Aetheris AI Radio — Android / Termux operator guide

This guide is designed for an Android phone. Termux is used for local Git and HTTP checks; GitHub Actions performs the heavier TypeScript, AI-router, Vite and Docker builds in the cloud. A native Fly CLI installation is not required for the normal deployment workflow.

## 1. Check the repository from Termux

```sh
pkg update
pkg install -y git curl nodejs-lts
git clone https://github.com/Chrisjames378/aetheris-ai-radio.git
cd aetheris-ai-radio
git fetch origin
git checkout integration/ai-radio-mainline
git pull --ff-only
node --version
npm --version
git status --short --branch
```

Do not run `npm install -g flyctl`: the npm package attempt shown in the Termux session did not install the native Fly CLI. The CI workflow builds the application remotely.

## 2. Use GitHub Actions from the phone

1. Open the repository in Chrome: https://github.com/Chrisjames378/aetheris-ai-radio
2. Open **Actions** and select **Aetheris AI Radio CI** to inspect validation.
3. Open pull request #7 and review the changes before merging: https://github.com/Chrisjames378/aetheris-ai-radio/pull/7
4. Keep production unchanged until the pull request is reviewed and merged.

## 3. Prepare Fly credentials without putting them in Termux or chat

After the Fly app has been created and its cost reviewed:

1. Open the Fly dashboard and select the `aetheris-ai-radio-stream` app.
2. Create an app-scoped deploy token from the app's **Tokens** area.
3. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret**.
4. Name it exactly `FLY_API_TOKEN` and paste the token value.
5. Never commit the token, put it in a VITE variable, or send it in chat.

The token is stored by GitHub as an Actions secret and is not printed by the workflow.

## 4. Manually deploy from your phone

The workflow is intentionally manual and is available on the default `main` branch after this change is merged:

1. Open **Actions → Deploy Aetheris AI Radio to Fly.io**.
2. Tap **Run workflow** and select branch `main`.
3. Leave the confirmation at **NO - DO NOT DEPLOY** unless you have reviewed the Fly app and approved the ongoing cost.
4. Only when ready, choose **DEPLOY AETHERIS RADIO** and run the workflow.

The workflow refuses to deploy from the integration branch, requires the exact confirmation, checks for `FLY_API_TOKEN`, checks that the Fly app already exists, then deploys the approved `main` branch. It does not create the Fly app or machine automatically.

## 5. Verify the deployed backend

Once a deployment has completed, run:

```sh
bash scripts/verify-radio.sh https://aetheris-ai-radio-stream.fly.dev
```

The script checks health, AI model status, station status and the MP3, Ogg and WAV response types. HTTP checks do not prove audible playback; test all three formats in a media player as well.

## Device safety

- Do not paste Gemini or Fly credentials into screenshots, issue comments, shell history or chat.
- Keep `GEMINI_API_KEY` as a Fly server secret.
- Keep `VITE_RADIO_API_BASE_URL` and `VITE_RADIO_STREAM_BASE_URL` as public URLs only; never put secrets in them.
- A continuously running radio machine may incur ongoing Fly charges. Review the current pricing before approving deployment.
