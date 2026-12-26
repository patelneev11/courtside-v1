# Screen specs: shared conventions

These rules apply to every spec in this folder.

| Spec | Covers |
| --- | --- |
| [Foundation](foundation.md) | Web and mobile sign-up, sign-in and role onboarding |
| [Book and Profile](book-and-profile.md) | Courts, coaches, classes, payments, confirmations and player profile |
| [Play and Gauntlet](play-and-gauntlet.md) | Play, leagues, match scheduling, score confirmation and Gauntlet |
| [Feed and Ratings](feed-and-ratings.md) | Activity, court sessions, Courtside Elo, leaderboards and minor privacy |
| [AI Coach and Classes](ai-coach-and-classes.md) | Clip upload, analysis and feedback, coach class management and payouts |

Sources: [product spec](../spec/courtside.md), [architecture](../architecture.md), [ADRs](../adr/README.md). `packages/ui` names match [PR #5](https://github.com/patelneev11/courtside-v1/pull/5), which was not merged when these specs were written. Re-check them if it changes. Auth fields, limits and error codes follow the API contract in [PR #11](https://github.com/patelneev11/courtside-v1/pull/11), also not merged.

## Components and tokens

Use these from `@courtside/ui/web` (Next.js) and `@courtside/ui/native` (Expo): `ThemeProvider`, `useTheme`, `ScreenContainer`, `Card`, `Text`, `Button`, `Input`, `Badge`, `Alert`.

| Use | Value |
| --- | --- |
| Page title (one per screen) | `Text variant="display"` (web `h1`) |
| Section title / card title | `heading` (`h2`) / `subheading` (`h3`) |
| Body, field label, helper | `body`, `label`, `caption` |
| UTR, NTRP, Courtside rating, biometric and biomechanical readings | `metric` (JetBrains Mono). Prices, times and dates stay in Inter. |
| Spacing | `xs` 4, `sm` 8, `md` 12, `lg` 16, `xl` 24, `xxl` 32 |
| Radii | `control` 8, `card` 16, `pill` 999 |
| Target size | `minTouchTarget` 44 |
| Colors | `background`, `surface`, `primary`, `accent`, `text`, `textSecondary`, `border`, `error`, `onPrimary`, `onAccent` |

Do not hard-code hex values. The app passes `mode="light"` or `"dark"` to `ThemeProvider`, following the system setting.

`Button`: one `primary` per view; `secondary` for alternatives; `ghost` for Back, Cancel and text actions.

`ScreenContainer` pads by `xl` and does not scroll or handle safe areas on native. Wrap native screens in the app's safe-area and scroll containers, with keyboard avoidance on forms.

## Layout

| Width | Layout |
| --- | --- |
| Under 768 px (all phones) | One column. The primary action is full width, at the end of the content. |
| 768–1023 px | One column, centered, max 640 px. |
| 1024 px and up | Forms stay 480 px max, centered. Lists and detail use two columns (content, 360 px side panel), max 1120 px. |

Gap between cards is `lg`; between sections, `xxl`.

## States

Every screen lists five states: **empty**, **loading**, **error**, **success** and **locked by tier**. "N/A" means the state cannot occur there.

- **Loading:** keep the title and filters visible. Show a text status ("Loading courts…"), announced once. Skeletons are decorative and hidden from screen readers. A submitting button uses `loading` and changes its label ("Signing in").
- **Error:** `Alert variant="error"` next to what failed. Map stable error codes and recognized structured details to local copy; never show raw provider or server messages. Keep what the user typed unless the flow requires clearing it. Offer a retry only when safe.
- **Offline before submit or during a read:** "You're offline. Check your connection and try again." Button: "Try again". Payment is never queued. If a booking attempt may already have reached the server or Stripe, use [Payment and booking recovery](book-and-profile.md#payment-and-booking-recovery), not the generic retry action.
- **Session expired** (signed-in screens): go to Sign in with "Sign in again to continue.", then return to the same screen. No booking or charge is retried automatically; recover any unresolved attempt before offering a new one.
- **Locked by tier:** only when the API says so. Keep the item visible with a `Badge` naming the tier, one sentence on what it unlocks, and "See plans" only when a catalog exists. Otherwise offer current plan details and a way back. Clients never decide entitlements. Features deferred to v2 are hidden, not locked.

## Copy

Sentence case, plain words, no exclamation marks. Say what happened and what to do next. `{braces}` mark server data. Money is formatted from the quoted currency and minor units. Times use the club's time zone and show its abbreviation when it differs from the device's.

## Accessibility (WCAG 2.1 AA)

### Contrast

Ratios calculated from the PR #5 palette.

| Pair | Day: on background / surface | Night: on background / surface | Allowed use |
| --- | --- | --- | --- |
| `text` | 16.5 / 14.8 | 16.9 / 15.2 | Any text |
| `textSecondary` | 7.2 / 6.4 | 7.3 / 6.6 | Any text |
| `error` | 6.1 / 5.5 | 6.7 / 6.0 | Any text |
| `primary` | 4.0 / 3.6 | 5.7 / 5.1 | Fills, icons, focus and selection marks. **Not body text or small links in day mode.** |
| `border` | 4.7 / 4.2 | 4.9 / 4.4 | Control and card boundaries |
| `accent` | 10.5 / 9.4 | 2.3 / 2.1 | Fills with `onAccent` text. **In night mode, never the only boundary or state cue.** |

`onPrimary` on `primary` is 5.0 (day) and 5.7 (night). `onAccent` on `accent` is 10.5 and 7.4. Links use `text` with an underline.

### Every screen

- **Targets:** every button, field, row, chip, checkbox, link in a list and icon control is at least 44 × 44 px (pt on iOS, dp on Android), with `sm` between neighbors. Links inside a sentence are repeated as, or replaced by, a full-size control when they are the only route.
- **Keyboard (web):** all actions work with Tab, Shift+Tab, Enter and Space, in visual order, with a visible focus ring and a "Skip to content" link where there is navigation.
- **Focus:** on route change, move to the `h1`. On failed submit, move to the first invalid field; if no field is invalid, focus the error summary or alert. Dialogs and sheets trap focus, close with Escape or the platform back action, and return focus to the opener.
- **Names (WCAG 2.5.3):** start the accessible name with the actual visible label text in order, including all parts of a compound label. Append context or put it in an associated description. Use semantic links for navigation (including whole cards) and buttons for slot selection and other actions. Decorative images and icons are hidden.
- **Color:** selection, availability, status and errors always have text or an icon as well.
- **Announcements:** results, errors and status changes use a live region that exists before the text changes (web) or `AccessibilityInfo` / live region (native).
- **Forms:** visible labels; errors in text, tied to their field; autocomplete or autofill type set for personal data; paste allowed.
- **Reflow and text size:** works at 320 px width and 400% zoom without sideways scrolling, at 200% text size and with platform font scaling. Both orientations work.
- **Motion:** honor reduced motion.

## Needed in `packages/ui`

PR #5 does not provide these additions. They are UI/UX work to land before the screens that need them; apps should not build their own copies. Names are proposals. Use the existing `Button.accessibilityLabel` on web and native. `Text` inherits themed parent foregrounds; it needs a secondary tone for standalone text. Use app-level adapters for local error copy and Stripe branding from shared tokens, not forks of the UI components.

| Addition | Why | Needed for |
| --- | --- | --- |
| `Input`: `autoComplete` / `textContentType`, `inputMode`, `ref`, password show/hide | WCAG 1.3.5, moving focus to errors, autofill | Foundation |
| `RadioGroup` (card options) and `Checkbox` | Role choice, player card, filters | Foundation |
| Date of birth field group (shared legend and error) | One labelled group for Month, Day, Year | Foundation |
| `Select` | State, rating band, time filters | Foundation |
| `Button`: selected/pressed state | Time-slot choices | Book |
| `Link` | Accessible in-text and row navigation | Foundation |
| `Text`: secondary tone | Standalone secondary text | Foundation |
| `Dialog` / bottom sheet | Confirm cancel, filters | Book |
| `Tabs` / segmented control | Courts, Coaches, Classes | Book |
| `Skeleton` | Loading placeholders | Book |
| `RatingBadge` | Labelled rating value and confidence, not color alone | Profile, Feed and Ratings |
| `Progress` | Labelled determinate upload progress and indeterminate status on web and native | AI Coach |
| `TextArea` | Labelled multiline notes with accessible errors | Session logging |

## Open decisions

Screens must not guess these. Each needs an answer before the affected part is built.

| # | Question | Owner | Spec behavior until answered |
| --- | --- | --- | --- |
| 1 | Sign-in methods. PR #11 defines email and password (12–128 characters) and email verification that does not block sign-in. Are Apple/Google or magic link ever wanted? | CEO, Architect | Follow PR #11. No social buttons. |
| 2 | Is password reset in Foundation? PR #11 has no endpoint; a future one must enforce 12–128. | CEO, Architect | Specified; ship the link only with a working reset endpoint. |
| 3 | Consent and terms wording, including approval of the birth date helper and under-13 copy. | Founder, Security & Privacy | Consent line is a placeholder. |
| 4 | Masters booking fee ("~1–2%"), the peak-hour and class priority rules, and cancellation/refund policy. | Founder | All amounts, windows and policy text come from the API. Nothing is hard-coded. |
| 5 | Split payments: share amounts, deadline, and what happens if a partner does not pay. | CEO, Payments | Split option stays hidden until defined. |
| 6 | Native tier upgrades use store billing (ADR 0004, founder gate). | Founder | Show the current plan only until catalog support and approval; no purchase controls until billing is supported and approved. |
| 7 | Should a refused under-13 applicant be blocked from retrying with another date? PR #11 defines no retry block. | Security & Privacy | No retry link; no device marker is stored. |
| 8 | Accounts created before age screening need a recheck (PR #11 denies them lessons, classes and coach publishing with `AGE_INELIGIBLE`). No recheck endpoint or screen exists. | Architect, Security & Privacy | Not designed. |
| 9 | League entry and division rules, match format and confirmation window, dispute/review and expiry actions, and Gauntlet entry and progression rules. | Competition, CEO | Render only API-provided rules, windows and actions. No UI-calculated standings or advancement. |
| 10 | Can ages 13–17 participate in interactive fixtures without exposing their participation? What guardian consent or public opt-in, if any, is permitted? | Security & Privacy, Founder | Profiles and feeds stay private. No disclosure to other players, public rankings or opt-in control; no fixture that would expose participation. |
| 11 | Which verified results, eligibility rules and tie handling determine each city or club leaderboard? | Activity & Social, Competition | Use only server-authorized rows and ranks. No client ranking or score inclusion rules. |
| 12 | What clip formats, size/duration limits, tier quotas and retry quota effects are approved? | AI, Founder | No numeric limits or quota promises in the client. Upload needs API limits; show only API-authorized actions. |
| 13 | Which recurrence and waitlist operations, roster fields (including any minor-related handling), and class-code lifecycle are supported? | Coach app, Backend, Security & Privacy | Show only approved, API-authorized actions and data. No minor participation in rosters pending approval. |
| 14 | What payout timing and status explanations are approved for each launch region? | Payments, Founder | Show only returned status and dates. Do not estimate deposit timing. |
