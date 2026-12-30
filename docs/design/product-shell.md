# Player product shell

[Courtside player app - Player app.html](https://app.devin.ai/attachments/5c54accf-2309-4a8b-ae3f-a917e08e7a82/Courtside%20player%20app%20-%20Player%20app.html) is a structural reference, not the final UI. Keep its navigation rail, Home summary and task cards, challenge subtabs, and clip-review workspace. Drop decorative dashboard chrome, repeated shortcuts and hard-coded metrics, profiles, posts, clips and charts. Put match logistics under Play and clip analysis under AI Coach rather than reproducing the prototype's separate Analytics destination.

| Destination | First screen |
| --- | --- |
| Home | One next action or upcoming booking/match card, then secondary shortcuts to available features. |
| Book | Courts, coaches and classes per [Book and Profile](book-and-profile.md). |
| Play | Surface partner matchmaking on Web, iOS and Android alongside leagues, scheduling and results per [Play and Gauntlet](play-and-gauntlet.md). |
| Chicago Public Courts | Real Chicago parks, surface badges, aggregate conditions and open-play runs with capacity, spots remaining, Full and waitlist states. Offer **Find a partner** in park details on Web, iOS and Android per [Chicago Public Courts](public-courts.md). Use **Courts** as the compact label; keep club reservations in Book. |
| Challenges & Leaderboards | Challenge scores, activity with Kudos and scoped Elo rankings per [Feed and Ratings](feed-and-ratings.md#challenges--leaderboards-tab). Use **Challenges** as the compact navigation label. |
| AI Coach | Choose a clip or resume an owned analysis per [AI Coach and Classes](ai-coach-and-classes.md#jarvis-hud). |
| Profile | Player card, rating history and private settings per [Book and Profile](book-and-profile.md). |

This is the target signed-in player shell, not a change to phase gates, eligibility or coach navigation. [Marketing at `/`](marketing.md#routing) stays public and shows **Open App** to `/home` for signed-in visitors. Both clients validate allowlisted relative `next` destinations with a `/home` fallback; deep links still require sign-in for protected screens. Keep [signed-out product screens](foundation.md#flow) free of product navigation.

Use the official Courtside logo unchanged. From the v2 marketing prototype, keep subtle widget highlighting and movement and refined gradients on both Web and native product, plus the pill nav only on native mobile. Do not copy the rest of that prototype.

In Play and Public Courts, match for compatible playstyles and compare like-for-like UTR or Courtside Elo when available. Don't infer missing ratings or convert scales. Park suggestions also require explicit interest in the selected park and opt-in, and follow the server's age, visibility and block rules.

## Layout and hierarchy

- **Web, 1024 px and wider:** labelled left navigation with visible selected state and `aria-current="page"`; main column with one page heading, then page actions, then cards. Use a side panel only for supporting content (e.g. feedback beside video). Follow [shared widths](README.md#layout).
- **Web, 768–1023 px:** retain labelled navigation and stack page content in one centered column. **Under 768 px and native phones:** use one content column and up to five items: Home, Book, Play, Courts and **More**. More opens Challenges, AI Coach and Profile when available. Use text labels, preserve focus/scroll on Back, and keep the destination title visible. Use the web navigation landmark for links; use native navigation semantics and selected state on iOS/Android. Do not require swiping to reach a destination.
- **Pill nav — iOS and Android product only:** keep tab labels and touch targets stationary. Slide the selected pill between tabs using `motion.spring.gentle` from `@courtside/ui/tokens`; avoid bounce and update the semantic selected state immediately. With Reduce Motion or reduced animations, switch the indicator in place with `motion.reducedMotion`, without sliding. Use no pill nav on Web at any width or on Marketing.
- **Cards:** primary task above secondary content, one dominant action per view. Give cards a title and consistent spacing; do not nest cards just to frame a metric. Use shared `ScreenContainer`, `Card`, `Button`, `Tabs`, `EmptyState` and the shared palette in light/dark. Keep dates and prose in Inter; use JetBrains Mono for ratings and measured readings only.
- **Widget motion and gradients — Web, iOS and Android:** use a short highlight and subtle movement on interaction without moving hit targets or shifting layout. Use `motion.duration.fast` with `motion.easing.standard` on Web and `motion.spring.gentle` for native movement; keep the highlight static with reduced motion. Use theme colors for restrained, static gradients on decorative areas only. Keep reading surfaces and controls solid and keep gradients off glass backdrops.
- **iOS:** respect top/bottom safe areas, 44 × 44 pt controls, Dynamic Type, VoiceOver reading order, system swipe Back and Reduce Motion. **Android:** respect system insets, 44 × 44 dp minimum controls, font scaling, TalkBack reading order, hardware/gesture Back and reduced animation preferences. Keep navigation above insets and let titles/actions wrap rather than truncate at large text sizes.
- **Web, iOS and Android:** follow [WCAG 2.1 AA](README.md#accessibility-wcag-21-aa), including 4.5:1 normal text, visible focus/selection that does not depend on color, keyboard navigation on Web, 320 px reflow and reduced motion. Use only filled athletic silhouettes for human form.

## Dark-mode glass

Reserve glass for an edge of the shell that benefits from separation, such as a sticky navigation rail or one court search header. Use `glass.surface` over a stable backdrop, `glass.border` as a decorative 1 CSS px hairline and a subtle top edge in `glass.highlight`. Blur is 16 CSS px in dark mode, 8 in light. No nested glass, gradients behind labels, glow, moving blur, or layered shadows. Content cards, fields, dialogs, HUD readings and other dense or critical information stay solid.

Use theme `text` or `textSecondary` on the glass surface at full opacity; don't use the decorative border for focus or selection. In dark mode, these text colors and the solid focus `border` meet AA over dark theme `background` or `surface`. Use `glass.opaqueSurface` over lighter or variable content (such as photos or scrolling cards) or if the surface needs more than one layer. Use that same solid fallback for increased contrast, reduced transparency, unsupported blur and native surfaces with no verified blur support; in forced colors let system colors draw real borders and focus. Honor reduced motion separately: no animated depth, blur or parallax.

## Aesthetics discussion

Once the founder supplies screenshots, review them with Web and Mobile Engineering. Identify what each reference improves (hierarchy, reading rhythm, focus or depth), then prototype only that principle using Courtside's own palette, type and court geometry. Compare the result in light/dark, at phone widths and with motion/transparency disabled before choosing effects.

| State | Behavior |
| --- | --- |
| Empty | Keep title and navigation. Show a short explanation and one relevant action; no fabricated activity. |
| Loading | Keep the shell stable and announce the destination's loading status once. |
| Error | Show a scoped alert and recovery; keep navigation reachable and follow shared session rules. |
| Success | Render only server-permitted cards and destinations enabled for the release. |
| Locked by tier | Show a clear tier label only after an entitlement response; unreleased features stay hidden. |
