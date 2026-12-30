# Courtside Terms of Service

`termsVersion: 2026-12-v1`

Founder-approval draft · This is the proposed authoritative version for the published Terms and [Privacy Policy](privacy-policy.md), not an active version until approved and published.

## Using Courtside

These Terms govern use of Courtside. By accepting them, you agree to use Courtside lawfully and follow its booking and safety rules. You must be at least 13 to register and at least 18 to register as a coach. If you are under 18, you may only use age-eligible player features and must have any parent or guardian permission required by law. See the Privacy Policy for teen defaults. Use accurate information, protect your credentials, and report suspected unauthorized access.

## Bookings, fees and payments

Check the price, fees, provider terms and cancellation or refund conditions shown before you confirm a purchase. Availability is not a booking confirmation. For an external booking, the other provider handles checkout and applicable payment or cancellation terms. If you choose a paid subscription, the price, billing interval, any trial, renewal terms and cancellation instructions are shown when you subscribe.

## Content, safety and enforcement

Only submit content you have the right to share, including permission from people identifiable in a clip. You retain your rights in your content and allow Courtside to process and display it as needed to provide the features you use, subject to your choices and the Privacy Policy. Do not harass others, evade blocks or limits, falsify scores, scrape private information, impersonate anyone, misuse payments, or interfere with the service. We may review reports and disputes, remove harmful content, or limit or suspend access for safety, fraud or violations of these Terms. You may contact Courtside to ask for a review.

Coaching and AI feedback are for tennis training, may be incomplete or wrong, and are not medical advice. Do not rely on them to diagnose or treat an injury. Seek a qualified health professional if you have a health or injury concern. Nothing in these Terms limits rights that cannot lawfully be waived.

## Updates and contact

We will post updated Terms with their version and seek renewed acceptance when required. For questions about these Terms, use [FOUNDER APPROVAL REQUIRED: customer support contact]. Confirm the legal operator and effective date before publication, and have the founder approve the final legal terms for the launch markets.

## Launch preconditions (internal; do not publish)

- Publish the approved Terms and Privacy Policy together under `2026-12-v1`. Set `GOOGLE_OAUTH_TERMS_VERSION=2026-12-v1` per [PR #81](https://github.com/patelneev11/courtside-v1/pull/81). The client sends `acceptedTerms: true` and this exact `termsVersion` under the [PR #82 OpenAPI contract](https://github.com/patelneev11/courtside-v1/pull/82); reject missing or stale versions.
- Apply [PR #84](https://github.com/patelneev11/courtside-v1/pull/84)'s `0007_google_oauth` migration before enabling Google registration or sign-in on PostgreSQL. Outside sandbox/test mode, PR #81 fails closed if the required migration columns are missing. Verify that registration records `terms_version` and `accepted_terms_at` before issuing a session.
- Auth owner follow-up and password-signup launch blocker: enforce the same versioned acceptance, persistence and rejection of missing or stale versions on password signup. This draft does not change signup behavior.
