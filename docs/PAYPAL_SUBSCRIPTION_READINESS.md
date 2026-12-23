# Aetheris AI Radio — PayPal subscription readiness

## Merchant contact

The owner confirmed `aetheris.radio@gmail.com` as the intended PayPal merchant/business contact email for Aetheris AI Radio subscription payments.

Set `PAYPAL_BUSINESS_EMAIL` to that address only in the private server/deployment environment after confirming that the connected PayPal merchant account owns or has verified it. The address is intentionally not hard-coded into this public example file or client bundle.

This configuration value does not change a PayPal account's primary login email. That change, if required, must be completed in PayPal account settings and verified there.

## Requested subscription choices

The owner requested five customer-selectable billing frequencies. PayPal's Subscriptions API supports each:

| Customer-facing option | PayPal frequency | Interval count | Meaning |
| --- | --- | ---: | --- |
| Daily | `DAY` | 1 | Charge every day |
| Weekly | `WEEK` | 1 | Charge every week |
| Monthly | `MONTH` | 1 | Charge every month |
| Every 6 months | `MONTH` | 6 | Charge once every six months |
| Yearly | `YEAR` | 1 | Charge every year |

Implement these as five distinct plans under one Aetheris AI Radio subscription product. The six-month option uses `interval_unit: "MONTH"` and `interval_count: 6`; it is not a special unsupported unit.

**Default lifecycle proposal:** each plan renews at its selected interval until the customer cancels, using an infinite regular billing cycle (`total_cycles: 0`). This means the six-month plan charges every six months; it does not automatically terminate after one six-month period. If a fixed end date or fixed number of charges is wanted instead, define that explicitly before plan creation.

Pricing has not been supplied. Do not create or activate plans with guessed prices. Decide one price per frequency and one settlement currency before creating PayPal plans. PayPal requires a single currency per subscription plan; additional currencies require separate plans.

## Environment variables

| Variable | Purpose | Handling |
| --- | --- | --- |
| `PAYPAL_BUSINESS_EMAIL` | Merchant contact/notification email | Private deployment setting |
| `PAYPAL_ENV` | API environment; keep `sandbox` during development | Non-secret server setting |
| `PAYPAL_CLIENT_ID` | PayPal REST app client ID | Server environment; never expose in a Vite client variable |
| `PAYPAL_CLIENT_SECRET` | PayPal REST app secret | Secret manager only |
| `PAYPAL_WEBHOOK_ID` | Webhook ID used for signature verification | Server environment |
| `PAYPAL_PRODUCT_ID` | PayPal subscription product identifier | Server environment |
| `PAYPAL_PLAN_ID` | Active PayPal billing plan identifier (legacy/single-plan deployments) | Server environment |
| `PAYPAL_PLAN_DAILY` | Daily plan ID | Server environment |
| `PAYPAL_PLAN_WEEKLY` | Weekly plan ID | Server environment |
| `PAYPAL_PLAN_MONTHLY` | Monthly plan ID | Server environment |
| `PAYPAL_PLAN_SIX_MONTHS` | Six-month plan ID | Server environment |
| `PAYPAL_PLAN_YEARLY` | Yearly plan ID | Server environment |

Never paste credentials into chat, commit them to Git, or prefix secrets with `VITE_`.

## Implementation and release gates

1. Confirm the merchant email in the PayPal account itself.
2. Confirm the subscription currency, five prices, tax treatment, customer-facing plan descriptions and cancellation/refund terms.
3. Create or identify the PayPal subscription product and five active plans using the frequency table above.
4. Implement server-side OAuth token handling and subscription creation against the selected active plan.
5. Verify subscription status server-side before granting paid access. A browser approval callback alone is not proof of payment.
6. Verify webhook signatures and handle activation, successful renewal, failed payment, cancellation and suspension idempotently.
7. Test the complete lifecycle in sandbox for all five plans, including duplicate/out-of-order events, failed renewals, cancellation and entitlement revocation.
8. Keep live billing disabled until credentials, plans, webhook, terms, customer support path and tests are verified and the owner explicitly approves activation.

## Current verified state — 23 December 2026

- Merchant contact email confirmed by owner: `aetheris.radio@gmail.com`.
- Requested frequencies documented: daily, weekly, monthly, every six months, yearly.
- Connected PayPal payment-link listing returned zero existing links.
- No active subscription plan, product, webhook registration, credentials or merchant-account profile change was verified in this session.
- No prices or currency have been specified; no plans have been created.
- No live billing, production secrets, deployment or paid service was changed.
- This commit updates configuration/documentation only; it does not implement subscription checkout or entitlement enforcement.
