# Feed and Ratings

Phases 3–4, player app on web and mobile: activity feed, court sessions, Courtside Elo and city and club leaderboards. Read the [shared conventions](README.md) first. [Architecture](../architecture.md) makes Courtside the source for activity; [ADR 0007](../adr/0007-courtside-rating.md) governs ratings. This spec does not cover wearable setup or community challenge rules.

## Navigation

Add **Feed** when Phase 4 ships, using the player navigation in [Book and Profile](book-and-profile.md#navigation). Under the title, show "Log a session" and "Leaderboards". The rating card lives in **Profile**, with a link to private rating history. Match entries link to [Match result](play-and-gauntlet.md#4-scores-and-confirmation) only if the viewer has access. Keep the feed's scroll position when returning from a card.

## 1. Feed

Title **Feed**. Show newest activity first, one `Card` per server-authorized item. Keep the feed in one column on mobile, with the log action before the stream; wide web can put shortcuts in the side panel.

| Card | Contents |
| --- | --- |
| Match result | Permitted player labels, date, verified set scores and a "Verified" `Badge`. Never post pending scores, dispute details, forfeits or expired submissions as verified results. |
| Court session | Permitted player label, date, recorded duration and surface when visible. Private notes do not appear on shared cards. No exact venue unless the API permits it for that viewer. |

Use "Load more" if more results are available. Announce the number of items added; keep focus on the control unless it disappears, then move to the first newly loaded item. Do not insert new cards above a focused item without a user action.

| State | Behavior |
| --- | --- |
| Empty | "No activity yet." Primary "Log a session". |
| Loading | "Loading activity…" with decorative skeletons. |
| Error | "We couldn't load activity." with "Try again". If a later page fails, keep the loaded cards. |
| Success | Show only authorized cards. The player can see their own private activity. |
| Locked by tier | N/A for basic activity. Privacy is not a tier lock. |

## 2. Log a session

Title **Log a session**. Fields: Date, Court time (duration in minutes), Surface (optional) and Notes (optional). Use the API's accepted values and limits. Notes are private to the player. Show the visibility about to apply before "Save session"; never publish just because a session was saved. A log is not a verified match and does not affect Elo or verified match rankings.

Courtside saves the session independently of any integration. Show no Strava connection prompt in v1. If optional Strava sync is approved later, ask for consent separately and show its status separately; a failed sync never undoes or blocks a Courtside save.

| State | Behavior |
| --- | --- |
| Empty | Blank form apart from the default date. Helper: "Enter how long you played." |
| Loading | "Saving session"; prevent repeat submission. |
| Error | "Enter court time in minutes." on an invalid duration. Save failure: "We couldn't save your session." with "Try again"; keep entries. |
| Success | "Session saved." Return to Feed with the new item visible to the player. |
| Locked by tier | N/A. Manual logging is not gated. |

## 3. Courtside Elo rating

The **Courtside rating** `Card` in Profile shows the rounded Elo with `Text variant="metric"`, and a "Provisional" or "Established" `Badge`. Read the value with its full label and confidence. UTR and NTRP, if set, are separate `metric` values labelled "Self-reported UTR" and "Self-reported NTRP"; never imply that they are official, converted or synced.

- **Provisional:** "Starting rating" and "Provisional until five rated matches." Show "{count} of 5 rated matches" from the API. The starting rating comes from the confirmed pilot skill band, or 1500 when no band is selected, per ADR 0007. It is not an official rating conversion.
- **Established:** "Established after five rated matches." This is a confidence label, not a promise of precision.
- **History:** "View rating history" opens a chronological list with date, eligible result and rating change. A visual trend is optional; its values remain available in the list. Only rating values and changes use `metric`: dates, scores and counts remain in Inter. The API rates played singles confirmed by both players or verified by authorized review, excludes forfeits and open disputes, and replays corrections. Never forecast or recalculate Elo in the UI.

| State | Behavior |
| --- | --- |
| Empty | If history is empty, show the provisional value if available and "No rated matches yet." If no rating is returned, show "Rating not available", not zero. |
| Loading | "Loading rating…" / "Loading rating history…". |
| Error | "We couldn't load your rating." with "Try again". A history error does not erase the loaded card. |
| Success | Show the server-provided confidence and history. |
| Locked by tier | N/A for the player's own rating and history. |

## 4. Leaderboards

Title **Leaderboards**. **City** and **Club** tabs, with a labelled selector for the chosen scope. Show rank, eligible player label, and the server-defined verified result summary. If the API returns Courtside Elo, label it and render the rating with `metric`. Display only server-authorized entries and verified played match scores; sessions and pending or disputed results do not count. Do not compute ranks or resolve ties in the client.

Use a table with headers on wide web and labelled rows at narrow widths. Use a text "You" label for the current player when their row is returned. Do not place hidden or ineligible rows in the accessibility tree or expose them through totals, drill-downs or links.

| State | Behavior |
| --- | --- |
| Empty | "No verified results for {city or club} yet." A missing scope shows "Choose a city or club." |
| Loading | "Loading rankings…"; keep tabs and scope visible. |
| Error | "We couldn't load rankings." with "Try again". |
| Success | Show authorized ranks; announce the scope and result count after a filter change. |
| Locked by tier | N/A. A private or ineligible entry is never an upgrade prompt. |

## Privacy for ages 13–17

Follow [Foundation](foundation.md#accounts-for-ages-1317) and the age-screening contract in [PR #11](https://github.com/patelneev11/courtside-v1/pull/11). `isMinor` is server-owned. The profile and feed are private by default. A minor can see their own activity and rating, but others do not see their participation, age or a minor label. No public leaderboard entry or public opt-in control. A public profile, feed, leaderboard, notification or shared link must not expose a minor's participation, including indirectly through opponent details, location and activity timing.

The API must enforce these rules for each viewer, including direct links and stale data after a visibility change. The client renders only permitted data, never hides it merely with styling. For the account owner, explain "Your activity is private." For other viewers, return the same unavailable view as other inaccessible items, without disclosing why. Guardian consent, competition eligibility and any future public opt-in are open policy decisions; do not simulate consent with a checkbox or treat signup as permission to share.

## Acceptance checks

- [ ] Log a session and find it in Feed without any connected app. Invalid duration and save failure retain input.
- [ ] Verify provisional, fifth rated match, correction and empty history against API fixtures; neither a log nor an unresolved score changes Elo.
- [ ] Verify city and club filters, empty and error states, and non-disclosure of a minor's activity in lists, scores, links and announcements.
- [ ] Check light and dark, 320 px, keyboard, VoiceOver and TalkBack. Status, rank and confidence are legible without color.

## Open decisions

See [open decisions 10–11](README.md#open-decisions) for privacy policy and the ranking contract.
