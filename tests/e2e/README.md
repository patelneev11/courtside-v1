# Courtside E2E tests

For the next wave, see the [E2E and Jarvis HUD verification plan](wave-e2e-jarvis-hud-plan.md).

## Phase 1–5 full stack (local only)

From the repository root with Node 24, install dependencies, cache Chromium
(`npx --no-install playwright install chromium`), and run `npm run build`.
Start the standalone API in loopback PostgreSQL mode (leave `BOOKING_SANDBOX`
and `STRIPE_SECRET_KEY` unset), and start Next with its API rewrite pointed to
that server. Use the repository's `compose.mvp.yml` Postgres service with a fresh
volume to apply the migrations and seeds to a **disposable** PostgreSQL 16
database. Export mobile web in development mode so the app allows the loopback
HTTP API origin. From the repository root, run:

```sh
npm run build -w @courtside/mobile -- --platform web --dev
export E2E_WEB_BASE_URL=http://127.0.0.1:3000
export E2E_API_BASE_URL=http://127.0.0.1:3001
export E2E_DATABASE_URL='<local fixture-owner connection URL>'
export E2E_STRIPE_WEBHOOK_SECRET='<same test-only value as API STRIPE_WEBHOOK_SECRET>'
export E2E_MOBILE_DIST_DIR="$PWD/apps/mobile/dist"
npm run test:fullstack -w courtside-foundation-e2e
```

Use the web origin as the API's `AUTH_URL`. The database connection must be
able to insert fixtures and assume the three migrated Courtside roles for the
AI Coach harness. The suite leaves uniquely named synthetic fixtures in that
disposable database. Use a fresh local API or let its 60-second auth rate limit
reset between runs. Keep port 4000 free for the in-test Expo web proxy; use
an export built with the default mobile API origin (`http://localhost:4000`).
The test makes no external provider calls: it signs a synthetic booking webhook,
and verifies the standalone AI Coach upload grant under loopback sandbox terms
separately from the real Postgres routes/worker running with a test-only upload
completion and deterministic analyzer. This opt-in suite does not change root
self-tests.

## Foundation sign-up smoke tests

The Foundation exit gate is: a new user can sign up on web and mobile **in staging**. This suite checks the web and mobile browser (for example, Expo web) sign-up journeys. A local or mock pass validates the harness, not staging. A mobile browser pass does not verify native iOS or Android.

## Run

From `tests/e2e/`, using Node 24 and npm:

```sh
npm ci
npx --no-install playwright install chromium  # only if matching Chromium is not already cached
cp .env.example .env
# Edit .env for your local or staging sandbox, then export it in this shell:
set -a
. ./.env
set +a
npm test              # live suites for whichever E2E_*_BASE_URL values are set, else self-tests
npm run test:live     # web and mobile sign-up
npm run test:web      # only web
npm run test:mobile   # only mobile (Chromium, touch and phone viewport)
npm run test:self     # Foundation and Phase 2 loopback fixtures; ignore inherited E2E_* variables
```

`npm test` picks what to run from the environment:

| Set | Runs |
|-----|------|
| None of the three base URLs (for example, root CI) | `test:self` (loopback only; no deployment is checked) |
| `E2E_WEB_BASE_URL` and/or `E2E_MOBILE_BASE_URL` | `test:live` (both web and mobile URLs are required) |
| `E2E_API_BASE_URL` | `test:phase2` |

Setting URLs from both rows runs both live suites. Arguments (`npm test -- web` or `npm test -- mobile`) go straight to the sign-up suite, which needs only that target's URL. The explicit live scripts (`test:live`, `test:web`, `test:mobile`, `test:phase2`) never fall back to self-tests. `test:self` first runs `playwright install chromium`, which downloads the browser only if it is not already cached.

`npm run lint` and `npm run typecheck` only syntax-check `src/*.mjs` (`node --check`); this package has no linter or type checker.

