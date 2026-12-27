# Courtside mobile

Run with Node 24 and npm 10. Install from the repository root and build the
shared UI workspace before launching or checking the app:

```sh
npm install --workspace @courtside/mobile --workspace @courtside/ui
npm run build --workspace @courtside/ui -- --skipLibCheck
cd apps/mobile
npm run start
npm run lint
npm run typecheck
npm test
npm run build
```

Use `npm run start -- --web` for browser preview, or `npx expo run:android` /
`npx expo run:ios` for native development builds. Set `EXPO_PUBLIC_API_URL`
to a device-reachable HTTPS URL for a remote sandbox or staging API. HTTP
is allowed only for local development hosts. If unset, the API defaults to
`http://10.0.2.2:3001` on Android (the emulator's host alias) and
`http://localhost:3001` on iOS. Web uses the app origin. For local Web
verification, apply the [database migrations and fixtures](../../packages/db/README.md)
to a disposable PostgreSQL instance and start the
[standalone API](../../services/api/README.md) on port 3001 with
`AUTH_URL=http://127.0.0.1:8081`, then run
`npm run start -- --web --localhost --port 8081` and open
`http://127.0.0.1:8081` exactly. Metro forwards `/api/v1/` to the
loopback API without rewriting the browser origin. When hosting a static Web
export, configure the host to forward `/api/v1/` to the API on the same
origin; the Metro proxy is development-only. Never put secrets in an
`EXPO_PUBLIC_*` value.

With the built standalone API and pilot fixtures running, run
`LIVE_API_URL=http://127.0.0.1:8081 npm run smoke:live` through Metro, or use
the standalone API's loopback origin when it matches `AUTH_URL`. The smoke
creates synthetic accounts, bookings and competition records, so use a
disposable database. It requires no payment keys and reports unavailable
standalone AI Coach, coach class management and Stripe Connect routes as
blocked, not completed.

The auth adapter follows [the Foundation OpenAPI contract](https://github.com/patelneev11/courtside-v1/pull/11):
`POST /api/v1/auth/signup` sends the required birth date for server-side age
screening and creates the account without a session. The role setup screen
offers sign-in to continue; `POST /api/v1/auth/login` requests a bearer session.
The app restores saved native sessions with `GET /api/v1/auth/session` and revokes them with
`POST /api/v1/auth/logout`. Expo SecureStore holds the native credential;
the Expo web preview keeps it in memory only. Tests mock HTTP; they do not
verify a deployed API. Replace the local adapter when a generated client is available.

Bookings accept Stripe sandbox payments only. Set
`EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY` to a test-mode publishable key (`pk_test_…`)
from the same sandbox as the API. Do not use a Stripe secret key. For native
PaymentSheet, rebuild the Expo development client after installing the SDK.
If the iOS project already exists, run `npx expo prebuild --platform ios`
before rebuilding to apply the Stripe Xcode 26.6 header fix.
Free bookings and club-site bookings do not require a publishable key.

AI Coach playback on iOS and Android uses the bundled native clip player.
Rebuild the development client with `npx expo run:ios` or `npx expo run:android`;
Expo Go doesn't include this module.

Set `EXPO_PUBLIC_AI_COACH_CONSENT_NOTICE_URL` to the HTTPS address of the
approved public AI Coach consent notice JSON (`version` and `text` strings).
The app fetches both fields together without credentials before offering consent.
If the API rejects the version, the app reloads the notice and requires fresh
affirmative choices. Consent stays blocked if the approved notice can't be loaded.
