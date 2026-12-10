# Aetheris AI Radio / Phase 1

- [x] Enable real Manus OAuth sign-in with protected application sessions using the managed `webdev_app_session` cookie contract, signed OAuth state, and same-origin/allowlisted callback handling.
- [x] Persist authenticated user profiles and custom saved stations in the managed MySQL database with owner-scoped access.
- [x] Replace the FormSubmit contact relay with server-side email delivery using the protected `RESEND_API_KEY` project secret, server validation, a honeypot, and per-IP rate limiting.
- [ ] Configure and verify an accepted production sender for Resend (`EMAIL_FROM` on a verified domain) or provide SMTP credentials; the key is present, but a provider probe returned HTTP 400 before a real message was sent.
- [x] Register the production Dockerfile and `/api/health` deployment contract.
- [x] Upgrade the UI with live backend health state, working Space/1–4 keyboard shortcuts, saved-station persistence feedback, and responsive account/contact controls.
