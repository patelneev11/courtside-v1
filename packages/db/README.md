# Courtside database

The Foundation migration creates the `app` schema on PostgreSQL (including local Supabase).
Run these commands from `packages/db` against a disposable sandbox database only.
The connection applying the migration needs permission to create roles and schema objects;
fixture loading needs a local administrative role that can bypass forced RLS.

```sh
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0001_core_schema.up.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f seeds/0001_pilot_city_seed.sql
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -f migrations/0001_core_schema.down.sql
```

`npm test` uses and removes a disposable Docker `postgres:16-alpine` instance by default.
Set `DATABASE_URL` to test a **fresh, disposable local database** using `psql` instead.
The test applies the migration, seeds twice, asserts RLS, rolls back and reapplies the migration;
the external database is left with the empty `app` schema. Rollback removes the schema and its
grants, leaving the cluster-wide group roles in place.

## Backend handoff

Use a server-side Auth.js adapter mapped to these schema-qualified tables and snake_case
columns; this isn't the stock PostgreSQL adapter's SQL layout.

| Table | Auth.js mapping |
| --- | --- |
| `app.users` | `id` (UUID), `name`, `email`, `email_verified` (`emailVerified`), `image`; `password_hash` is server-only |
| `app.accounts` | `id`, `user_id` (`userId`), `type`, `provider`, `provider_account_id` (`providerAccountId`), `refresh_token`, `access_token`, `expires_at` (epoch seconds), `token_type`, `scope`, `id_token`, `session_state` |
| `app.sessions` | `id`, `session_token` (`sessionToken`), `user_id` (`userId`), `expires` |
| `app.verification_tokens` | `identifier`, `token`, `expires`; consume by `(identifier, token)` |
| `app.user_roles` | `user_id`, `role`, `granted_at`; provision the authorized `player` or `coach` role before profile creation |

Use two dedicated server-side connections with separate credentials: an Auth.js connection
assuming `courtside_auth` for adapter queries (including user creation, session lookup and
renewal, and token consumption before identity is known), and a request connection assuming
`courtside_app` for user-scoped queries. The migration creates NOLOGIN roles with scoped
grants; it does not provision credentials or grant these roles to a web client. Do not
give the request connection access to the Auth.js role.

For request queries, derive the user UUID from a verified Auth.js session and bind it with
`SELECT set_config('app.current_user_id', $1, true)` inside the same database transaction
as the queries. The transaction-local setting avoids leaking identity across pooled
connections. The helper falls back to the trusted `request.jwt.claim.sub` setting when
the app identity is empty. RLS does not authenticate a caller who can set their own SQL
session state; do not expose these connections directly to clients.

Under `courtside_app`, player profiles and draft coach profiles are owner-only. Signed-in
users can see published coach directory columns, but not the coaching ZIP, tier or Stripe
Connect account ID. Minors can save draft coach profiles but cannot publish them. Use an
explicit column list for coach, user and OAuth account reads. The request role can read
non-secret metadata and unlink its own OAuth accounts; only the Auth.js role reads OAuth
tokens and creates or updates OAuth accounts. Role grants,
ratings, and paid tiers are not user-editable. The request role cannot delete profiles;
they are removed when the server deletes the associated user account. The request role can
read or revoke its own sessions; creation and renewal use the Auth.js connection.
