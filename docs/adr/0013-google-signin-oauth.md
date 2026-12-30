# 0013 — Google sign-in OAuth

**Status:** Proposed

## Problem

Courtside needs Continue with Google on web and mobile without bypassing age, role or terms requirements for new accounts, or granting access to an existing account based on an unverified email match.

## Options

- **Create accounts at the provider callback:** fewer steps, but creates accounts before Courtside collects and checks eligibility and consent.
- **Separate provider sign-in from registration:** existing users can sign in immediately; new users must complete Courtside registration first.

## Decision

Use the [OpenAPI contract](../api/openapi.yaml) for both clients. Web uses OAuth 2.0 Authorization Code with S256 PKCE, state and nonce. A short-lived HttpOnly cookie binds the browser transaction and the server validates the post-sign-in redirect. Mobile posts a Google ID token or a PKCE authorization code and verifier to the API and receives an opaque bearer session when eligible. The API verifies the Google ID token and requires a verified Google email before resolving the account.

Configure `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the API, with optional `GOOGLE_MOBILE_CLIENT_IDS` for additional mobile token audiences and `GOOGLE_OAUTH_REDIRECT_URI` for the registered web callback URI. Inject the secret from the environment's secret manager; never put it in source code or client bundles.

Resolve an existing Google provider link by `sub` first. Without that link, automatically link only if the normalized email matches a Courtside account whose email is already verified. Never auto-link an unverified matching account; the browser callback redirects to `/sign-in?error=ACCOUNT_LINK_REQUIRED`.

For new users, issue a short-lived, single-use pending credential (an HttpOnly cookie on web, a token on mobile), not an account or session. Before creating the account and starting a session, require the date of birth (at least 13 overall and at least 18 for coaches), a player or coach role, and acceptance of the Terms and Privacy Policy. Browser registration uses the pre-session CSRF token.
