# Screen specs: shared conventions

These rules apply to every spec in this folder.

| Spec | Covers |
| --- | --- |
| [Marketing](marketing.md) | Approved marketing site and desktop/mobile sign-in entry |
| [Foundation](foundation.md) | Web and mobile sign-up, sign-in and role onboarding |
| [Player product shell](product-shell.md) | Player navigation, hierarchy and responsive layout |
| [Chicago Public Courts](public-courts.md) | Park directory, live conditions, court sessions and matchmaking |
| [Book and Profile](book-and-profile.md) | Courts, coaches, classes, payments, confirmations and player profile |
| [Play and Gauntlet](play-and-gauntlet.md) | Play, leagues, match scheduling, score confirmation and Gauntlet |
| [Feed and Ratings](feed-and-ratings.md) | Challenges, posts, private sessions, Courtside Elo, leaderboards and safety |
| [AI Coach and Classes](ai-coach-and-classes.md) | Clip upload, analysis and feedback, coach class management and payouts |

Sources: [product spec](../spec/courtside.md), [architecture](../architecture.md), [ADRs](../adr/README.md). Use the [OpenAPI contract](../api/openapi.yaml) and [competition, activity and coaching API notes](../api/phase-3-5-design.md) from [PR #24](https://github.com/patelneev11/courtside-v1/pull/24), alongside the auth contract from [PR #11](https://github.com/patelneev11/courtside-v1/pull/11). Shared UI follows [`packages/ui`](../../packages/ui/README.md): primitives from [PR #5](https://github.com/patelneev11/courtside-v1/pull/5), and `Logo`, `Icon`, [typography and motion tokens](../../packages/ui/src/tokens/index.ts) from [PR #37](https://github.com/patelneev11/courtside-v1/pull/37).

For the new flows, follow [PR #73's OpenAPI update](https://github.com/patelneev11/courtside-v1/pull/73) and its ADRs 0009 (AI Coach CV HUD), 0010 (Leaderboards and Challenges), 0011 (Marketing to Product Routing) and 0012 (Chicago Public Courts).

## Components and tokens

Use these from `@courtside/ui/web` (Next.js) and `@courtside/ui/native` (Expo): `ThemeProvider`, `useTheme`, `ScreenContainer`, `Card`, `Text`, `Button`, `Input`, `Badge`, `Alert`, `Modal`, `Sheet`, `Tabs`, `RatingBadge`, `Pill`, `Avatar`, `EmptyState`, `Logo`, `Icon`, `Progress`, `HudCallout`, `LeaderboardRow`. Use `Modal` for dialog patterns and `Sheet` for bottom sheets.

| Use | Value |
| --- | --- |
| Page title (one per screen) | `display` (40/44) or `hero` (56/60) for a prominent title; both are web `h1` |
| Section title / card title | `heading` (28/34, web `h2`) / `subheading` (20/28, web `h3`) |
| Eyebrow above a title | `kicker` (12/16); not a heading |
| Body, field label, helper | `body`, `label`, `caption` |
| UTR, NTRP, Courtside rating, biometric and biomechanical readings | `metric` (JetBrains Mono). Prices, times and dates stay in Inter. |
| Spacing | `xs` 4, `sm` 8, `md` 12, `lg` 16, `xl` 24, `xxl` 32 |
| Radii | `control` 8, `card` 16, `pill` 999 |
| Target size | `minTouchTarget` 44 |
| Colors | `background`, `surface`, `primary`, `accent`, `text`, `textSecondary`, `border`, `error`, `onPrimary`, `onAccent` |
| HUD | `hud.trackingPrimary`, `trackingAccent`, `swingArc`, `calloutBg`, `calloutText`, `calloutBorder`, `scrubberTrack`, `scrubberFill`; Web variables use `--cs-hud-*`. |
| Glass | `glass.surface`, `opaqueSurface`, `border`, `highlight`, `backdropBlur`; Web variables use `--cs-glass-*`. |

Do not hard-code hex values. The app passes `mode="light"` or `"dark"` to `ThemeProvider`, following the system setting.

Use [glass](product-shell.md#dark-mode-glass) only on a sparse shell surface; keep content cards and controls solid. In dark mode use translucency only over dark theme backgrounds, not content that may scroll under it. Use theme text and solid focus colors at full opacity for WCAG AA, not decorative glass borders. For reduced transparency, high contrast or unavailable blur, use `glass.opaqueSurface` without blur; reduced motion disables animated glass effects.

- **Logo:** `full`, `emblem`, `wordmark` or `lockup`; sizes `sm`/`md`/`lg` (36/56/88). The wordmark uses the serif brand stack: Georgia, Iowan Old Style, Times New Roman, serif (system serif on Android).
- **Icon:** `sm`/`md`/`lg` (16/20/24). Decorative by default; pass `accessibilityLabel` only for a standalone meaningful image. Label icon-only buttons on the button itself and keep the shared touch target. The [26-icon registry](../../packages/ui/src/tokens/icons.ts) is `calendar`, `clock`, `mapPin`, `search`, `user`, `users`, `trophy`, `court`, `racquet`, `tennisBall`, `video`, `sparkles`, `check`, `chevronRight`, `chevronDown`, `plus`, `close`, `bell`, `settings`, `arrowRight`, `play`, `pause`, `flame`, `upload`, `heart`, `barChart`.
- **Motion:** use `@courtside/ui/tokens`'s `motion`: `instant` 80, `fast` 150, `normal` 240, `slow` 380, `expressive` 520 ms; `standard`, `emphasize`, `exit`, `spring` easing; `snappy` and `gentle` springs. Web `ThemeProvider` disables its component motion on `prefers-reduced-motion`; custom web motion must honor it too. Native screens must read the platform preference and apply `reducedMotion` (0 ms, linear) explicitly.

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
- **Error:** `Alert variant="error"` next to what failed. For `{error: {code, message, details, requestId}}`, map `code` and recognized `details` to local copy and keep `requestId` for support; never show raw server or provider messages. Keep what the user typed unless the flow requires clearing it. Scoped 404s use the same unavailable view for unknown, non-owned, blocked and otherwise hidden objects, without saying why.
- **Pagination:** use opaque, actor- and filter-bound `nextCursor` values with the same endpoint and filters. `limit` is 1–100 (default 20). Reset when filters or actor change; keep loaded rows if a later page fails.
- **Writes:** cookie-authenticated writes require an allowlisted `Origin` and the session-bound `X-CSRF-Token`. Bearer-authenticated requests are exempt from these CSRF requirements, not from authorization.
- **Retry:** where the operation takes `Idempotency-Key`, reuse the same key for the same actor, operation, target and unchanged request after an interrupted attempt; use a new key for an intentional new attempt or where the API requires it after expiry. The server checks the request fingerprint, rechecks authorization before replay and keeps completed outcomes replayable for at least 24 hours. For `IDEMPOTENCY_IN_PROGRESS`, recover the existing attempt; for `IDEMPOTENCY_CONFLICT`, don't blindly retry. Honor `Retry-After` for `RATE_LIMITED`. Keep private reads and capability URLs out of caches and logs.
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

These additions are still needed; apps should not build their own copies. Names are proposals. On web and native, use the existing `Input` `autoComplete` prop and forwarded ref for autofill and error focus, and `Button.accessibilityLabel` for accessible names. `Text` inherits themed parent foregrounds; it needs a secondary tone for standalone text. Use app-level adapters for local error copy and Stripe branding from shared tokens, not forks of the UI components.

| Addition | Why | Needed for |
| --- | --- | --- |
| `Input`: `inputMode`, password show/hide | Numeric keyboards and password visibility control | Foundation |
| `RadioGroup` (card options) and `Checkbox` | Role choice, player card, filters | Foundation |
| Date of birth field group (shared legend and error) | One labelled group for Month, Day, Year | Foundation |
| `Select` | State, rating band, time filters | Foundation |
| `Button`: selected/pressed state | Time-slot choices | Book |
| `Link` | Accessible in-text and row navigation | Foundation |
| `Text`: secondary tone | Standalone secondary text | Foundation |
| `Skeleton` | Loading placeholders | Book |
| `TextArea` | Labelled multiline text with accessible errors | Feed posts, comments and safety reports |

## Open decisions

Screens must not guess unresolved policy. Where the pilot contract settles behavior, follow it without waiting for future scope.

| # | Question | Owner | Spec behavior until answered |
| --- | --- | --- | --- |
| 1 | Sign-in methods. PR #11 defines email and password and email verification that does not block sign-in. Google is specified in [Sign in](foundation.md#5-sign-in); production OAuth and callback support are not in PR #11. | CEO, Architect | Follow PR #11 for production until Google is supported. Show the Google entry in the prototype only until then. |
| 2 | Is password reset in Foundation? PR #11 has no endpoint; a future one must enforce 12–128. | CEO, Architect | Specified; ship the link only with a working reset endpoint. |
| 3 | Consent and terms wording, including approval of the birth date helper and under-13 copy. | Founder, Security & Privacy | Consent line is a placeholder. |
| 4 | Masters booking fee ("~1–2%"), the peak-hour and class priority rules, and cancellation/refund policy. | Founder | All amounts, windows and policy text come from the API. Nothing is hard-coded. |
| 5 | Split payments: share amounts, deadline, and what happens if a partner does not pay. | CEO, Payments | Split option stays hidden until defined. |
| 6 | Native tier upgrades use store billing (ADR 0004, founder gate). | Founder | Show the current plan only until catalog support and approval; no purchase controls until billing is supported and approved. |
| 7 | Should a refused under-13 applicant be blocked from retrying with another date? PR #11 defines no retry block. | Security & Privacy | No retry link; no device marker is stored. |
| 8 | Accounts created before age screening need a recheck (PR #11 denies them lessons, classes and coach publishing with `AGE_INELIGIBLE`). No recheck endpoint or screen exists. | Architect, Security & Privacy | Not designed. |
| 9 | Settled for the pilot: league enrollment, independent score reports and Gauntlet runs. | Competition, CEO | PR #24 owns placement, match format, review and progression. No waitlist, separate confirm/dispute controls or expiry window in the contract. |
| 10 | Settled for the pilot: screened-adult competition, community sharing and leaderboard opt-in. Future minor participation or consent policy is not approved. | Security & Privacy, Founder | Minors and unscreened players retain private activity and rating history; do not offer public opt-in or reveal participation. |
| 11 | Settled for the pilot: city, club and court rankings use verified venue-attributed play and separate opt-in. | Activity & Social, Competition | Use server-authorized rows and ranks, including any tie handling; do not compute rank or inclusion in the client. |
| 12 | Open: approved clip formats, numeric size/duration limits and tier quotas. | AI, Founder | PR #24 defines admission and retry semantics, not numeric limits or allowance promises. Use approved configuration when available. |
| 13 | Deferred: recurrence, waitlist, edit/cancel, and code redisplay or rotation. | Coach app, Backend, Security & Privacy | PR #24 defines single-occurrence create, a code on invite-only creation and an owner-only confirmed roster. No controls for deferred operations. |
| 14 | Open: payout timing and status explanations per launch region. | Payments, Founder | Show the returned status and dates; do not infer a deposit date or promise arrival. |
