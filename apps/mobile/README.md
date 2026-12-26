# Courtside mobile

Run with Node 24 and npm 10:

```sh
npm install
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
`http://10.0.2.2:4000` on Android (the emulator's host alias) and
`http://localhost:4000` on other platforms. Never put secrets in an
`EXPO_PUBLIC_*` value.

The auth adapter follows [the Foundation OpenAPI contract](https://github.com/patelneev11/courtside-v1/pull/11):
`POST /api/v1/auth/signup` sends the required birth date for server-side age
screening and creates the account without a session. The role setup screen
offers sign-in to continue; `POST /api/v1/auth/login` requests a bearer session.
Profile editing is outside this scaffold. The app restores saved
native sessions with `GET /api/v1/auth/session` and revokes them with
`POST /api/v1/auth/logout`. Expo SecureStore holds the native credential;
the Expo web preview keeps it in memory only. Tests mock HTTP; they do not
verify a deployed API. Replace the local adapter when a generated client is available.

TypeScript, Metro and Vitest prefer the real `@courtside/ui` native and token
sources from PR #5. The app-local compatibility files are only used while
that package is absent from the checkout. Auth inputs keep using the local
extension for focus and autofill until the shared native Input supports them.
