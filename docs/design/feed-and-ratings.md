# Feed and Ratings

Phases 3–4, player app on web and mobile: text posts, private sessions, Courtside Elo, leaderboards and safety. Read the [shared conventions](README.md), [OpenAPI contract](../api/openapi.yaml) and [ADR 0007](../adr/0007-courtside-rating.md). No wearable setup, Strava connection or community challenges are in this contract.

## Navigation

Add **Feed** when Phase 4 ships, using the [player navigation](book-and-profile.md#navigation). Offer "New post", "Log a session" and "Leaderboards". Rating history lives in **Profile**. Keep feed scroll position on Back. Use "Load more" for a returned `nextCursor`; announce added items and keep focus on the control, or move it to the first added item if the control disappears.

### Challenges & Leaderboards tab

The target [player shell](product-shell.md) keeps the prototype's challenge progress, activity and rankings together, without mixing private logs into community activity. Use three clearly labelled views: **Challenges**, **Activity**, **Leaderboards**. Keep the existing Feed and Leaderboards reachable in Phase 4; community challenge and streak data are not in the current API contract. Do not expose a challenge view with mock data, derive progress from private sessions or add Strava integration to this phase.

- **Challenges:** show one card per eligible server-returned goal with its name, weekly or monthly period, deadline and labelled `Progress` bar with measured progress and goal units in text. Use a labelled streak count (optionally with the decorative `flame` icon); an unknown count is omitted, not zero. No fabricated participants, streaks or milestones. Keep progress private unless expressly returned as authorized community data.
- **Activity:** use [Feed](#1-feed) cards for authorized posts with a labelled `heart` Kudos action when eligible. Keep private session logging separate. Use relative or formatted dates in normal text; don't surface private session readings or home locations.
- **Leaderboards:** use the [scoped ranking and visibility contract](#4-leaderboards). Put City, Club and Court selectors above the result list. Render rank, initials or authorized avatar, name and rating in `LeaderboardRow`; on wider Web use aligned column labels. Show delta/badge or “You” only when the response authorizes the data and identifies the current user unambiguously; current entries don't include actor identity, delta or badge. Don't make a row actionable without an authorized destination.
- **Web:** use keyboard-operable labelled tabs and responsive result lists. **iOS:** keep scope controls inside safe areas; support Dynamic Type, VoiceOver, 44 × 44 pt and swipe Back. **Android:** respect system insets, TalkBack, font scaling, 44 × 44 dp minimum and system Back. Keep stacked controls and rows readable at large text sizes and announce scope changes without moving focus. Honor reduced motion on all platforms.

| State | Behavior |
| --- | --- |
| Empty | For a supported challenge view with no goals: "No active challenges." Use each section's own empty copy for activity and rankings. Don't insert sample data. |
| Loading | Keep selection visible. Announce "Loading challenges…", "Loading activity…" or "Loading rankings…" once; don't show fake completion percentages. |
| Error | Keep the current scope and offer "Try again" for transient read errors. Use the private age, scope and eligibility handling below, not a retry loop. |
| Success | Show authorized goals/progress, posts and rankings in their respective views; announce refreshed content once. |
| Locked by tier | N/A in the current contract. Unreleased challenge data stays hidden, not tier-locked. |

## 1. Feed

`GET /api/v1/feed` returns `FeedPostPage`, newest first: the viewer's private posts and visible community posts by eligible adults. Each `FeedPost` shows author display name, text and date. Use `viewerIsAuthor` for author actions and `viewerHasKudos`, `kudosCount` and `commentCount` for visible community interactions. No automatic match or session cards.

- **New post:** `POST /api/v1/feed` takes `CreateFeedPostInput`: 1–2,000 characters, `private` by default. Only screened adults can choose `community`. Label the field and show who can see the post before "Publish post".
- **Post detail:** `GET /api/v1/feed/posts/{postId}`. If `viewerIsAuthor`, offer "Delete post" with confirmation; `DELETE /api/v1/feed/posts/{postId}` removes the post and its interactions. On success, return to Feed and place focus on the next available item or title.
- **Kudos:** on a visible community post, `PUT /api/v1/feed/posts/{postId}/kudos` adds one per viewer; `DELETE /api/v1/feed/posts/{postId}/kudos` removes it, even if the viewer can no longer add. Show the selected state in text and to assistive tech. Refresh the server counts after the write; don't show a list of people who gave kudos.
- **Comments:** `GET /api/v1/feed/posts/{postId}/comments` returns `FeedCommentPage`, oldest first. `POST /api/v1/feed/posts/{postId}/comments` takes `CreateFeedCommentInput` (1–1,000 characters); show author name, text and time. Only eligible adults can add comments or kudos. Private posts have neither thread nor kudos controls.

| State | Behavior |
| --- | --- |
| Empty | "No posts yet." Offer "New post". A blank composer defaults to private; an empty community thread says "No comments yet." |
| Loading | "Loading posts…" / "Loading comments…" / "Publishing" / "Deleting". Keep loaded content during paging. |
| Error | Keep typed text on failed publish or comment. For `AGE_INELIGIBLE` or `MINOR_SOCIAL_RESTRICTED`, explain sharing limits privately and leave private posting available. `POST_NOT_FOUND`: "This post is unavailable." |
| Success | Show returned posts and comments; announce publish, deletion and changed kudos once. |
| Locked by tier | N/A. Privacy and age restrictions are not upgrades. |

## 2. Activity sessions

`GET /api/v1/sessions` returns `ActivitySessionPage`, newest first; `GET /api/v1/sessions/{sessionId}` opens the owner-only `ActivitySession`. This is private for everyone, including minors and unscreened accounts. On **Log a session**, use `POST /api/v1/sessions` with `CreateActivitySessionInput`: required start and end (end later), optional nonnegative integer distance in meters and calories burned (omitted or null if not measured). Label time zone and units. Do not offer Surface or Notes. Say "Only you can see this session." Saving does not create a feed post, verified match or Elo result.

| State | Behavior |
| --- | --- |
| Empty | "No sessions yet." Offer "Log a session"; optional fields start blank. |
| Loading | "Loading sessions…" / "Saving session". Prevent repeat submit. |
| Error | Tie validation to its field and keep entries. `SESSION_NOT_FOUND`: "This session is unavailable." |
| Success | "Session saved." Open the saved private session or list, not a post. |
| Locked by tier | N/A. |

## 3. Courtside Elo rating

**Courtside rating** in Profile shows the server rating and its `provisional` or `established` confidence in a text `Badge`. Show "Provisional until five rated matches", then "Established" at five. UTR and NTRP are separate self-reported values, not conversions or official ratings.

"View rating history" uses `GET /api/v1/profiles/player/me/rating-history`, owner-only, newest first. `RatingHistoryPage` and `RatingHistoryEntry` expose unrounded Elo, algorithm version, before/after ratings, applied timestamp, rated-match count and confidence. Round only for display; use `Text variant="metric"` for rating and change, not for dates or counts. Link to a [match result](play-and-gauntlet.md#4-scores-and-confirmation) only if the viewer can still read it. The API applies verified played results once and replays authorized corrections. Do not show unresolved disputes or forfeits as rating entries or forecast a rating. If using a chart, keep the same information available as text.

| State | Behavior |
| --- | --- |
| Empty | "No rated matches yet." Keep the returned starting rating; an unavailable rating is not zero. |
| Loading | "Loading rating…" / "Loading rating history…". |
| Error | "We couldn't load your rating history." Offer "Try again" without clearing the Profile card. |
| Success | Show server confidence and applied history, including authorized corrections. |
| Locked by tier | N/A. |

## 4. Leaderboards

`GET /api/v1/leaderboards` returns `LeaderboardPage` of `LeaderboardEntry`: `rank`, `displayName` and Courtside Elo (`metric`). Use labelled scope selectors: **City** (`city` + `state`), **Club** (`clubId`), or **Court** (`clubId` + `courtName`). Rankings use verified play at attributed venues, not the player's home city. Use headings and row labels on mobile and table headers on wide web. Do not derive ranks, ties, local totals or a viewer row from names.

`GET /api/v1/leaderboards/me/visibility` reads the private setting and `PUT /api/v1/leaderboards/me/visibility` takes `LeaderboardVisibilityInput` (`{visible}`). Hidden by default. Only screened adults can opt in, separately from posting; show a labelled "Show me on leaderboards" control to eligible players. Opting out takes effect before ranking/paging and preserves private rating history. Exclude minors, unscreened accounts and blocks in either direction before ranking and pagination.

| State | Behavior |
| --- | --- |
| Empty | "Choose a city, club or court." For an empty returned scope, "No verified results for {scope} yet." |
| Loading | "Loading rankings…" / "Saving visibility". Keep scope and heading visible. |
| Error | `LEADERBOARD_SCOPE_NOT_FOUND`: "This ranking is unavailable." Offer another scope. For `AGE_INELIGIBLE` or `MINOR_LEADERBOARD_RESTRICTED`, explain privately and remove the opt-in action. |
| Success | Announce the refreshed scope or saved visibility, using only visible rows. |
| Locked by tier | N/A. |

## 5. Safety: blocks and reports

Use only a server-authorized context. `POST /api/v1/safety/blocks` takes `SafetyTarget`: `kind` (`profile`, `feed_post`, `gauntlet_run`, `match`) and resource `id`, not an inferred account. Offer "Block player" with confirmation. Repeating a block in its recorded context returns the existing block ID without reopening a hidden target. `GET /api/v1/safety/blocks` lists the caller's own blocks, newest first, with opaque ID, allowed nullable `displayLabel` and creation time. Use "Blocked player" when the label is null. `DELETE /api/v1/safety/blocks/{blockId}` removes only the caller's block; an independent block in the other direction still applies.

Offer "Report" in context. `POST /api/v1/safety/reports` takes `CreateSafetyReportInput`; the same target kinds plus `feed_comment` are permitted. Use a labelled reason selector: `harassment`, `unsafe_conduct`, `inappropriate_content` or `other`, with optional details (up to 2,000 characters). Return only the opaque receipt; reports go to authorized moderation, do not notify the subject, and do not change Elo.

**Report after blocking:** If the current flow already has an authorized target, carry only its kind and ID in the active interaction into a separate "Report" action after the block. Show a generic report form without content, names, a visible ID or a link to the hidden resource. Send that target only in the report request; never fetch the hidden resource, infer a target from the block list or use this context to create a new block. The server permits this report-only path for a match or Gauntlet assignment involving the caller, or an otherwise-visible post or comment by an author the caller blocked. The server still checks participant access and other post/thread privacy rules. No exception for a hidden profile. If the report context is unavailable, don't reconstruct it or ask the user for an ID.

A block in either direction hides affected profiles, feed content, comments, standings, leaderboards and matches before counting, ranking and pagination. Recheck before interactions and match assignment. Refresh affected views without rendering stale hidden content. Unresolved blocked matches go to authorized review, not automatic forfeit.

| State | Behavior |
| --- | --- |
| Empty | "No blocked players." The report form starts with no reason selected. |
| Loading | "Loading blocked players…" / "Blocking" / "Unblocking" / "Sending report". |
| Error | `SAFETY_TARGET_NOT_FOUND`: "This item is unavailable." `BLOCK_NOT_FOUND`: "This block is unavailable." Refresh the list when needed. Keep report text on recoverable submission errors. |
| Success | "Player blocked." / "Block removed." / "Report sent." Do not imply that unblocking grants access or that a report decides a result. |
| Locked by tier | N/A. |

## Privacy for ages 13–17

Follow [Foundation](foundation.md#accounts-for-ages-1317). Age screening is server-owned; never expose screening evidence or identify an unavailable item as a minor's. Minors and unscreened accounts retain private sessions, posts and rating history, but cannot post to community, add kudos/comments, opt in to rankings or participate in screened-adult competition. Do not infer guardian consent from sign-up or offer a public opt-in control to minors. Enforce privacy on direct links, stale reads, count summaries and match associations as well as lists. Keep session metrics and home locations out of social and ranking projections.

## Accessibility

Follow [WCAG 2.1 AA conventions](README.md#accessibility-wcag-21-aa). Use labelled visibility, report and kudos controls, visible keyboard focus and 44 × 44 targets. Announce state in text, not just icon or color. Dialogs return focus to the opener or a stable control if the item was removed.

## Acceptance checks

- [ ] Publish a default-private post and an adult community post. Check text bounds, post deletion, one kudos per viewer, withdrawal after lost add eligibility, comment order and scoped unavailable views.
- [ ] Save and reopen a private session as a minor or unscreened player. Validate time order, optional distance/calories, and no public post or rating change.
- [ ] Verify provisional, fifth rated match, correction and empty/unavailable history. Check city, club and court filters, separate opt-in/out and no minor, unscreened or blocked rows.
- [ ] Verify the tab does not show sample cards or calculate streaks from private logs; when challenge data is enabled, test weekly/monthly progress, unknown streaks and independent empty/error states.
- [ ] Repeat a block, unblock with a reverse block still active, and report eligible context after blocking without fetching the resource, showing its ID, restoring access or causing a forfeit. Reject reports without the required authorized context.
- [ ] Verify light/dark, 320 px reflow, keyboard, 44 × 44 targets, reduced motion, VoiceOver and TalkBack.
