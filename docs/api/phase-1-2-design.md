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
- Require a valid, non-future `dateOfBirth`; reject missing or invalid dates with
  `VALIDATION_ERROR`. The server calculates age in calendar years as of the current
  UTC date and sets `app.users.is_minor` for ages under 18; never use the SQL default
  as proof of eligibility. Reject under-13 signup before creating records or
  sending mail (`AGE_INELIGIBLE`); no parental-consent workflow or override is in this
  phase. Ages 13–17 may sign up only as players (`ROLE_INELIGIBLE` for coach).
  Do not persist or log the submitted birth date or return it in responses.
  `isMinor` is read-only and account-private; no public age or participation data.
- Before enabling age-gated routes, require a follow-up `packages/db` migration
  adding nullable, server-only `app.users.age_screened_at timestamptz` with no
  default. At signup, `courtside_auth` writes it atomically with `is_minor`, the
  user and the role. Leave pre-screening rows null; do not backfill from
  `is_minor = false`. Only an authorized server-side recheck may set the
  marker and recompute `is_minor` together via narrowly scoped server privileges
  (`courtside_auth` / `courtside_service`). Never log or serialize the marker or
  accept it from clients. A screened adult has
  `age_screened_at IS NOT NULL AND NOT is_minor`.
- Signup passwords are 12–128 characters; login accepts 1–128 for credential
  verification. Any future password reset must enforce the signup bounds.
- Login verifies the credentials server-side and establishes an Auth.js-backed
  session. The API owns the cookie and bearer transport; it does not expose
  the adapter or rely on stock Auth.js Credentials sign-in for database sessions.
  Web uses a Secure, HttpOnly session cookie; Expo stores its opaque bearer
  credential in OS-backed secure storage.
  Both transports check session expiry and revocation. Logout revokes the active
  session and clears its cookie when applicable. Credential-bearing and private
  responses carry `Cache-Control: no-store`.
- Before cookie login, fetch `GET /auth/csrf` with browser credentials enabled.
  It issues a short-lived pre-session token in JSON and a matching signed,
  host-only HttpOnly cookie. Send the JSON token as `X-CSRF-Token` with cookie login.
  The API checks the cookie's integrity and expiration and matches the header
  before accepting credentials; clear the bootstrap cookie on successful login.
  On login, issue a new token bound to the authenticated session; clients can
  retrieve that token again from `GET /auth/session` and send it on every
  cookie-authenticated mutation. Revoke it with the session.
- For cookie login and every cookie-authenticated mutation, require an exact
  allowlisted browser `Origin` (scheme, host and port) and the applicable token.
  Missing, null or mismatched Origin, or missing/invalid token, returns
  `403 CSRF_INVALID` before side effects; role denial uses `403 FORBIDDEN`.
  Serve the bootstrap/session token only to the web app (no wildcard or untrusted
  credentialed CORS). Bearer login never sets or depends on the web cookie;
  bearer-authenticated mutations do not require the token. When an Authorization
  bearer credential is supplied, validate it without falling back to a cookie.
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
| `app.coach_profiles` (server) | `subscriptionTier` → `subscription_tier` is readable by `courtside_app`. Optional owner-only `stripeConnectAccountId` → `stripe_connect_account_id` is not. Neither is client-writable; use narrow `courtside_service` grants for server-managed tier and Connect reads/writes, not broader request-role grants. |
| Both profile tables | `userId` → `user_id`, `createdAt` → `created_at`, `updatedAt` → `updated_at` are server-owned. |
| `app.accounts`, `app.sessions`, `app.verification_tokens` | Server-only Auth.js adapter records for provider linkage, sessions and verification. `expiresAt` projects the active session's `expires`. The bearer login issues a credential; it does not serialize the session row. |

## Phase 2 — Profile and Membership

- `PATCH /me` leaves omitted fields unchanged. Profile `PUT` sets up or replaces
  the editable fields with the account's corresponding role; it never overwrites
  server-owned fields. Omitted fields reset to unset or their documented default.
- Label UTR/NTRP as self-reported, distinct from the server-owned Courtside rating.
  Validate UTR 1–16.5 and NTRP 1–7 (or null) and their declared precision before SQL.
  On initial setup, the API can seed Elo from a confirmed 3.0/3.5/4.0/4.5 band
  (1300/1400/1500/1600, default 1500). Seed in the same transaction as setup
  using `courtside_service` for the server-owned update; PR #4 does not grant rating writes to
  `courtside_app`. Later edits cannot reseed; the Phase 3 rating system owns progression.
- Coach profiles default to private. Require screened-adult evidence for
  `isPublic: true` in the API and the database publication policies. With
  missing evidence, keep the profile draft-only and return `403 AGE_INELIGIBLE`;
  for screened minors, return `403 MINOR_COACH_PUBLICATION_FORBIDDEN`.
  Update `app.coach_directory` to require the same evidence even for rows
  published before screening. Read the view as `courtside_app`, not through
  owner profile queries or Auth.js adapter privileges. The view excludes ZIP
  codes, subscription tiers and Stripe Connect IDs. Private, ineligible and missing
  coaches return `COACH_NOT_FOUND` for detail and availability.
- Coach and club discovery APIs require a session; anonymous public pages need
  an approved public-read boundary. Optional manual city/state filters and
  unfiltered discovery work without GPS, including when permission is denied.
  Do not infer physical location; Player Card ZIP and radius remain owner-only.
- Membership shows the current tier, billing source, trial end and granted access.
  Use Stripe Billing for web digital subscriptions and Apple IAP or Google Play
  Billing for native digital subscriptions, including mixed tiers. Do not default
  native users into a web checkout. The API maps verified purchases, restores,
  renewals, refunds and expirations to one account-linked entitlement catalog.
  The entitlement read is not proof of purchase. AI, SMS and wearable features
  and quotas are out of scope for Phase 2.
