# Play and Gauntlet

Phase 3, player app on web and mobile: flex leagues, match scheduling, verified singles scores and Gauntlet. Read the [shared conventions](README.md) first. [Architecture](../architecture.md) defines the phase gate; [ADR 0007](../adr/0007-courtside-rating.md) defines which results count for Courtside Elo. Partner matching, Honor Score and playoff rules are not defined here.

## Navigation and access

Add **Play** to player navigation using the same selected state and layout as [Book and Profile](book-and-profile.md#navigation). In Play, use **Leagues** and **Gauntlet** tabs below the player's next action. Back keeps the previous tab and filters. Use one column on phones; on wide web, keep the schedule or bracket in the main column and the next action in the side panel.

Only show the entitlements and actions the API returns. Use the shared tier-lock pattern, with "See plans" only when a catalog exists. A full league, closed entry window or unavailable opponent is not a tier lock. Apply the [minor privacy defaults](feed-and-ratings.md#privacy-for-ages-1317) to names, participants, fixtures and scores. An interactive fixture that would expose a minor's participation stays unavailable until a safety policy is approved.

## 1. Play

Title **Play**. **Your next match** `Card`: event, round or week, permitted opponent name, match status and agreed time and place if set. The primary action reflects the next available step: "Propose a time", "View match" or "Review score". Under it, **Leagues** opens browsing and **Gauntlet** opens the challenge view.

| State | Behavior |
| --- | --- |
| Empty | "No matches yet." Primary "Find a league". Gauntlet remains reachable. |
| Loading | "Loading your matches…" with a decorative skeleton; tabs stay visible. |
| Error | "We couldn't load your matches." with "Try again"; browsing remains available. |
| Success | Show the next match and its next action. |
| Locked by tier | N/A for Play. Show a lock only on a specific API-gated action. |

## 2. Leagues

Title **Leagues**. Filter by city or club and, when provided, division. A league `Card` shows season dates, club or city, registration status, skill band and entry fee if applicable. Detail shows the schedule window, league rules and placement policy. Explain "Your Courtside rating helps place you in a division." The API assigns the division; never infer it or convert UTR/NTRP on the client.

Primary "Join league" when entry is open. For paid entry, review the server quote and entry policy, then use Stripe under [ADR 0004](../adr/0004-payments.md). Do not show membership until the server confirms entry; if pending, show "Confirming your entry" and "Check status", not another payment button.

Joined detail has **Schedule** and **Standings**. Schedule groups pairings by week, with agreed local time or "Time not set", match status and "View match". Standings shows server-provided rank, player label, played matches, wins, losses and any server-provided points and tie labels. Use a table with headers on wide web and labelled rows on narrow screens. Pending, expired or disputed submissions do not appear as verified wins.

| State | Behavior |
| --- | --- |
| Empty | "No leagues match these filters." with "Clear filters". Joined: "Pairings aren't posted yet." / "No results yet." |
| Loading | "Loading leagues…" / "Loading standings…"; on join, "Joining" and block repeat submit. |
| Error | "We couldn't load this league." with "Try again". Entry closed: "Registration ended on {date}." Full: "This league is full." |
| Success | "You're in {league}." with "View schedule". Standings announces refreshed results without taking focus. |
| Locked by tier | If the API gates entry, replace Join with the shared lock; never offer payment. |

## 3. Match scheduling

Title **Schedule match**. Show the event, permitted opponent label and server-provided scheduling window. Propose a date, time and venue with labelled fields; include venue time zone. "Send proposal" does not book a court. When Book can reserve that venue, offer "Book a court" separately. A pending proposal shows who needs to respond; the other player can "Accept time" or "Propose another time". Only the accepted proposal shows as "Scheduled"; an outstanding change does not replace an agreed time until accepted.

| State | Behavior |
| --- | --- |
| Empty | "No time proposed yet." Show the proposal form. |
| Loading | "Loading match…" / "Sending proposal" / "Accepting time". |
| Error | "We couldn't save this time." with "Try again"; keep the entered proposal. If it changed, refresh it and ask the player to review the latest time. |
| Success | "Proposal sent. Waiting for your opponent." or "Match scheduled for {date} at {time}." |
| Locked by tier | N/A for an existing eligible fixture. A safety restriction is not a plan upgrade. |

## 4. Scores and confirmation

Title **Match result**. The reporter enters set scores in labelled inputs, reviews the score summary and presses "Submit score". This counts as the reporter's confirmation. Show **Waiting for confirmation** and the deadline `{date, time}` if provided. The other player sees the submitted scores and can "Confirm score" or "Dispute score"; show the score in the confirmation dialog. Score format and validation come from the API.

- **Confirmed:** "Score confirmed by both players." Show the verified result. Eligible played singles can update Courtside Elo and standings; the client does not predict either.
- **Disputed:** "Score disputed. This result doesn't count while it's in review." Show review status only to authorized viewers. If authorized review verifies the played result, label it "Verified after review", not "Confirmed by both players". No open dispute or forfeit affects Elo.
- **Expired:** "The confirmation window ended. This score wasn't verified." Remove stale confirmation actions. Show resubmission or review only if the API permits it. A corrected result replaces the earlier one when the API publishes it.

| State | Behavior |
| --- | --- |
| Empty | "No score submitted." Show score entry only when reporting is open. |
| Loading | "Loading score…" / "Submitting score" / "Confirming score". Prevent duplicate actions. |
| Error | "We couldn't save this result." with "Try again"; keep the score. If it changed, show the latest result before enabling actions again. |
| Success | Announce the returned state: waiting, confirmed, disputed, expired or verified after review. |
| Locked by tier | N/A. Verification is not a paid feature. |

Read each set with its number and each input with the player label. Announce confirmation and expiry once, not on a countdown.

## 5. Gauntlet

Title **Gauntlet**. **Challenges** shows eligible challenges and incoming invitations, with round or bracket context if provided. Show "Send challenge", "Accept challenge" or "Decline challenge" only on allowed actions. Accept opens the match; scheduling and score verification reuse sections 3 and 4.

**Bracket** shows round headings with match cards in progression order. Each shows permitted player labels, "Opponent not set" for an unfilled slot and a status such as "Waiting for score confirmation" or "Advanced to {round}". The list is the complete view, even if wide web adds visual connectors. Only the API advances a player; a submitted score alone never unlocks the next round.

| State | Behavior |
| --- | --- |
| Empty | "No challenges available." Bracket before publication: "The bracket isn't ready yet." |
| Loading | "Loading Gauntlet…" / "Sending challenge" / "Accepting challenge". |
| Error | "We couldn't update this challenge." with "Try again". Closed challenge: "This challenge is no longer available." Refresh the list. |
| Success | "Challenge sent." / "Challenge accepted." / "Challenge declined." Announce progression when the server returns "Advanced to {round}". |
| Locked by tier | Shared lock only if the API gates the challenge. An unfinished round is not a tier lock. |

## Acceptance checks

- [ ] Join a league and reach the schedule; an unconfirmed paid entry never presents a second charge.
- [ ] Propose and accept a time. Verify both-player confirmation, review, expiry and no Elo change for an open dispute or forfeit.
- [ ] Accept a Gauntlet challenge; the next round appears only after server progression.
- [ ] No fixture or bracket leaks minor participation. Check all states in light and dark, at 320 px, by keyboard and with VoiceOver and TalkBack; bracket and status meaning never depend on color or connectors.

## Open decisions

See [open decisions 9–10](README.md#open-decisions) for competition rules, score review and minor eligibility.
