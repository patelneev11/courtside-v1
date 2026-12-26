# Foundation sign-up smoke tests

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
npm test              # both targets
npm run test:web      # only web
npm run test:mobile   # only mobile (Chromium, touch and phone viewport)
npm run test:self     # isolated loopback fixture; ignores inherited E2E_* variables
```

Only run against staging or local sandboxes. Each happy path creates a unique account; use a sandbox email sink if email delivery is enabled and clean up the `courtside-smoke-` accounts per the sandbox policy. Do not use production URLs, credentials, or real recipient domains.

## Configuration

Set `E2E_WEB_BASE_URL` and `E2E_MOBILE_BASE_URL` to HTTP(S) origins (scheme, host and optional port only). The single-target commands require only their own target. `E2E_WEB_SIGNUP_PATH` and `E2E_MOBILE_SIGNUP_PATH` default to `/signup`. The optional `E2E_TEST_EMAIL_DOMAIN` defaults to `example.test`; `E2E_TEST_PASSWORD` defaults to a strong test-only value. `E2E_TIMEOUT_MS` defaults to `15000` per browser action/wait.

The default contract is an email/password form with a submit button and a visible confirmation after successful sign-up. Set `E2E_SUCCESS_SELECTOR` to a confirmation or authenticated-only element on the destination screen; the harness does not treat a 2xx response or URL change alone as success. Expect browser form validation or visible field errors for an invalid email and a missing password. The server-error case injects one HTTP 500 at the browser's sign-up POST and requires a visible error rather than success; it does not ask staging to generate an error. If the POST differs from the page URL, set the target's `E2E_*_SIGNUP_POST_PATH` and, for a separate API origin, `E2E_*_SIGNUP_POST_BASE_URL`. See [`.env.example`](.env.example) for the CSS selector defaults and overrides.

Missing or invalid configuration, unavailable targets, selector/contract mismatches, and failed assertions exit non-zero. There are no skipped smoke cases. `npm run test:self` proves both browser targets work against a mock, negative cases run, a missing server-error message fails, and missing/invalid config fails. No staging credentials or server are needed for the self-check.

## Native mobile follow-up

Once `apps/mobile` lands, run the same sign-up and failure cases on staging-connected Expo development builds for iOS and Android. Add native flows under `tests/e2e/` using a device runner (for example, Maestro), the installed build's app ID, and stable accessibility/test IDs for the form, confirmation and errors. Have the runner open the actual app and verify confirmation or an authenticated screen on both platforms. Report native and browser results separately; neither Expo web nor a direct auth API call is native exit-gate evidence.
