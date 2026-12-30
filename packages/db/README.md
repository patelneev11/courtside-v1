# Courtside database

Migration 0001 creates the `app` schema on PostgreSQL (including local Supabase).
Migration 0002 adds venues, slot holds and bookings, coaching, verified reviews, payments,
refunds, memberships and the virtual bag.
Migration 0003 adds competition (leagues, matches, standings, Gauntlet, partner matching, ratings,
Honor Scores, blocks and reports), activity and social (session logs, feed, follows, challenges,
court leaderboards) and AI Coach (consent, connected apps, clips, jobs, analyses, drills, workouts).
Migration 0004 allows manual session health metrics, separates AI Coach health consent from
activity health consent, adds AI Coach retry and spend accounting, supports abandoned
idempotency reservation recovery, and adds coarse service location reads and enrollment retries.
Migration 0005 stores profile, partner matching and rating history Elo as double precision,
matching the Elo computation without rounding to two decimal places on write.
Migration 0007 persists Google registration terms acceptance and records which OAuth account
issued a session (ADR 0013). Neither field is backfilled for existing records.
Run these commands from `packages/db` against a disposable sandbox database only.
The connection applying the migration needs permission to create roles and schema objects
and to install the trusted `btree_gist` extension if it is absent;
fixture loading needs a local administrative role that can bypass forced RLS.

```sh
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0001_core_schema.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0002_book_and_profile.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0003_compete_social_ai.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0004_phase4_5_store_fixes.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0005_widen_elo_columns.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0007_google_oauth.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f seeds/0001_pilot_city_seed.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f seeds/0002_pilot_city_book_seed.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f seeds/0003_pilot_city_compete_social_ai_seed.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "SET app.allow_demo_seed = 'true'" \
  -f seeds/0004_pilot_city_demo_seed.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0007_google_oauth.down.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0005_widen_elo_columns.down.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0004_phase4_5_store_fixes.down.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0003_compete_social_ai.down.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0002_book_and_profile.down.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0001_core_schema.down.sql
```

Seed `0004` is the demo layer for running the app; it needs migrations 0001–0005 and the other
three seeds. It sets the password `courtside-demo-password` on these accounts, so never load it
into a shared or production database. It refuses to load unless the session sets
`app.allow_demo_seed` to `true`, as in the command above, and when `app.users` has any email
outside `@example.test`:

| Email | Role |
| --- | --- |
| `taylor@example.test` | Player (Qualis), not yet consented to AI Coach |
| `morgan@example.test` | Player (Masters), with a finished clip analysis |
| `jordan@example.test` | Coach (Tour Pro), published profile |
| `riley@example.test` | Coach (Starter), private profile |
| `alex@`, `sofia@`, `devon@`, `mei@`, `omar@`, `grace@example.test` | Other players and opponents |
| `sam@`, `priya@example.test` | Coaches with published profiles |

It adds court slots at three clubs, lesson openings with Jordan, Sam and Priya, classes (join codes
`demo-rally`, `demo-footwork`, `demo-invite`, `demo-doubles`, `demo-serve`), bookings, a league open
for enrollment in Schaumburg, a league in play in Arlington Heights, Gauntlet opponents waiting in
both cities, activity, feed posts and an AI Coach analysis.
Court times and lesson openings run from today through the next 13 days (only times still ahead);
re-run the seed to top them up. The API lists these court times only when run locally, with a
loopback `AUTH_URL` and `BOOKING_SANDBOX` unset. Its
`ai_coach_health_data` grant blocks rolling back 0004 (see below) until it is deleted.

`npm test` uses and removes a disposable Docker `postgres:16-alpine` instance by default.
Set `DATABASE_URL` to test a **fresh, disposable local database** using `psql` instead.
The test applies 0001–0003, loads the northwest Chicago suburbs fixtures twice, asserts
RLS before and after applying 0004, checks Elo precision and permissions after applying 0005,
and tests Google registration, unlinking and RLS after applying 0007.
It checks that rolling back 0007, 0005, 0004 and 0003 restores their preceding schemas, rolls back the
rest in reverse order and reapplies the migrations. It then loads all four seeds twice and checks the
demo data. The external database is left with seeded `app` tables.
Rolling back every migration removes the schema and its grants, leaving the cluster-wide group roles in place.

Migration 0005 requires Elo ratings to be between -10000 and 10000 inclusive, rejecting NaN
and infinity. Correct any existing ratings outside this range or set to NaN before applying 0005.
Rolling back 0005 rounds Elo ratings to two decimal places; every allowed rating fits
the original `numeric(7,2)` columns.

Before rolling back 0004, handle any `manual` metrics, `ai_coach_health_data` grants, and multiple
enrollments for a player in one division: the restored constraints reject them rather than
deleting or relabeling data. The down migration drops consumed grant keys, retry and admission
fields, and the spend ledger.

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

