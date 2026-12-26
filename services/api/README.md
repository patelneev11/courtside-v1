# Courtside standalone API

Run on Node.js 24. Install dependencies from the workspace root and run
`npm run build -w @courtside/integrations` there before running the API checks.
In `services/api`:

```sh
npm run generate:client
npm run lint
npm run typecheck
npm test
npm run build
npm start
```

The in-memory tests use a loopback HTTP server and need no database. To also run
the PostgreSQL tests, apply both the core and Book & Profile migrations to a disposable local database
and set `TEST_AUTH_DATABASE_URL` and `TEST_APP_DATABASE_URL` to its separate login
credentials, and set `TEST_SERVICE_DATABASE_URL` to a third login inheriting
`courtside_service`. PostgreSQL mode requires both migrations. Runtime configuration:

- `AUTH_DATABASE_URL`: login inheriting `courtside_auth` only.
- `APP_DATABASE_URL`: a different login inheriting `courtside_app` only.
  Neither login should own the schema or inherit `courtside_service`.
- `SERVICE_DATABASE_URL`: a separate login inheriting only
  `courtside_service`. With PR #4's grants, it seeds the rating immediately
  after the profile insert commits, in a separate write.
  If the seed write fails, the default-rated profile still exists.
- `AUTH_URL`: public API origin (HTTPS outside local development).
- `AUTH_SECRET`: high-entropy secret for signing login CSRF cookies. Use the
  same value across API replicas.
- `PORT`: listener port (defaults to 3001).

Client generation reads the canonical `docs/api/openapi.yaml` (PR #11). Before
that file lands, pass its file path to `npm run generate:client -- <path>`.
The generated client takes a base URL ending in `/api/v1` and has no server imports.

Start a local booking sandbox with `BOOKING_SANDBOX=true`, `AUTH_URL`,
`AUTH_SECRET` and a fixture `STRIPE_WEBHOOK_SECRET`. The process listens only on
loopback, uses fake club and Stripe adapters, and does not connect to Postgres
or contact providers. It starts with an external-link club and two paid slots
for the following day. Paid bookings stay pending until a signed test payment
webhook resolves them. In sandbox, set `STRIPE_WEBHOOK_ACCOUNT` to bind handled
events to that account; omitting it accepts only platform events. Restarting
clears all sandbox state.

Booking routes are disabled in Postgres mode until the follow-up migration can
persist bookings, idempotency keys, Stripe events and the confirmation outbox
under the appropriate database roles. The sandbox only enqueues notifications;
it never sends them. On payment failure, adapters that support `releaseHold`
can clear the hold; unresolved holds still block conflicting attempts.

Signup creates only the account and its selected role. In addition to the shared
contract, signup requires `dateOfBirth` (a calendar date in `YYYY-MM-DD`), a
password of at least 12 characters, and applies the following eligibility rules:
under-13 signup is blocked (`AGE_INELIGIBLE`) until verified parental
consent exists, and coaches must be at least 18 (`ROLE_INELIGIBLE`). Only
the computed `isMinor` flag is stored; a client consent flag is not accepted.

Login uses the Auth.js adapter's database sessions and requires an explicit
`transport`. Only the bearer response contains `accessToken`. The cookie
transport uses `__Secure-authjs.session-token`. Before cookie login, fetch
`GET /api/v1/auth/csrf` with credentials, then send its `csrfToken` as
`X-CSRF-Token` on login. Use the session-bound `csrfToken` from login or
`GET /api/v1/auth/session` in that header for cookie logout. Both operations
require the configured browser `Origin` for cookie clients and return
`403 CSRF_INVALID` on mismatch. Bearer sessions return `csrfToken: null`.
Host browser clients on the API's HTTPS origin.

Session storage keeps only SHA-256 digests of session tokens. When upgrading
from a version that stored plaintext session tokens, revoke the legacy
sessions during rollout so those rows no longer retain raw credentials.
Clients with legacy sessions will need to sign in again.

Signup and login share per-IP and normalized-email attempt budgets. A rejected
request returns `429 RATE_LIMITED` with `Retry-After`. Budgets are per process;
deploy an ingress limit for multiple replicas. The API uses the socket peer
address by default. Set `TRUST_PROXY=true` only when direct access is blocked
and the trusted proxy appends or overwrites the rightmost `X-Forwarded-For`
entry with the client IP. Earlier entries are ignored because a client can
supply them. For multiple proxy hops, configure the proxy chain so the rightmost
entry reaching the API is the verified client IP, not another proxy's address.
