# 0004 — Payments: bookings vs. digital tiers

**Status:** Proposed — founder gate

## Problem

The spec names Stripe for membership and bookings, and Stripe Connect for coach payouts. Paid tiers also unlock digital features such as AI coaching. Apple and Google treat in-app digital access differently from real-world court time, lessons and classes.

## Options

- **Stripe everywhere:** simple reconciliation, but not a compliant default for native digital upgrades.
- **Store billing everywhere:** does not fit physical bookings or coach payouts.
- **Separate payment rails:** store billing for native digital upgrades; Stripe for web subscriptions and in-person services.

## Decision

Use Stripe for court, in-person lesson and class bookings; use Stripe Connect for coach onboarding and payouts. Use Stripe Billing for digital tiers sold on the web. For digital tiers offered for purchase inside native apps, default to Apple In-App Purchase or Google Play Billing, including mixed tiers that unlock digital features. A web-only Coach Portal uses Stripe Billing for Tour Pro. Do not add native Stripe checkout or web steering for digital tiers by default; review storefront-specific exceptions and cross-platform access rules before enabling them. See [Apple §§3.1.1–3.1.3](https://developer.apple.com/app-store/review/guidelines/#payments) and the [Google Play payments policy](https://support.google.com/googleplay/android-developer/answer/9858738).

The backend maps provider products to one entitlement catalog. Verify purchases server-side; reconcile signed provider events, restores, renewals, refunds and expirations; and link subscriptions to the Courtside account. Booking fees and payouts remain separate from subscription invoices.

**Founder gate:** Approve the channel plan, launch storefronts, tier catalog/prices, fees, trial terms and live Stripe/Connect and store-account activation before accepting real money. Sandbox work can proceed.
