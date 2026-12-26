# Courtside database

Migration 0001 creates the `app` schema on PostgreSQL (including local Supabase).
Migration 0002 adds venues, slot holds and bookings, coaching, verified reviews, payments,
refunds, memberships and the virtual bag.
Run these commands from `packages/db` against a disposable sandbox database only.
The connection applying the migration needs permission to create roles and schema objects;
fixture loading needs a local administrative role that can bypass forced RLS.

```sh
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0001_core_schema.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0002_book_and_profile.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f seeds/0001_pilot_city_seed.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f seeds/0002_pilot_city_book_seed.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0002_book_and_profile.down.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0001_core_schema.down.sql
```

`npm test` uses and removes a disposable Docker `postgres:16-alpine` instance by default.
Set `DATABASE_URL` to test a **fresh, disposable local database** using `psql` instead.
The test applies both migrations, loads the northwest Chicago suburbs fixtures twice, asserts
RLS, rolls back in reverse order and reapplies both migrations. The external database is left
with unseeded `app` tables. Rolling back both migrations removes the schema and its grants,
leaving the cluster-wide group roles in place.

## Backend handoff

Use a server-side Auth.js adapter mapped to these schema-qualified tables and snake_case
columns; this isn't the stock PostgreSQL adapter's SQL layout.

| Table | Auth.js mapping |
| --- | --- |
| `app.users` | `id` (UUID), `name`, `email` (unique ignoring case; look up with `lower(email) = lower($1)`), `email_verified` (`emailVerified`), `image`; `password_hash` is server-only |
| `app.accounts` | `id`, `user_id` (`userId`), `type`, `provider`, `provider_account_id` (`providerAccountId`), `refresh_token`, `access_token`, `expires_at` (epoch seconds), `token_type`, `scope`, `id_token`, `session_state` |
| `app.sessions` | `id`, `session_token` (`sessionToken`), `user_id` (`userId`), `expires` |
| `app.verification_tokens` | `identifier`, `token`, `expires`; consume by `(identifier, token)` |
| `app.user_roles` | `user_id`, `role`, `granted_at`; provision the authorized `player` or `coach` role before profile creation |

Use dedicated server-side connections with separate credentials: an Auth.js connection
assuming `courtside_auth` for adapter queries (including user creation, session lookup and
renewal, and token consumption before identity is known), and a request connection assuming
`courtside_app` for user-scoped queries. The migration creates NOLOGIN roles with scoped
grants; it does not provision credentials or grant these roles to a web client. Do not
give the request connection access to the Auth.js role. Only authorized backend workflows
should assume `courtside_service` to update ratings, confidence, tiers and Stripe Connect IDs,
or manage role grants. This role does not have access to Auth.js credentials.

For request queries, derive the user UUID from a verified Auth.js session and bind it with
`SELECT set_config('app.current_user_id', $1, true)` inside the same database transaction
as the queries. The transaction-local setting avoids leaking identity across pooled
connections. The helper falls back to the trusted `request.jwt.claim.sub` setting when
the app identity is empty. RLS does not authenticate a caller who can set their own SQL
session state; do not expose these connections directly to clients.

Under `courtside_app`, player and coach profile tables are owner-only. Coaches can read
their own ZIP and tier, but not their Stripe Connect ID. Signed-in users can browse
published profiles through `app.coach_directory`, which excludes all three fields and
only lists adults who currently hold the coach role.
Minors can save draft coach profiles but cannot publish them. The request role can read
non-secret metadata and unlink its own OAuth accounts or revoke its own sessions. Use
explicit column lists for coach, user, OAuth account and session reads. Only the Auth.js
role can read OAuth and session tokens and create or update OAuth accounts and sessions.
The request role cannot delete profiles; they are removed when the server deletes the
associated user account.

For Book & Profile queries, use explicit columns: signed-in users discover active public venues,
open slots, published public classes and approved public reviews. Holds, booking details, lesson
notes, class membership, billing records and virtual bag items are limited to their owners or
participants. Reviews never expose player or lesson/class IDs to the request role. No health data,
precise player home location or card data belongs in these tables. The Auth.js role has no direct
Phase 2 table access.

The request role can submit pending bookings, lesson requests and public class enrollment
requests, but cannot confirm a booking or change fees, entitlements, payments or payouts.
Use `courtside_service` for provider inventory, Stripe updates and refunds, class-code verification,
invite-only enrollment and review moderation. To create, release or convert a hold, lock the
availability row, check for any live booking, and update both the slot status and hold in the
same transaction. On conversion, link the booking to the hold. Expiry workers must release
expired inventory, and the billing workflow must reconcile the total refunded against the payment.
The service role can access provider and Stripe IDs, but not the player's virtual bag.

Players can submit verified review drafts after completing a lesson or an enrolled public class.
The service checks attendance for invite-only classes, moderates comments and approves publication;
players can edit drafts but cannot edit a published review until it is unpublished.
