# Courtside web

Next.js app for players and coaches. Sign in to browse and book at `/book`, view or cancel your reservations at `/bookings`, edit your `/profile`, or open the `/coach` dashboard.

```sh
npm install                                  # from the repo root
npm run build --workspace @courtside/ui      # @courtside/ui is consumed from its build output
API_URL=http://localhost:3001 npm run dev --workspace @courtside/web
```

`/api/v1/*` is proxied to `API_URL` (read at build time for `next build`), so auth cookies stay same-origin.

## Google sign-in

Use an API deployment with browser Google OAuth enabled. At build time, set `NEXT_PUBLIC_TERMS_VERSION` to the API’s `GOOGLE_OAUTH_TERMS_VERSION` and `NEXT_PUBLIC_TERMS_PRIVACY_URL` to the HTTPS page containing both policies for that version. Web blocks Google registration without both settings.

## Sandbox booking

Set `NEXT_PUBLIC_STRIPE_TEST_PUBLISHABLE_KEY` to the sandbox publishable key at build time and point `API_URL` at the matching sandbox API. The web app rejects live publishable keys. Stripe.js renders the Payment Element and handles payment details. A payment submission is not a booking confirmation; the current status comes from `GET /bookings/{bookingId}`.

## Phase 2 contract limits

`src/lib/api.ts` uses the Phase 2 endpoints in PR #11. The directory displays published coach profiles, but the current API still requires a session. Discovery has no radius, distance, court surface, ratings/reviews, or priority-window fields. A booking response supplies a combined fee and no cancellation/refund policy; class-code lookup starts a booking rather than returning a preview. Cancellation is offered only for integrated court bookings with confirmed provider support; lesson and class bookings have no cancellation capability field. The device-only tennis bag, saved cards, and plan controls are not shown on the default Profile. Coach schedule writes, student bookings, Stripe Connect onboarding and status, and saved cards need additional API operations.

## API contract used

`services/api` does not exist yet. `src/lib/auth.ts` is a stand-in for the generated client and follows the OpenAPI contract proposed in [PR #11](https://github.com/patelneev11/courtside-v1/pull/11):

| Request | Success | Error codes |
| --- | --- | --- |
| `POST /api/v1/auth/signup` `{ name, email, password, role, dateOfBirth }` | `201`, no session | `VALIDATION_ERROR`, `AGE_INELIGIBLE`, `ROLE_INELIGIBLE`, `EMAIL_IN_USE`, `RATE_LIMITED` |
| `GET /api/v1/auth/csrf` | `{ csrfToken }` and its cookie | `RATE_LIMITED` |
| `POST /api/v1/auth/login` `{ email, password, transport: "cookie" }` with `X-CSRF-Token` | `200` and a session cookie | `VALIDATION_ERROR`, `INVALID_CREDENTIALS`, `CSRF_INVALID`, `RATE_LIMITED` |
| `GET /api/v1/auth/session` | `200` | `UNAUTHENTICATED` |

Errors are `{ error: { code, message, details, requestId } }`; the app branches on `code` only.

The server renders light mode; dark mode applies on hydration because `@courtside/ui` sets colors in JavaScript.

## Phase 5 AI Coach

PR #24 does not expose a clip-policy endpoint, quota balance, or personalized drill generation. To enable uploads in sandbox, set `NEXT_PUBLIC_AI_COACH_MAX_CLIP_BYTES`, `NEXT_PUBLIC_AI_COACH_MAX_CLIP_DURATION_MS`, and `NEXT_PUBLIC_AI_COACH_CLIP_CONTENT_TYPES` (comma-separated MIME types) at build time to match the connected API's configuration. Without a complete policy the upload controls stay disabled; existing jobs can still be opened. No product limits or consent version are assumed by the web app.

Set `NEXT_PUBLIC_AI_COACH_CONSENT_NOTICE_URL` at build time to the HTTPS address of the approved public AI Coach consent notice JSON (`version` and `text` strings). The browser fetches both fields together, without credentials or caching, before offering consent, so the host must allow the web origin (CORS). Publishing a new notice there needs no web rebuild. If the API rejects the version, the page reloads the notice and requires fresh affirmative choices once a different version is available. Consent stays blocked if the approved notice can't be loaded.

Set `NEXT_PUBLIC_AI_COACH_MEDIA_ORIGIN` to the exact approved HTTPS origin if signed clip media is served outside the web origin. The media host must allow the web origin via CORS; the player does not forward cookies to a separate media host. Grant renewal requires the API's documented JSON response from `GET /api/v1/ai-coach/clips/{uploadId}/playback` without a grant parameter.