- Validate account image and configured external booking URLs server-side:
  parse the URL and require the `https://` scheme for every non-null value.

## Phase 2 — Book and physical payments

- List clubs and live integrated availability; render times in the club's IANA
  time zone. Pass opaque `slotRef` unchanged with `clubId`. Availability is not
  a reservation or a guaranteed price. For `external_link` clubs, send the user
  to the external URL; Courtside takes no payment and issues no confirmation.
  Use bounded timeouts and backoff for safe reads, then return
  `503 BOOKING_PROVIDER_UNAVAILABLE` on integrated outage. An approved external
  link is only a separate user choice when no integrated write is in doubt;
  never silently deep-link after an ambiguous hold or booking write.
- Select a court slot, a published coach's bookable window, or a class. Coach
  availability projects openings only, never student appointments or private
  locations. Pass the selected timestamps and, optionally, its opaque slot reference.
- Enforce age eligibility before reserving or charging. A 1-on-1 lesson
  requires screened-adult evidence for the player and an eligible published
  coach. For a player without screening evidence, return `403 AGE_INELIGIBLE`;
  for a screened minor, return `403 MINOR_BOOKING_RESTRICTED`.
  Both class entry points enforce server-owned class age eligibility; deny
  unknown age with `403 AGE_INELIGIBLE` and minor eligibility failures with
  `403 MINOR_BOOKING_RESTRICTED`.
  A class code is an invitation, not a bypass of admission or payment. Rate-limit
  code attempts per account and IP; on exhaustion return `429 RATE_LIMITED` with
  `Retry-After` in seconds. Generate codes uniformly with at least 48 bits of
  entropy (e.g. nine random case-sensitive alphanumeric characters).
- For priority-only slot or class windows, return `403 ENTITLEMENT_REQUIRED` when
  the caller lacks access, distinct from `403 FORBIDDEN` for role denial and
  `409 BOOKING_UNAVAILABLE` for capacity. Player booking fee basis is Qualis 8%,
  Masters 1–2%, Grand Slam 0%; coach commission uses
  `app.coach_profiles.subscription_tier`. Calculate server-side, separate from
  Stripe fees, and keep launch pricing subject to founder approval.
- Server-only club adapters declare hold, cancellation and webhook capabilities.
  Use a hold where supported and reconcile ambiguous provider writes before
  retrying. Confirm only after resource confirmation and required payment.
  On the authoritative transition to `confirmed`, atomically enqueue both push
  (OneSignal) and email (Resend) confirmation deliveries in a durable outbox.
  Use a unique `(booking_id, channel)` key and deduplicate dispatch retries per
  channel so webhook or provider replays cannot send either confirmation twice.
  If push is unavailable because there is no registered token or the player
  opted out, record push as skipped and still deliver email. Delivery failures
  or skips never fail or roll back the confirmed booking.
- Scope `Idempotency-Key` to the authenticated caller and operation, including
  the booking ID on cancellation. Store the request fingerprint and outcome
  durably for at least 24 hours after completion. The same request replays
  its outcome; a changed request returns `409 IDEMPOTENCY_CONFLICT`, and a
  matching request still in flight returns `409 IDEMPOTENCY_IN_PROGRESS`.
  On a lost response, read `GET /bookings/{bookingId}` if the ID is known;
  otherwise retry the original request with the same key to recover it, not a new key.
- Reserve inventory and the payment work item atomically using database
  uniqueness/exclusion constraints and row locks. Enforce one active court or
  overlapping coach reservation and one active enrollment per player/class;
  lock the class capacity row to prevent overselling. Listed-class creation
  and code join share those constraints and the same reservation/payment path.
  Even with distinct keys, reject duplicates with `409 BOOKING_CONFLICT` or
  return the existing owned booking without another seat or charge. Key Stripe
  operations to the persisted booking transition; lock and guard cancellation
  transitions so different keys cannot repeat a cancellation or refund.
- Use Stripe for physical court, lesson and class payments; Stripe Connect Express
  handles coach onboarding and payouts. The Stripe SDK can report a declined or
  expired card immediately; after disconnect, re-read the booking for its
  authoritative `paymentState`, `failureReason`, and `retryable` flag.
  With a live reservation and an open intent, a pending, retryable booking with
  `requires_action` uses its returned payment action to retry the same intent
  with a replacement card. `processing` means wait and poll, not pay again.
  After a terminal retryable failure, intentionally start a fresh booking with
  a fresh key only after reconciliation has resolved the prior hold and payment.
  Cancel the intent or refund captured funds if the provider rejects the booking;
  release the hold when payment fails terminally. The Stripe webhook verifies
  `Stripe-Signature` on the raw body and durably deduplicates event IDs before
  applying changes. Do not log credentials or Stripe client secrets.
- Use fake club adapters, seed users and Stripe test mode. Founder approval still
  gates live club integrations, pricing, fees, storefronts and live payment credentials.

## Persistence and scope gates

- PR #4 does not create booking storage. Before implementation can accept
  bookings, add a follow-up `packages/db` migration with forced RLS for
  `clubs`, `classes`, `class_enrollments`, `bookings`, `payment_events`, and
  `idempotency_keys`. Deny by default: project approved clubs and discoverable
  classes to authenticated users; only discoverable classes may be booked by ID.
  Invite-only classes require a valid code, are absent from list results, and
  never expose rosters to players. Use server-only paths for payment events and
  idempotency records; booking reads and cancellation are owner-only, with the
  same `404 BOOKING_NOT_FOUND` for another owner's booking as for a missing one.
- Split payments, tournaments, Virtual Tennis Bag, and membership, provider
  account or saved payment-method mutations are outside this contract.
