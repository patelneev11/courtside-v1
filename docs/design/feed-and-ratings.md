# Feed and Ratings

Player app on Web and mobile: Phase 3–4 posts, private sessions, Courtside Elo, leaderboards and safety, plus activity challenges per ADR 0010 and the [PR #73 contract](https://github.com/patelneev11/courtside-v1/pull/73). Read the [shared conventions](README.md), [Phase 3–4 OpenAPI contract](../api/openapi.yaml) and [ADR 0007](../adr/0007-courtside-rating.md). Challenges do not require a Strava integration or add wearable setup to this screen.

## Navigation

Add **Feed** when Phase 4 ships, using the [player navigation](book-and-profile.md#navigation). Offer "New post", "Log a session" and "Leaderboards". Rating history lives in **Profile**. Keep feed scroll position on Back. Use "Load more" for a returned `nextCursor`; announce added items and keep focus on the control, or move it to the first added item if the control disappears.

### Challenges & Leaderboards tab

The target [player shell](product-shell.md) puts **Challenges**, **Activity** and **Leaderboards** together without mixing private logs into community activity. Keep the existing Feed and Elo leaderboards reachable.

- **Challenges:** use `GET /api/v1/challenges` for discovery and `GET /api/v1/challenges/{challengeId}` for detail. Show the returned name, status, scope, window and scoring rule. All windows are UTC and half-open: weekly from ISO Monday to the next Monday, monthly from the first of the month to the first of the next, or custom `[startsAt, endsAt)`. The five types are `court_time_minutes` (whole minutes), `sessions_count` (distinct qualifying sessions of at least 15 minutes), `verified_wins` (distinct played, verified singles or doubles wins), `streak_days` (longest consecutive UTC run of qualifying days), and `club_hours` (qualifying time at the challenge club, rounded once to two decimals).
- **Enrollment and scores:** eligible screened adults join upcoming or active challenges with `POST /api/v1/challenges/{challengeId}/enrollments` and leave with `DELETE /api/v1/challenges/{challengeId}/enrollments/me`. Leaving removes the entry before ranking and paging, even after the window ends. The server scores qualifying, deduplicated activity within the window, scope and enrollment. Use `GET /api/v1/challenges/{challengeId}/leaderboard` for positive scores: highest score, earliest `achievedAt`, highest `verifiedActivityCount`, then lexicographically smallest canonical `playerId`. Render server ordering without re-ranking. `myEntry` is the viewer's eligible ranked score (with its unit, including days for a streak), or null when unranked; it is not an enrollment indicator or goal-progress field. Don't render a goal percentage or substitute zero for null.
- **Challenge privacy:** before ranking and paging, exclude minors, unscreened or unknown-age accounts, non-opted-in players and either-direction blocks; recheck on every page and for `myEntry`. Reuse the separate leaderboard visibility control below. Drive the viewer's Join or Leave action from the caller-only `myEnrollment` on detail and standings, not `myEntry` or public visibility. Show aggregate scores, not underlying activity, location or biometrics.
- **Activity:** use [Feed](#1-feed) cards for authorized posts with a labelled `heart` Kudos action when eligible. Keep private session logging separate. Use relative or formatted dates in normal text; don't surface private session readings or home locations.
- **Leaderboards:** use the [scoped ranking and visibility contract](#4-leaderboards). Put City, Club and Court selectors above the result list. Render rank, initials or authorized avatar, name and rating in `LeaderboardRow`; on wider Web use aligned column labels. Show delta/badge or “You” only when the response authorizes the data and identifies the current user unambiguously; current entries don't include actor identity, delta or badge. Don't make a row actionable without an authorized destination.
- **Web:** use keyboard-operable labelled tabs and responsive result lists. **iOS:** keep scope controls inside safe areas; support Dynamic Type, VoiceOver, 44 × 44 pt and swipe Back. **Android:** respect system insets, TalkBack, font scaling, 44 × 44 dp minimum and system Back. Keep stacked controls and rows readable at large text sizes and announce scope changes without moving focus. Honor reduced motion on all platforms.

| State | Behavior |
| --- | --- |
| Empty | "No active challenges." For a null `myEntry`, "You're not ranked in this challenge." Use each section's own empty copy for activity and rankings. Don't insert sample data. |
| Loading | Keep selection visible. Announce "Loading challenges…", "Loading activity…" or "Loading rankings…" once; don't show fake completion percentages. |
| Error | Keep the current scope and offer "Try again" for transient read errors. Use the private age, scope and eligibility handling below, not a retry loop. |
| Success | Show authorized challenges, scores, posts and rankings in their respective views; announce refreshed content once. |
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

`GET /api/v1/leaderboards` returns `LeaderboardPage` of `LeaderboardEntry`: `rank`, `displayName` and Courtside Singles Elo (`metric`). This is the skill board, not a challenge scoreboard; no challenge score or rank changes Elo. Use labelled scope selectors: **City** (`city` + `state`), **Club** (`clubId`), or **Court** (`clubId` + `courtName`). Rankings use verified play at attributed venues, not the player's home city. Use headings and row labels on mobile and table headers on wide Web. Do not derive ranks, ties, local totals or a viewer row from names.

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
- [ ] Verify all five challenge types, UTC weekly/monthly/custom boundaries, ordered ties, nullable `myEntry`, visibility and blocks on each page, and removal on leave even after closing. Verify that an enrolled but unranked viewer can still leave, and that there are no client-calculated goal progress or Elo changes from challenges.
- [ ] Repeat a block, unblock with a reverse block still active, and report eligible context after blocking without fetching the resource, showing its ID, restoring access or causing a forfeit. Reject reports without the required authorized context.
- [ ] Verify light/dark, 320 px reflow, keyboard, 44 × 44 targets, reduced motion, VoiceOver and TalkBack.
