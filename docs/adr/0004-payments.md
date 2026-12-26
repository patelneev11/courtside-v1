# 0004 — Payments: bookings vs. digital tiers

**Status:** Proposed — founder gate

## Problem

The spec names Stripe for membership and bookings, and Stripe Connect for coach payouts. Paid tiers also unlock digital features such as AI coaching. Apple and Google treat in-app digital access differently from real-world court time, lessons and classes.

## Options

- **Stripe everywhere:** simple reconciliation, but not a compliant default for native digital upgrades.
- **Store billing everywhere:** does not fit physical bookings or coach payouts.
- **Separate payment rails:** store billing for native digital upgrades; Stripe for web subscriptions and in-person services.

## Decision

Use Stripe for courts, in-person lessons, classes and league fees; use Stripe Connect Express for coach onboarding and payouts. Use Stripe Billing for digital tiers sold on the web, including Tour Pro on the Coach Portal. For digital tiers sold in native apps, default to Apple In-App Purchase or Google Play Billing, including mixed tiers that unlock digital features. A US iOS link to web checkout is optional and off by default; enable it only with founder approval and after checking current storefront and cross-platform access rules. See [Apple §§3.1.1–3.1.3](https://developer.apple.com/app-store/review/guidelines/#payments) and the [Google Play payments policy](https://support.google.com/googleplay/android-developer/answer/9858738).

The backend maps provider products to one entitlement catalog. Verify purchases server-side; reconcile signed provider events, restores, renewals, refunds and expirations; and link subscriptions to the Courtside account. Booking fees and payouts remain separate from subscription invoices.

**Founder gate:** Approve the channel plan, launch storefronts, tier catalog/prices, fees, trial terms and live Stripe/Connect and store-account activation before accepting real money. Sandbox work can proceed.
