# Marketing site

[courtisde_final_marketing.html](https://app.devin.ai/attachments/32d5307e-6c37-47cf-ac67-4b26ccbb710d/courtisde_final_marketing.html) is the approved marketing website at `/`. Keep its layout, sections, existing content and original Courtside logo intact. Never redraw, replace or animate the logo. Retain the single product entry specified below. From `courtside_v2_athlete_os_marketing.html`, carry over only widget highlighting and movement, and gradients. Add Public Courts and matchmaking within the existing Play section. Do not bring over the pill nav or replace the existing navigation, layout or sections.

- **Widget highlighting and movement:** highlight an existing widget on interaction and use a short, subtle transform that doesn't shift layout. Use `motion.duration.fast` and `motion.easing.standard` from `@courtside/ui/tokens`. Keep keyboard focus visible and leave the highlight static under `prefers-reduced-motion`.
- **Gradients:** use the original palette on existing decorative surfaces only. Keep copy and controls legible throughout the gradient in both themes; fall back to the original solid surface where contrast would drop. Do not change artwork or add gradient motion.
- **Public Courts + matchmaking:** in the existing Play & Courtside Elo section (`#play`), add a compact entry to [Chicago Public Courts](public-courts.md). Use the public directory API for real Chicago park names, surfaces and aggregate conditions; show **No recent check-ins** when there is no current report. Explain that open-play runs count the host, cap singles at two and doubles at four, and offer a waitlist when full. Explain that Courtside can match eligible players by playstyle and comparable UTR or Courtside Elo. Link to the product for spots remaining, joining and partner recommendations; the runs and matchmaking APIs require screened-adult eligibility, so never expose live run capacity, recommendations or identities on the public page. Keep the existing sign-in flow and show no sample parks, conditions or players.

Signed-out visitors see **Sign in** linking to [/sign-in](foundation.md#5-sign-in); signed-in visitors still see marketing, with **Open App** linking to `/home` in the same header slot. Use a real link with the existing secondary button treatment, leaving **Get on court** as the primary CTA.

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
