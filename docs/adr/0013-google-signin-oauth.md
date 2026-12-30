# 0013 — Google sign-in OAuth

**Status:** Proposed

## Problem

Courtside needs Continue with Google on web and mobile without bypassing age, role or terms requirements for new accounts, or granting access to an existing account based on an unverified email match.

## Options

- **Create accounts at the provider callback:** fewer steps, but creates accounts before Courtside collects and checks eligibility and consent.
- **Separate provider sign-in from registration:** existing users can sign in immediately; new users must complete Courtside registration first.

## Decision

Use the [OpenAPI contract](../api/openapi.yaml) for both clients. Web uses OAuth 2.0 Authorization Code with S256 PKCE, state and nonce. The server validates the same-origin post-sign-in redirect and seals the transaction and PKCE verifier in the AEAD-encrypted HttpOnly `__Host-courtside-google-oauth` cookie for at most 10 minutes. Every callback clears it; valid-state consent denial returns to `/sign-in?error=OAUTH_CANCELLED`. Both transports verify signatures against Google's rotating [OIDC JWKS](https://www.googleapis.com/oauth2/v3/certs), validate the expected claims and require verified Google email. A transient token endpoint or JWKS outage returns `GOOGLE_OAUTH_UNAVAILABLE`.

Configure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and optionally `GOOGLE_OAUTH_REDIRECT_URI` for web. Keep the secret in the environment's secret manager, never in source or client bundles. Android Credential Manager requests an ID token for the Web client (`GOOGLE_CLIENT_ID`), paired in Google Cloud with the Android app's OAuth client, package and signing certificate fingerprint. The iOS Google Sign-In SDK requests an ID token for `GOOGLE_IOS_CLIENT_ID` or the Web client when configured as `serverClientID`. Neither ID-token mode uses a redirect URI. Only iOS supports PKCE: Expo AuthSession with ASWebAuthenticationSession uses the iOS client, S256, state, nonce and a reversed-client-ID redirect from `GOOGLE_IOS_REDIRECT_URIS`.

Native starts with a server-issued nonce bound to the mode and platform for at most 10 minutes. Both ID-token and PKCE exchanges must match that nonce in the verified token. For authorization redirects, check state locally and use S256 for PKCE; on cancellation return to sign-in without exchanging. Consume transactions once server-side, reserve PKCE codes for the transaction window, and track token `jti` (or `sub`, `nonce`, `iat`) until token expiry to reject replay.

Only an existing Google `sub` link allows sign-in. An email match alone never links, regardless of verification. After `ACCOUNT_LINK_REQUIRED`, sign in with existing Courtside credentials and start a fresh link authorization from account settings. Web uses `POST /auth/google/link/start` with an allowlisted Origin and a session-bound CSRF token, then navigates to the returned Google authorization URL. The callback still validates state and accepts only the active cookie session for the account bound into the OAuth cookie. Mobile uses `POST /auth/google/mobile/start` with `intent=link`, then `POST /auth/google/link` with the fresh nonce and an active session for the same account; the default sign-in nonce cannot link. Both reject a Google sub owned by another account and leave the current session unchanged. Users can retry Google sign-in after linking.

New users receive a signed HttpOnly `__Host-courtside-google-pending` cookie or mobile `pendingToken`, not an account or session. Consume it atomically with account creation. Revoke it and purge pending records and prefill immediately on under-13 or underage coach denial, and automatically at the 10-minute expiry. Apply the [non-future UTC birth-date rules](../api/phase-1-2-design.md), require a player or coach role and acceptance of the current published Terms/Privacy version, and store that version with `acceptedTermsAt`. Never persist or log the birth date; retain only `age_screened_at` and `is_minor` from screening. Default profile, participation and location settings to private for ages 13–17. Browser registration uses the pre-session CSRF token.

On native mobile, store bearer session tokens and any pending registration token that needs to survive app restarts in `expo-secure-store`, never in `AsyncStorage`, URLs or logs. Rotate the session on sign-in and revoke it on logout; revoke sessions established via the Google link when that link is removed.
