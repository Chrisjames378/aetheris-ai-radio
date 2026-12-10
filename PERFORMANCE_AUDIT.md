# Aetheris AI Radio performance audit

**Audit date:** 11 December 2026  
**Project:** Aetheris AI Radio  
**Build:** Vite production build from branch `manus/phase1-vercel`  
**Tool:** Lighthouse 13.8.0, headless Chromium, four standard categories

## Result

The production application build is healthy. The built bundle scored 100 in Performance, Accessibility, Best Practices, and SEO in a local production-serving audit. The measured production transfer was 126 KiB, with 50 ms of total blocking time and 1.9 seconds to interactive.

The Manus Preview audit remains distorted by the host editing runtime. It injects Vite's development client after the app HTML loads and attempts a WebSocket connection on port 24678. That adds approximately 8.4 MiB of development assets and produces the remaining WebSocket console errors. The production build contains no Vite client and has no WebSocket error.

## Measured scores

| Environment | Performance | Accessibility | Best Practices | SEO | Transfer | TBT | TTI |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Earlier Preview audit | 65 | 80 | 77 | 91 | 8.4 MiB | 2,370 ms | 44.1 s |
| Current Manus Preview | 62 | 80 | 77 | 91 | 8.4 MiB | 2,370 ms | 44.0 s |
| Current production build | 100 | 100 | 100 | 100 | 126 KiB | 50 ms | 1.9 s |

Preview FCP and LCP were 0.8 seconds. Production-build FCP and LCP were 1.5 seconds. Production Speed Index was 1.5 seconds and CLS was 0.015.

The current production output is approximately 249.4 KB of JavaScript and 21.4 KB of CSS before transfer compression. Lighthouse measured 77.9 KB for the JavaScript transfer and 5.8 KB for the CSS transfer.

## Preview-only findings

The current Preview console contains three related entries:

- Vite failed to connect to the WebSocket.
- The WebSocket connection to the Preview host's port 24678 was closed.
- The exception originated in `/@vite/client`, loaded by the Manus web development runtime.

The application already disables Vite HMR in middleware mode and removes the Vite client from the HTML transform. The host Preview runtime injects its own editing client after that transform. The production Vercel build does not include the Manus runtime, Vite client, or development WebSocket.

The Preview root document, stylesheet, robots file, and favicon all returned HTTP 200. The database-backed `/api/health` endpoint returned HTTP 200, but its response took about 0.98 seconds because it performs a live MySQL check.

## Fixes applied

- Added accessible names to icon-only settings, menu, close, like, and play controls.
- Added accessible labels to volume, studio, tempo, and all visible range inputs.
- Changed the spectrum visualizer to use a valid `role="img"` and hid its decorative bars from assistive technology.
- Added `aria-pressed` to the station like control.
- Added matching `label` and `id` pairs to station-forge form controls.
- Added `public/robots.txt`.
- Added a branded `public/favicon.svg` and linked it from `index.html`.
- Rebuilt the production output and verified that type checking and whitespace checks pass.

The final Preview Lighthouse audit reports 100 for Accessibility and 100 for SEO. The named Lighthouse checks for `button-name`, `label`, `aria-prohibited-attr`, and `robots-txt` all pass.

## Deployment interpretation

The Vercel deployment check for commit `11394fe` reported a completed deployment, but the Vercel Preview is protected by Vercel Authentication. An unauthenticated browser audit of that URL was therefore not possible. The production-build audit above verifies the exact built frontend assets, while the Manus Preview audit verifies the managed app runtime and API surface.

Before public launch, run one authenticated Lighthouse pass against the Vercel Preview or production domain. Confirm the production environment has the required database, OAuth, and verified email-sender variables. Keep the current static asset build and avoid serving the Vite development server in production.

## Sources

- Vercel, “Using Express with Vercel”: https://vercel.com/docs/frameworks/backend/express
- Lighthouse documentation: https://developer.chrome.com/docs/lighthouse/overview
