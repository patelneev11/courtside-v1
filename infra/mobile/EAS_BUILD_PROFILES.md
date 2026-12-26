# Mobile EAS build profiles

[`infra/mobile/eas.json`](eas.json) is the Release-owned template. The Mobile
owner can adopt it as `apps/mobile/eas.json` in a Mobile PR. Once adopted, run
EAS commands from `apps/mobile` with EAS CLI 16 or newer.

| Profile | Purpose | Distribution |
| --- | --- | --- |
| `development` | Expo development client with `APP_ENV=development` | Internal |
| `preview` | Staging QA with `APP_ENV=staging` | Internal |
| `production` | Store-ready build with `APP_ENV=production` and automatic build-number increments | App Store / Google Play; founder approval required for builds and submission |

After the founder links the app to the Courtside EAS project and provisions approved
sandbox signing credentials, use `eas build --profile development --platform <ios|android>`
or `eas build --profile preview --platform <ios|android>`. No submit profile or
store credential is included. Validating this config does not require an Expo account
or a remote build.

- Use a provisioned Expo login or an EAS secret `EXPO_TOKEN` for automated builds.
- Set `EXPO_PUBLIC_API_URL` to the approved sandbox API origin for the preview build.
  This value ships in the app; never put tokens in `EXPO_PUBLIC_*` variables.
- When Sentry is wired into mobile, use the staging `SENTRY_DSN_MOBILE` for runtime
  reporting. Release tooling needs `SENTRY_AUTH_TOKEN` (secret), `SENTRY_ORG`,
  and the project slug `courtside-mobile`. Keep the auth token in CI/EAS secret
  storage, never in the bundle, config files, or logs.
- Development and preview must use sandbox APIs, seed data, Stripe test mode,
  and Twilio test credentials. Do not use production services or send real messages.
