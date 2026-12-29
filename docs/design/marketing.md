# Marketing site

[courtisde_final_marketing.html](https://app.devin.ai/attachments/32d5307e-6c37-47cf-ac67-4b26ccbb710d/courtisde_final_marketing.html) is the approved marketing website. Keep it as approved: no layout, copy, artwork, typography, color, animation or CTA changes. The sole addition is a visible **Sign in** button in the header actions, linking to the product's [/sign-in](foundation.md#5-sign-in) route on its configured Web origin. Use a real link styled as a button, with the existing secondary treatment, leaving **Get on court** as the primary CTA.

| Width | Sign-in placement |
| --- | --- |
| Over 1050 CSS px | In the existing header actions, alongside the theme switch and primary CTA. |
| 761–1050 CSS px | Keep it in the compact header actions while preserving the existing navigation and CTA behavior. |
| 760 CSS px and under | Keep the text link visible next to the theme switch, even though the approved CSS hides the horizontal navigation and header primary CTA. Scope any CSS exception to **Sign in**. |

- **Desktop Web:** tab to the link in header order, keep visible focus and support Enter. Use the same tab for sign-in; browser Back returns to the marketing page.
- **iOS (Safari):** minimum 44 × 44 pt target, respect safe-area insets, preserve Safari's swipe-back gesture, and allow Dynamic Type/browser text scaling without clipping the label.
- **Android (Chrome):** minimum 44 × 44 dp target, respect system insets, preserve system Back including the edge gesture, and allow font scaling/browser text zoom without clipping the label.
- Follow [shared accessibility conventions](README.md#accessibility-wcag-21-aa) on both mobile platforms and desktop. Verify label contrast and focus in both approved themes and at 320 CSS px, including enlarged text. The new link adds no required motion and honors the system's reduced-motion setting.

| State | Behavior |
| --- | --- |
| Empty | N/A. The approved static content and Sign in are always present; no personalized data. |
| Loading | The link uses normal navigation. The destination owns form loading; no marketing spinner. |
| Error | The browser or product sign-in page handles navigation/network failure. Back returns to a usable marketing page; no change to marketing copy. |
| Success | Open the existing product Sign in screen. The approved content and all other links are unchanged. |
| Locked by tier | N/A. Marketing and the sign-in link are public. |
