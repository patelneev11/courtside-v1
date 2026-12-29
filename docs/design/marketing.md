# Marketing site

[courtisde_final_marketing.html](https://app.devin.ai/attachments/32d5307e-6c37-47cf-ac67-4b26ccbb710d/courtisde_final_marketing.html) is the approved marketing website at `/`. Preserve its design, content and section links. Add a single, visible header entry: signed-out visitors see **Sign in** linking to [/sign-in](foundation.md#5-sign-in); signed-in visitors still see marketing, with **Open App** linking to `/home` in the same slot. Use a real link with the existing secondary button treatment, leaving **Get on court** as the primary CTA.

| Width | Product entry placement |
| --- | --- |
| Over 1050 CSS px | In the existing header actions, alongside the theme switch and primary CTA. |
| 761–1050 CSS px | Keep it in the compact header actions while preserving the existing navigation and CTA behavior. |
| 760 CSS px and under | Keep the text link visible next to the theme switch, even though the approved CSS hides the horizontal navigation and header primary CTA. Scope any CSS exception to this product entry. |

## Routing

- On Web and native, parse and normalize `next` before matching it to an allowlisted relative product path. Reject absolute and protocol-relative URLs, backslashes and ambiguous encoded separators. Missing or invalid values fall back to `/home`. Authentication, role and entitlement checks still apply at the destination.
- Use `courtside://` for native entry and verified HTTPS links for shareable CTAs. Associate `/sign-in`, `/sign-up` and `/app/*` using iOS Universal Links (`/.well-known/apple-app-site-association`) and Android App Links (`/.well-known/assetlinks.json`). An installed, associated app maps supported paths to screens and requires sign-in before protected screens; otherwise keep the same HTTPS URL in the browser and resolve supported destinations through Web auth. Unknown destinations return not found. Do not force a custom-scheme redirect from the browser or put session tokens or other credentials in links.

## Accessibility and states

- **Desktop Web:** tab to the link in header order, keep visible focus and support Enter. Use the same tab for sign-in; browser Back returns to the marketing page.
- **iOS (Safari):** minimum 44 × 44 pt target, respect safe-area insets, preserve Safari's swipe-back gesture, and allow Dynamic Type/browser text scaling without clipping the label.
- **Android (Chrome):** minimum 44 × 44 dp target, respect system insets, preserve system Back including the edge gesture, and allow font scaling/browser text zoom without clipping the label.
- Follow [shared accessibility conventions](README.md#accessibility-wcag-21-aa) on both mobile platforms and desktop. Verify label contrast and focus in both approved themes and at 320 CSS px, including enlarged text. The new link adds no required motion and honors the system's reduced-motion setting.

| State | Behavior |
| --- | --- |
| Empty | N/A. The approved static content and product entry are present even without an authenticated session. |
| Loading | The link uses normal navigation. The destination owns form loading; no marketing spinner. |
| Error | The browser or product sign-in page handles navigation/network failure. Back returns to a usable marketing page; no change to marketing copy. |
| Success | Sign in opens the product sign-in screen; Open App opens `/home`. The approved content and section links are unchanged. |
| Locked by tier | N/A. Marketing and the sign-in link are public. |