Only run against staging or local sandboxes. Each happy path creates a unique account; use a sandbox email sink if email delivery is enabled and clean up the `courtside-smoke-` accounts per the sandbox policy. Do not use production URLs, credentials, or real recipient domains.

## Configuration

Set `E2E_WEB_BASE_URL` and `E2E_MOBILE_BASE_URL` to HTTP(S) origins (scheme, host and optional port only). The single-target commands require only their own target. `E2E_WEB_SIGNUP_PATH` and `E2E_MOBILE_SIGNUP_PATH` default to `/signup`. The optional `E2E_TEST_EMAIL_DOMAIN` defaults to `example.test`; `E2E_TEST_PASSWORD` defaults to a strong test-only value. `E2E_TIMEOUT_MS` defaults to `15000` per browser action/wait.

The default contract is an email/password form with a submit button and a visible confirmation after successful sign-up. Set `E2E_SUCCESS_SELECTOR` to a confirmation or authenticated-only element on the destination screen; the harness does not treat a 2xx response or URL change alone as success. Expect browser form validation or visible field errors for an invalid email and a missing password. The server-error case injects one HTTP 500 at the browser's sign-up POST and requires a visible error rather than success; it does not ask staging to generate an error. If the POST differs from the page URL, set the target's `E2E_*_SIGNUP_POST_PATH` and, for a separate API origin, `E2E_*_SIGNUP_POST_BASE_URL`. See [`.env.example`](.env.example) for the CSS selector defaults and overrides.

Missing or invalid configuration in live runs, unavailable targets, selector/contract mismatches, and failed assertions exit non-zero. There are no skipped smoke cases. `npm run test:self` proves both browser targets work against a mock, negative cases run, a missing server-error message fails, and missing/invalid config fails. No staging credentials or server are needed for the self-check.

## Native mobile follow-up

Once `apps/mobile` lands, run the same sign-up and failure cases on staging-connected Expo development builds for iOS and Android. Add native flows under `tests/e2e/` using a device runner (for example, Maestro), the installed build's app ID, and stable accessibility/test IDs for the form, confirmation and errors. Have the runner open the actual app and verify confirmation or an authenticated screen on both platforms. Report native and browser results separately; neither Expo web nor a direct auth API call is native exit-gate evidence.

## Phase 2 Book & Profile

Run `npm run test:phase2` from `tests/e2e/` with Node 24. Set `E2E_API_BASE_URL` to a sandbox origin (without `/api/v1`): HTTPS is required except for loopback HTTP (`localhost`, `127.0.0.1`, or `[::1]`). Inject `E2E_PLAYER_TOKEN` and `E2E_COACH_TOKEN` for separate screened adult accounts with **no existing profiles**. Reset these disposable accounts before reruns. `E2E_TIMEOUT_MS` defaults to 15000 ms.

The suite discovers integrated and external-link clubs (or uses `E2E_INTEGRATED_CLUB_ID` and `E2E_EXTERNAL_CLUB_ID` to select them). Seed a paid, holdable and cancellable integrated slot in the next 14 days, or two distinct paid slots for payment coverage. It verifies the external HTTPS link without following it. Optional fixtures enable extra cases: `E2E_MINOR_COACH_TOKEN` for publication denial, `E2E_MINOR_COACH_USER_ID` (or the minor token) for directory exclusion, and `E2E_UNAVAILABLE_CLUB_ID` for a provider outage. The minor must be seeded because normal coach signup requires adulthood.

Set `E2E_STRIPE_WEBHOOK_SECRET` for a sandbox webhook endpoint that accepts test events for those holds. The suite sends signed synthetic events with `livemode: false`; it does not call Stripe or charge a card. Use a test-only payment/booking backend, never a production URL, and clean up the disposable profiles and bookings per sandbox policy. Live Stripe keys are rejected. Without optional fixtures, their scenarios are reported as skipped.

`npm run test:self:phase2` exercises all Phase 2 scenarios against an isolated, signed-webhook loopback fixture with no credentials or external services. `npm run test:self` runs both self-test suites. A loopback pass validates the harness, not a deployment or Stripe delivery.
