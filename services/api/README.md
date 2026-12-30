# Courtside standalone API

Run on Node.js 24. Install dependencies from the workspace root. The API's
typecheck builds `@courtside/integrations` and `@courtside/ai-coach`; run it before testing or building
the API on a clean checkout. In `services/api`:

```sh
npm run generate:client
npm run lint
npm run typecheck
npm test
npm run build
npm start
```

The in-memory tests use a loopback HTTP server and need no database. To also run
the PostgreSQL tests against the combined schema, apply migrations `0001`–`0006`
from `packages/db/migrations/` (`0001_core_schema.up.sql`,
`0002_book_and_profile.up.sql`, `0003_compete_social_ai.up.sql`,
`0004_phase4_5_store_fixes.up.sql`, `0005_widen_elo_columns.up.sql`, and
`0006_leaderboards_and_ai_video.up.sql`) to a
disposable PostgreSQL 16 database and set `TEST_AUTH_DATABASE_URL` and
`TEST_APP_DATABASE_URL` to its separate login credentials, and set
`TEST_SERVICE_DATABASE_URL` to a third login inheriting `courtside_service`.
PostgreSQL mode requires all six migrations and never falls back to in-memory
stores when any PostgreSQL URL is configured (combining `BOOKING_SANDBOX=true`
with any PostgreSQL URL fails at startup). Runtime configuration:

- `AUTH_DATABASE_URL`: login inheriting `courtside_auth` only.
- `APP_DATABASE_URL`: a different login inheriting `courtside_app` only.
  Neither login should own the schema or inherit `courtside_service`.
- `SERVICE_DATABASE_URL`: a separate login inheriting only
  `courtside_service`. The Phase 2 grant lets it insert the initial player
  profile and seeded rating together; later profile edits use the app login.
- `AUTH_URL`: public API origin (HTTPS outside local development; loopback
  `http://localhost:3001` or `http://127.0.0.1:3001` enables local sandbox mode;
  pair with the same loopback host on Web for cookie+CSRF requests).
- `AUTH_SECRET`: high-entropy secret for signing login CSRF cookies. Use the
  same value across API replicas.
- `CORS_ORIGINS`: optional comma-separated trusted browser origins (`https://`
  or loopback `http://`). In local sandbox mode (loopback `AUTH_URL`), defaults
  to `AUTH_URL`, its matching same-host Web origin (`:3000`, so SameSite cookies
  work), and Expo Web (`http://localhost:8081`, `http://127.0.0.1:8081`).
- `PORT`: listener port (defaults to 3001).