For Google registration, insert `app.users.terms_version` with server-stamped
`accepted_terms_at` in the registration transaction. For Google sign-in on either transport,
set `app.sessions.oauth_account_id` to the linked `app.accounts.id` for the session's user;
leave it null for non-OAuth sign-in. Unlink by deleting the account link, which cascades to its
sessions in the same transaction. Do not delete all sessions for the user. These fields are
only available to the Auth.js database role among runtime roles.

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

Only `courtside_service` creates court bookings; pending bookings require an expiry before the
slot starts. To convert a hold, set it to `converted` and link the new booking to it in the same
transaction. Reservations serialize across the same court or coach, and replacement writes expire
stale holds and pending court bookings. Cancellations must start before the reservation;
the service can finalize a pending cancellation after the slot starts.

The service stores provider reconciliation in `court_bookings.provider_booking_ref`,
`provider_sync_status`, and `provider_synced_at`. Players can read their own sync status,
not the provider reference or timestamp. Clubs expose `external_booking_url` under ordinary
club visibility; `adapter_config` is service-only and must not contain credentials.

Signed-in users can discover open availability for adult coaches in `coach_openings` through
the published coach directory. Coaches can create, edit, or cancel their own open slots
without a court; the service manages court-linked openings and marks openings booked.
Open or booked openings for the same coach cannot overlap. Openings are inventory, not
court reservations; lesson confirmation still checks court and coach reservations.

The service role manages provider and Stripe IDs, invite-code admissions, age eligibility and
review moderation, but cannot read the player's virtual bag or edit settled amounts. Only the
booking owner can pay for a non-split booking; split bookings allow one successful payment per
payer, with non-failed and non-canceled payments capped at the booking total. Refunds require
a successful payment. Account deletion must anonymize identities referenced by retained financial records
rather than deleting them. Persist only a sanitized retry outcome in `idempotency_keys`; never include payment-action
secrets. Scope cancellation keys to the booking and keep completed outcomes for at least 24
hours. To release an abandoned reservation on a retryable failure, the service must scope its
delete to the user, operation, key, and request fingerprint, with `completed_at IS NULL`.
Store only verified Stripe event identifiers/metadata in `payment_events`. Confirmation
writes enqueue push and email rows separately; workers must deduplicate delivery per row.

Auth.js sets `age_screened_at` and `is_minor` together at signup. A null marker is unscreened;
never backfill from a default `is_minor = false`. One-on-one lessons and non-draft coaching
require screened adults, but a coach can cancel an existing class after losing eligibility.
The service can insert a player profile and its initial `courtside_rating` in one statement
once the user has the player role, including when the role is granted in the same transaction.
Classes may admit screened adults, screened juniors, or both, and enrollment requires the coach
to remain eligible. Only the service can publish a class with a court, after verifying club and
court authorization. Classes are limited to eight hours and cannot recur.
Players can submit verified review drafts after completing a lesson or attending an enrolled class.
The service checks attendance for invite-only classes, moderates comments and approves publication.
Coaches cannot read unpublished reviews about them. Players can edit drafts but cannot edit a
published review until it is unpublished.

For Compete, Activity and AI Coach queries, use explicit columns here too. Signed-in adults see
open Gauntlet posts; matches, standings and brackets are limited to participants. The server
pairs players, settles disputed or expired score confirmations, and writes standings, brackets,
ratings, Honor Score averages (readable once a player has five ratings) and leaderboard entries
(opted-in adults only). The service can read player profile city and state, not ZIP or radius.
Enrollment payment retries can retain failed or cancelled rows, but only one pending or
confirmed enrollment is allowed per player and division. Partner locations are coarse and
readable only by their owner and the service role. Minors' feed posts are always `only_me`, and
minors and adults are never matched.
The server also maintains `app.club_memberships`, which gates `club` posts.

Writing health metrics (including `manual`) requires active `health_data` consent. The metrics
are never readable by `courtside_service`. AI Coach health grants use `ai_coach_health_data`,
which does not authorize activity health writes or health app connections. Record the consumed
grant key on insertion; it cannot be reused for the same user and purpose even after revocation.
Clip uploads, analysis jobs and results need active `video_analysis` consent. `app.ai_coach_jobs`
is also the outbox (`published_at`). The service can schedule queued retries with `next_retry_at`
and record the daily and monthly limits at admission. Append one ledger row per charged attempt;
sum `cost_microusd` over half-open UTC day or month ranges on `recorded_at`. Request roles have
no spend ledger access. Policy helpers live in the `app_private` schema, which runtime roles
cannot use directly.

Video feedback needs a current `video_analysis` grant from a screened adult: clips record the grant they were uploaded under, so a new grant does not restore older results. Owners call `app.delete_clip` or `app.delete_ai_coach_job` to hide rows and mark them for purge. After removing the stored object, `courtside_service` calls `app.purge_clip` (or `app.purge_ai_coach_job`), which removes the storage key and derived results but keeps the job's cost and quota accounting. Each match participant files one score report; the service settles the reports. A new schedule proposal replaces the pending one. A block in either direction hides shared pairings, matches, reports, proposals and partner requests. Feed posts default to `only_me`.
