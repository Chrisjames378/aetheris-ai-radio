# Aetheris AI Radio — PayPal subscription readiness

## Merchant contact

The owner confirmed `aetheris.radio@gmail.com` as the intended PayPal merchant/business contact email for Aetheris AI Radio subscription payments.

Set `PAYPAL_BUSINESS_EMAIL` to that address only in the private server/deployment environment after confirming that the connected PayPal merchant account owns or has verified it. The address is intentionally not hard-coded into this public example file or client bundle.

This configuration value does not change a PayPal account's primary login email. That change, if required, must be completed in PayPal account settings and verified there.

## Environment variables

| Variable | Purpose | Handling |
| --- | --- | --- |
| `PAYPAL_BUSINESS_EMAIL` | Merchant contact/notification email | Private deployment setting |
| `PAYPAL_ENV` | API environment; keep `sandbox` during development | Non-secret server setting |
| `PAYPAL_CLIENT_ID` | PayPal REST app client ID | Server environment; never expose in a Vite client variable |
| `PAYPAL_CLIENT_SECRET` | PayPal REST app secret | Secret manager only |
| `PAYPAL_WEBHOOK_ID` | Webhook ID used for signature verification | Server environment |
| `PAYPAL_PRODUCT_ID` | PayPal subscription product identifier | Server environment |
| `PAYPAL_PLAN_ID` | Active PayPal billing plan identifier | Server environment |

Never paste credentials into chat, commit them to Git, or prefix secrets with `VITE_`.

## Implementation and release gates

1. Confirm the merchant email in the PayPal account itself.
2. Create or identify the PayPal product and active recurring plan. Pricing, billing interval, currency, tax treatment and cancellation terms must be explicitly decided before plan creation; do not infer them from the merchant email.
3. Implement server-side OAuth token handling and subscription creation against an active plan.
4. Verify the subscription status server-side before granting paid access. A browser approval callback alone is not proof of payment.
5. Verify webhook signatures and handle activation, successful renewal, failed payment, cancellation and suspension idempotently.
6. Test the complete lifecycle in sandbox, including duplicate/out-of-order events, failed renewals, cancellation and entitlement revocation.
7. Keep live billing disabled until credentials, plan, webhook, terms, customer support path and tests are verified and the owner explicitly approves activation.

## Current verified state — 23 December 2026

- Merchant contact email confirmed by owner: `aetheris.radio@gmail.com`.
- Connected PayPal payment-link listing returned zero existing links.
- No active subscription plan, product, webhook registration, credentials or merchant-account profile change was verified in this session.
- No live billing, production secrets, deployment or paid service was changed.
- This commit establishes configuration/documentation only; it does not yet implement subscription checkout or entitlement enforcement.
