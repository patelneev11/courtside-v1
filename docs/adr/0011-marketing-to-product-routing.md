# 0011 — Marketing to product routing

**Status:** Proposed — founder and security gates

## Problem

The web root currently redirects to sign-in, so visitors cannot browse the marketing landing page. Web and native users need a predictable way to enter the product from the same links.

## Options

- **Redirect everyone at the root:** simple, but hides public marketing.
- **Keep marketing public and link to product entry paths:** works without an installed app and preserves a single route for each intent.

## Decision

Serve the public marketing page at `/` by replacing the root redirect in `apps/web/next.config.ts`. Preserve section links in the marketing reference. Unauthenticated product CTAs link to `/sign-in` or `/sign-up`, optionally with `plan=qualis|masters|grand_slam` and `next=/home`. A plan is a hint, not a purchase or entitlement. Authenticated visitors still see marketing, with an **Open App** CTA to `/home`.

Both clients accept only internal product paths for `next`. Decode and normalize before matching; reject malformed encodings, ambiguous encoded separators, backslashes, CR/LF and other control characters (including encoded forms such as `%0d` and `%0a`), and decoded scheme prefixes such as `javascript:` and `data:`. Require exactly one leading slash and a second character other than slash or backslash. Match only these exact path prefixes, each at a path segment boundary: `/home`, `/book`, `/play`, `/challenge`, `/public-courts`, `/ai-coach`, `/analytics`, `/profile` and `/coach`. If invalid or unavailable on that platform, use `/home`. Authentication, role and entitlement checks still apply.

Use `courtside://` for native entry and verified HTTPS links for shareable CTAs. Associate `/sign-in`, `/sign-up` and `/app/*` using iOS Universal Links (`/.well-known/apple-app-site-association`) and Android App Links (`/.well-known/assetlinks.json`). When installed and associated, the app maps those paths to its corresponding screens, requiring sign-in before protected screens. Otherwise the same HTTPS link works in the browser, with supported `/app/*` destinations resolved through web auth and unknown destinations returning not found. Do not force a custom-scheme redirect from the browser or put tokens in links. Both clients reuse `/api/v1/auth/*`; web keeps first-party session cookies and native uses its existing session transport.

**Founder gate:** Approve CTA destinations and production domains. **Security gate:** Verify web and native destination validation and domain ownership; test installed/uninstalled app and signed-in/signed-out flows before rollout.
