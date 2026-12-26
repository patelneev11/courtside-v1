# Phase 1 and 2 API design

[OpenAPI 3.1 contract](openapi.yaml) · [Architecture](../architecture.md) ·
[Foundation ADRs](../adr/README.md) · [Product spec](../spec/courtside.md) ·
[Core schema (PR #4)](https://github.com/patelneev11/courtside-v1/pull/4)

## Shared contract

- `services/api` owns validation, authorization, booking rules and entitlements.
  Next.js and Expo consume the same generated TypeScript client, not server code or database tables.
- Routes are REST/JSON under `/api/v1`. Evolve v1 additively so already released
  mobile clients keep working. Clients branch on `error.code`, not `error.message`;
  `error.requestId` correlates a report with server logs. Error details must not contain secrets.
- List responses are `{ items, nextCursor }`. Use a stable ordering with a unique
  tie-breaker. Cursors are opaque and bound to their filters and time window.
  An empty list is `200` with `items: []` and `nextCursor: null`.

## Phase 1 — Auth.js and Account

- Signup takes one player or coach role, never admin. The restricted Auth.js
  database role writes the user and role together; account edits cannot change roles.
- Login verifies the credentials server-side and establishes an Auth.js-backed
  session. The API owns the cookie and bearer transport; it does not expose
  the adapter or rely on stock Auth.js Credentials sign-in for database sessions.
  Web uses a Secure, HttpOnly cookie and CSRF protection for cookie-authenticated
  mutations; Expo stores its opaque bearer credential in OS-backed secure storage.
  Both transports check session expiry and revocation. Logout revokes the active
  session and clears its cookie when applicable. Do not cache login or private responses.
- Verification requests return the same acceptance response for eligible,
  unknown and already verified emails. Confirm consumes an expiring one-time token
  and stores the verification timestamp without signing the caller in.
- Derive identity from the resolved session and set the DB identity for the
  RLS-bound transaction. Never accept an owner ID from a private write body.

## API ↔ database mapping

The API uses camelCase keys; enum values are the DB literals, not recased.
Nullable columns remain nullable in JSON; monetary amounts are integer minor units.

| Source | API fields and access |
| --- | --- |
| `app.users` | `name`, `image` are editable. `id`, `email`, `emailVerified` → `email_verified`, `isMinor` → `is_minor`, `createdAt` → `created_at`, `updatedAt` → `updated_at` are not editable. `password_hash` is never returned. |
| `app.user_roles` | `roles[]` projects `role` rows for the authenticated `user_id`; signup accepts only `player` or `coach`. `granted_at` is internal. |
| `app.player_profiles` | `displayName` → `display_name`, `selfReportedUtr` → `self_reported_utr`, `selfReportedNtrp` → `self_reported_ntrp`, `dominantHand` → `dominant_hand`, `backhandStyle` → `backhand_style`, `preferredSurface` → `preferred_surface`, `homeCity` → `home_city`, `homeState` → `home_state`, `homeZip` → `home_zip`, `homeRadiusMiles` → `home_radius_miles` are editable. |
| `app.player_profiles` (server) | `courtsideRating` → `courtside_rating`, `ratingConfidence` → `rating_confidence`, `subscriptionTier` → `subscription_tier` are server-owned. `provisionalSkillBand` is a setup input, not a column. |
| `app.coach_profiles` | `displayName` → `display_name`, `bio`, `certifications`, `playingBackground` → `playing_background`, `hourlyRateCents` → `hourly_rate_cents`, `homeCity` → `home_city`, `homeState` → `home_state`, `isPublic` → `is_public` are editable. |
| `app.coach_profiles` (server) | `subscriptionTier` → `subscription_tier`; optional owner-only `stripeConnectAccountId` → `stripe_connect_account_id`. Neither is writable; PR #4 does not grant the app role reads of these coach columns. Resolve membership through the entitlement service; omit the Connect ID unless an authorized source supplies it. |
| Both profile tables | `userId` → `user_id`, `createdAt` → `created_at`, `updatedAt` → `updated_at` are server-owned. |
| `app.accounts`, `app.sessions`, `app.verification_tokens` | Server-only Auth.js adapter records for provider linkage, sessions and verification. `expiresAt` projects the active session's `expires`. The bearer login issues a credential; it does not serialize the session row. |

## Phase 2 — Profile and Membership

- `PATCH /me` leaves omitted fields unchanged. Profile `PUT` sets up or replaces
  the editable fields with the account's corresponding role; it never overwrites
  server-owned fields. Omitted fields reset to unset or their documented default.
- Label UTR/NTRP as self-reported, distinct from the server-owned Courtside rating.
  On initial setup, the API can seed Elo from a confirmed 3.0/3.5/4.0/4.5 band
  (1300/1400/1500/1600, default 1500). Seed in the same transaction as setup
  through an authorized server path; PR #4 does not grant rating writes to
  `courtside_app`. Later edits cannot reseed; the Phase 3 rating system owns progression.
- The coach directory projects only published profiles, without ZIP codes,
  subscription tiers, or Stripe Connect IDs. PR #4 requires an authenticated
  reader even for published rows; anonymous public pages would need an approved
  public-read boundary. Private and unknown coach profiles both return `COACH_NOT_FOUND`.
- Membership shows the current tier, billing source, trial end and granted access.
  Use Stripe Billing for web digital subscriptions and Apple IAP or Google Play
  Billing for native digital subscriptions, including mixed tiers. Do not default
  native users into a web checkout. The API maps verified purchases, restores,
  renewals, refunds and expirations to one account-linked entitlement catalog.
  Purchases, saved payment methods and provider account management are not
  mutations in this contract; the entitlement read is not proof of purchase.

## Phase 2 — Book and physical payments

- List clubs and live integrated availability; render times in the club's IANA
  time zone. Pass opaque `slotRef` unchanged with `clubId`. Availability is not
  a reservation or a guaranteed price. For `external_link` clubs, send the user
  to the external URL; Courtside takes no payment and issues no confirmation.
- A booking selects a court slot, a lesson time with a published coach, or a
  class. Joining by class code goes through the same capacity and payment checks
  and returns the booking, not roster access or a second charge.
- Server-only club adapters declare hold, cancellation and webhook capabilities.
  Use a hold where supported and reconcile ambiguous provider writes before
  retrying. The API computes the price and any fees; confirm only after resource
  confirmation and required payment. Clients use the returned status, re-reading
  pending bookings for the authoritative result.
- Scope `Idempotency-Key` to the authenticated caller and operation, including
  the booking ID on cancellation. Store the request fingerprint and outcome
  durably. A retry of the same request replays the outcome; a different request
  with the same key returns `IDEMPOTENCY_CONFLICT`. Concurrent retries must not
  double-book, double-charge or double-refund.
- Use Stripe for physical court, lesson and class payments; Stripe Connect Express
  handles coach onboarding and payouts. Use the Stripe SDK to complete any
  returned payment action. The webhook verifies `Stripe-Signature` against the
  raw body and durably deduplicates event IDs before applying state changes.
  Do not log credentials or Stripe client secrets.
- Use fake club adapters, seed users and Stripe test mode. Founder approval still
  gates live club integrations, pricing, fees, storefronts and live payment credentials.
