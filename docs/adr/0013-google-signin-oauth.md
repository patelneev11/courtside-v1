# 0013 — Google sign-in OAuth

**Status:** Proposed

## Problem

Courtside needs Continue with Google on web and mobile without bypassing age, role or terms requirements for new accounts, or granting access to an existing account based on an unverified email match.

## Options

- **Create accounts at the provider callback:** fewer steps, but creates accounts before Courtside collects and checks eligibility and consent.
- **Separate provider sign-in from registration:** existing users can sign in immediately; new users must complete Courtside registration first.

## Decision

Use the [OpenAPI contract](../api/openapi.yaml) for both clients. Web uses OAuth 2.0 Authorization Code with S256 PKCE, state and nonce. The server validates the same-origin post-sign-in redirect and seals the transaction, including the PKCE verifier, in the AEAD-encrypted HttpOnly `__Host-courtside-google-oauth` cookie for at most 10 minutes. Mobile posts a Google ID token or a PKCE authorization code and verifier to the API and receives an opaque bearer session when eligible. The API verifies the Google ID token and requires a verified Google email before resolving the account.

Configure `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the API, with optional `GOOGLE_MOBILE_CLIENT_IDS` for additional mobile token audiences and `GOOGLE_OAUTH_REDIRECT_URI` for the registered web callback URI. Mobile PKCE requires an exact match against the server-configured `GOOGLE_MOBILE_REDIRECT_URIS` allowlist before code exchange; reject other redirect URIs with `400 VALIDATION_ERROR`. Inject the secret from the environment's secret manager; never put it in source code or client bundles.

Resolve an existing Google provider link by `sub` first. Without that link, automatically link only if the normalized email matches a Courtside account whose email is already verified. Never auto-link an unverified matching account; the browser callback redirects to `/sign-in?error=ACCOUNT_LINK_REQUIRED`.

For new users, issue a pending credential (the signed HttpOnly `__Host-courtside-google-pending` cookie on web or `pendingToken` on mobile), not an account or session. Both expire within 10 minutes. The server can revoke either credential and consumes it atomically with account creation so it cannot be reused. Require a date of birth (at least 13 overall and at least 18 for coaches), a player or coach role, and acceptance of the Terms and Privacy Policy. Never persist or log the birth date; store only `age_screened_at` and `is_minor` from screening. Default profile, participation and location settings to private for ages 13–17. Browser registration uses the pre-session CSRF token.

On native mobile, store bearer session tokens and any pending registration token that needs to survive app restarts in `expo-secure-store`, never in `AsyncStorage`, URLs or logs. Rotate the session on sign-in and revoke it on logout; revoke sessions established via the Google link when that link is removed.