### Google Sign-in

Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for the Google OAuth web
client in the API environment, not in the client bundle. With either missing,
web start and callback return `503 GOOGLE_OAUTH_NOT_CONFIGURED`; password
auth is unaffected. Completion requires a previously issued pending credential.
Register `GOOGLE_OAUTH_REDIRECT_URI` with Google (defaults to
`AUTH_URL`'s origin plus `/api/v1/auth/google/callback`). The Web client starts
at `GET /api/v1/auth/google/start` with an optional same-origin relative
`returnTo` path (defaults to `/`, maximum 2048 characters). It must start with
a single slash, stay on the same origin, and contain no backslashes or control
characters. Google returns to
`GET /api/v1/auth/google/callback`.
When Web proxies the API, start OAuth and set `GOOGLE_OAUTH_REDIRECT_URI`
on the same Web origin so the browser sends the host-only transaction cookie
(`__Host-courtside-google-oauth`). The transaction cookie is authenticated and
encrypted; it expires within 10 minutes and the state is single-use. The
2,048-character limit also has a sealed-cookie byte cap; large multibyte paths
that exceed it receive `400 VALIDATION_ERROR`. A dedicated, randomly generated
`GOOGLE_OAUTH_CREDENTIAL_KEY` (32 bytes encoded as unpadded base64url) is
required when Google OAuth is enabled. Falling back to `AUTH_SECRET` is
allowed only in explicit sandbox/test mode; a loopback PostgreSQL API
still requires the dedicated key. A missing or invalid key disables Google
OAuth routes (`503 GOOGLE_OAUTH_NOT_CONFIGURED`) without preventing API startup.
The callback redirects on that origin, which must match `AUTH_URL`'s origin or
an entry in `CORS_ORIGINS`.
After valid state, a denied Google consent request redirects to
`/sign-in?error=OAUTH_CANCELLED`.

`POST /api/v1/auth/google/mobile/start` accepts `{ platform, mode, intent? }`
and returns `{ nonce, expiresAt }`. It binds the single-use nonce to the platform, mode and intent
for at most 10 minutes. After obtaining a Google ID token or PKCE code using
that nonce, call `POST /api/v1/auth/google/mobile` with the same `platform`
(`ios` or `android`), `mode`, and `nonce`, plus `idToken` for `id_token`,
or `code`, `codeVerifier` and `redirectUri` for iOS-only `pkce`. Android
Credential Manager uses `id_token` with `GOOGLE_CLIENT_ID` as its audience,
paired in Google Cloud with the Android package and signing certificate.
iOS ID tokens use `GOOGLE_IOS_CLIENT_ID` by default (or `GOOGLE_CLIENT_ID` if
the iOS client ID is absent). If the iOS SDK uses the Web client as
`serverClientID` alongside an iOS PKCE client, set
`GOOGLE_IOS_ID_TOKEN_AUDIENCE` to `GOOGLE_CLIENT_ID`'s value. ID-token requests
have no redirect URI. iOS PKCE uses `GOOGLE_IOS_CLIENT_ID` and checks the
exact URI against the comma-separated `GOOGLE_IOS_REDIRECT_URIS` allowlist.
A temporary Google provider outage returns `503 GOOGLE_OAUTH_UNAVAILABLE`.

Only a previously linked Google subject can sign in to an existing account.
A matching email address alone never links, even if verified. The browser redirects to
`/sign-in?error=ACCOUNT_LINK_REQUIRED` and mobile receives `409 ACCOUNT_LINK_REQUIRED`.
Sign in to the existing Courtside account first. With a browser session, call
`POST /api/v1/auth/google/link/start` with an allowlisted Origin and the
session's `X-CSRF-Token` from `GET /api/v1/auth/session`. Navigate to the
returned `authorizationUrl`; the callback requires a cookie session for the
original account and defaults to `/settings/account?linked=google`.
For native linking, start a fresh transaction with `intent: "link"`, then
submit the same exchange payload to `POST /api/v1/auth/google/link` with an
active session for that account. Cookie requests to either native link step
need an allowlisted Origin and the session's CSRF token. Linking does not start
a new session and never moves a subject owned by another account
(`GOOGLE_ALREADY_LINKED`). Unlinking revokes sessions issued through that
Google link and leaves password sessions and other Google links' sessions
intact. PostgreSQL uses migration 0007's `oauth_account_id` cascade when available.
Google sessions issued on older schemas retain their revocation markers across
the upgrade. Cookie sign-in replaces only the session in the incoming request.

New users must submit their role, date of birth, `termsVersion`, and `acceptedTerms: true` to
`POST /api/v1/auth/google/complete` before an account or session is created.
Set `GOOGLE_OAUTH_TERMS_VERSION` to the currently published Terms/Privacy
version. Completion rejects missing or mismatched versions with
`400 VALIDATION_ERROR`. Acceptance is recorded in memory and in PostgreSQL.
Apply migration `0007_google_oauth` before enabling Google registration or
sign-in on PostgreSQL. If the consent columns or the validated
`sessions(oauth_account_id, user_id)` → `accounts(id, user_id)`
`ON DELETE CASCADE` foreign key are missing, registration and Google session
issuance return `503 SERVICE_UNAVAILABLE` without creating an account or session.
The browser redirects to `/auth/google/complete` with
`__Host-courtside-google-pending`; submit with `transport: "cookie"` and the
`X-CSRF-Token` from `GET /api/v1/auth/csrf` and its matching cookie. Mobile
receives `202 pending_registration` and submits `transport: "bearer"` and
the returned `pendingToken`. Both transports use encrypted pending credentials
that expire within 10 minutes, can be revoked, and are consumed atomically
with account creation. Successful completion returns `201 LoginResult`.
Under-13 or underage coach denials revoke the credential immediately.
The API uses the date of birth only to screen for eligibility; it never logs or
stores it. Players aged 13–17 start without a public profile, public
participation, or shared location.

### Local PostgreSQL 16 dev startup

```sh
AUTH_URL=http://localhost:3001 \
AUTH_SECRET=dev-local-secret-change-me \
AUTH_DATABASE_URL=postgres://courtside_auth_login:...@127.0.0.1:5432/courtside \
APP_DATABASE_URL=postgres://courtside_app_login:...@127.0.0.1:5432/courtside \
SERVICE_DATABASE_URL=postgres://courtside_service_login:...@127.0.0.1:5432/courtside \
npm start -w @courtside/api
```

In local sandbox mode (loopback `AUTH_URL`), the standalone PostgreSQL server
automatically runs with zero live keys: local booking fixtures (auto-confirming
paid bookings when `STRIPE_WEBHOOK_SECRET` is omitted, or staying pending for
signed webhook tests when `STRIPE_WEBHOOK_SECRET` is set), sandbox Coach routes
(`/coaches/me/classes`, `/coaches/me/connect`, `/coaches/me/connect/onboarding`,
`/coaches/me/payouts`), an in-process test-mode Stripe stub for paid league
enrollments (override with `STRIPE_SECRET_KEY=sk_test_...` to hit Stripe test
mode directly), and the standalone PostgreSQL AI Coach publisher/worker/purge
runner backed by the local pose analyzer or the configured CV worker.

## Phase 3 competition

Apply migrations `0001`–`0006` before starting the standalone server. Competition uses
the existing separate app and service logins. Actor-owned reads and permitted writes
use the app login with a transaction-local actor ID; operations not granted to the app
login use the service login. Application locks serialize competition mutations
against concurrent blocks and assignments.

Run `node dist/compete/generate-week.js <division-uuid> <week-number>` from
`services/api` with `SERVICE_DATABASE_URL` to generate weekly matches for an active
adult singles division. When the division has pending Stripe payments, supply the same
test-mode `STRIPE_SECRET_KEY` used for enrollment. Pairing checks those payments before
selecting players and aborts if their status cannot be checked.
Set the three restricted test login URLs described above and
`TEST_COMPETE_SETUP_DATABASE_URL` to the owner of a disposable database to enable
competition integration tests.

Free enrollments do not require a payment provider. For paid enrollments in local
sandbox mode (loopback `AUTH_URL`), the PostgreSQL server uses an in-process
test-mode Stripe stub by default (zero live keys) so paid league enrollments can
be exercised locally without setting `STRIPE_SECRET_KEY`; supplying a test-mode
`STRIPE_SECRET_KEY` (`sk_test_...`) switches paid enrollments to Stripe's test
API. Outside local sandbox mode, paid leagues return
`BOOKING_PROVIDER_UNAVAILABLE` until a payment provider is configured. The
server reads enrollment payment status from the payment provider, not from
client input.

Client generation reads the canonical `docs/api/openapi.yaml` (PR #11). Before
that file lands, pass its file path to `npm run generate:client -- <path>`.
The generated client takes a base URL ending in `/api/v1` and has no server imports.

Start a local booking sandbox with `BOOKING_SANDBOX=true`, `AUTH_URL`, and
`AUTH_SECRET` (optionally with a fixture `STRIPE_WEBHOOK_SECRET`). The process
listens only on loopback, uses fake club and Stripe adapters, and does not
connect to Postgres or contact providers. It starts with an external-link club
and two paid slots for the following day. When `STRIPE_WEBHOOK_SECRET` is
omitted (or `BOOKING_SANDBOX_AUTO_CONFIRM=true`), paid bookings confirm
immediately without waiting on an external webhook; when `STRIPE_WEBHOOK_SECRET`
is set, paid bookings stay pending until a signed test payment webhook resolves
them. In sandbox, set `STRIPE_WEBHOOK_ACCOUNT` to bind handled events to that
account; omitting it accepts only platform events. Restarting clears all
sandbox state.

For the Phase 2 loopback E2E suite, set `E2E_MINOR_COACH_TOKEN` to a fresh
synthetic bearer token, and `E2E_INTEGRATED_CLUB_ID` and
`E2E_UNAVAILABLE_CLUB_ID` to distinct UUIDs in both the server and test
environments. The sandbox uses those values to seed the minor coach session
and identify the working and unavailable clubs. Set `E2E_STRIPE_WEBHOOK_SECRET` in the
test environment to the sandbox's `STRIPE_WEBHOOK_SECRET` and sign up and log in
as two separate adults for the player and coach tokens.

Postgres booking routes require the Phase 2 migration from PR #21, in addition
to the core schema. With a loopback `AUTH_URL` and `BOOKING_SANDBOX` unset, the
server binds to loopback, reads seeded Postgres inventory, and uses the local
club and Stripe fixtures. Set `STRIPE_WEBHOOK_SECRET` to enable signed fixture
webhooks. The in-process booking fixtures never contact live services. Use a non-loopback origin
for non-sandbox auth deployments; unconfigured payment and club providers
cannot perform paid or integrated reservations there.

Postgres stores booking replays without their payment-action secrets.
In local sandbox mode it reconstructs the fixture action for an authorized
replay using the stored PaymentIntent ID. Bookings, verified Stripe event metadata and
push/email confirmation entries remain in Postgres across restarts. The
database enqueues confirmations in the booking status transaction, with one
entry per booking and channel. The sandbox never sends notifications.

Signup creates only the account and its selected role. In addition to the shared
contract, signup requires `dateOfBirth` (a calendar date in `YYYY-MM-DD`), a
password of at least 12 characters, and applies the following eligibility rules:
under-13 signup is blocked (`AGE_INELIGIBLE`) until verified parental
consent exists, and coaches must be at least 18 (`ROLE_INELIGIBLE`). The date
of birth is not stored; only the computed `isMinor` flag and screening time
are retained when the store supports screening. A client consent flag is not accepted.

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

## Activity, Social and AI Coach sandbox

PostgreSQL mode persists session logs, social interactions, leaderboard
visibility, Coach consent and clip tombstones, and idempotency receipts.
Manual session metrics are stored with the `manual` health provider and need
activity `health_data` consent. The AI Coach consent grant records separate
`video_analysis` and `ai_coach_health_data` rows; users with only an earlier
video grant must grant again.

Job admission requires stored clip bytes and enforces the monthly quota and
per-user and global spend caps. PostgreSQL publishes admitted jobs through its
outbox, records HUD frames in `app.clip_analysis_frames`, and purges deleted
jobs and expired or deleted clips, including video.
Outside local sandbox mode the API still requires explicit server-owned
`coachTermsFor` configuration.

`PUT /api/v1/ai-coach/clips/uploads/:id?grant=<token>` takes raw MP4,
QuickTime or WebM bytes matching the requested type and size (up to 50 MiB).
Uploads must declare a duration of 3–60,000 ms in the container; query
parameters cannot override it. The API strips supported container tags before storing the video.
Feedback contains a short-lived signed URL for GET/HEAD and single byte ranges.
Playback checks the clip and current consent on every request.

The API streams playback through Integrations' local video storage adapter.
When AI Coach is enabled outside loopback, set `CLIP_STORAGE_DIR` to a private, persistent filesystem directory shared
by API instances that serve the same database. The default is
`courtside-ai-coach-clips` under the OS temp directory and is suitable for
local development only. Set `AI_COACH_CV_WORKER_URL` to the approved worker's
HTTPS base URL, include its hostname in `AI_COACH_CV_WORKER_ALLOWED_HOSTS`
(comma-separated), and optionally set `AI_COACH_CV_WORKER_TOKEN`. Local loopback
workers can use HTTP. The API posts the clip
and metadata to `/analyze` as multipart form data, and expects JSON containing
`result` and `usage`. Without a configured worker, the standalone API runs
AI Coach's local pose analyzer on stored clips. Install the Python runtime and
dependencies described in `packages/ai-coach/README.md` and provision the pose
model via `COURTSIDE_POSE_MODEL_PATH` for offline operation. Missing video or
an analyzer failure never produces sample feedback.

The process-local sandbox remains the default for direct `createApiServer`
callers. Tests can inject a `MemoryActivityStore` to supply activity-health
consent, blocks and verified venue ratings. Eligibility uses the server-owned
age screening record. AI Coach consent does not grant activity-health consent.

To enable sandbox clip analysis, supply `coach.termsFor` with server-owned
entitlement and quota/spend limits, and configure the approved sandbox policy
version through `coach.policyVersion`. The server fails closed without
entitlement configuration. Tests can inject an explicit provider or use a local
HTTP worker; there is no implicit mock provider.
