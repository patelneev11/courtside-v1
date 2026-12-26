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

The auth adapter expects the Foundation `/api/v1/auth` sign-up, sign-in,
session and sign-out routes to be backed by Auth.js. Sign-up and sign-in return
`{ user, token }`; session lookup may omit the existing token; sign-out may
return an empty response. Non-2xx errors use `{ code, message, fieldErrors }`.
Sessions are in memory for this scaffold. Tests mock HTTP; they do not verify
a deployed API. Replace the local adapter with the generated client when
`services/api` ships its OpenAPI contract.

TypeScript, Metro and Vitest prefer the real `@courtside/ui` native and token
sources from PR #5. The app-local compatibility files are only used while
that package is absent from the checkout and can be removed after it lands.
