# Play and Gauntlet

Phase 3, player app on web and mobile: flex leagues, match scheduling, verified singles scores and Gauntlet. Read the [shared conventions](README.md), [OpenAPI contract](../api/openapi.yaml) and [ADR 0007](../adr/0007-courtside-rating.md). Partner matching, Honor Score and playoff rules are out of scope.

## Navigation and access

Add **Play** to player navigation. Keep the previous tab and filters on Back. On phones use one column; on wide web put the schedule in the main column and the next action beside it. Follow the [minor privacy rules](feed-and-ratings.md#privacy-for-ages-1317). Competition participation requires a screened adult player. For `AGE_INELIGIBLE` or `MINOR_COMPETITION_RESTRICTED`, explain the restriction privately and leave discovery available. Neither age nor availability is a tier lock.

## 1. Play

`GET /api/v1/play` returns `PlayOverview` with links to leagues, matches and Gauntlet runs, even for ineligible players. It does not return a match. For eligible players, use the [match list](#3-match-scheduling) to show the next assigned match with permitted opponent name, returned status and agreed time if set. Keep **Leagues** and **Gauntlet** reachable independently of the match list.

| State | Behavior |
| --- | --- |
| Empty | "No matches yet." Offer "Find a league". For ineligible players, omit the match card and keep discovery. |
| Loading | "Loading Play…" or "Loading your matches…"; keep navigation visible. |
| Error | "We couldn't load Play." or "We couldn't load your matches." Retry only the failed read. |
| Success | Show the returned entry points and the next match when available. |
| Locked by tier | N/A. |

## 2. Leagues

`GET /api/v1/leagues` returns `LeaguePage` of published leagues. Use manual city and state filters only, not device location, club or division filters. Cards show name, city/state, season dates and fee/currency. `GET /api/v1/leagues/{leagueId}/divisions` returns `DivisionPage` (IDs and names, no members). `GET /api/v1/leagues/{leagueId}/divisions/{divisionId}/standings` returns `DivisionStandingPage` only to eligible members of that division: `rank`, `displayName`, `wins`, `losses`. Use table headers on wide web and labelled rows on narrow screens. Do not infer ranks, Elo, ties or wins.

"Join league" calls `POST /api/v1/leagues/{leagueId}/enrollments`. The server assigns the division using Courtside Elo and enforces timing, capacity and one active enrollment per player per league. Format the returned quote from currency and minor units, and use Stripe test mode for any required payment. `GET /api/v1/leagues/{leagueId}/enrollments/{leagueEnrollmentId}` is the owner-only recovery read; after an interrupted payment, check the existing enrollment rather than paying again.

If the initial join response was lost, replay the same POST with the original `Idempotency-Key` to recover its outcome and, on success, the private enrollment `Location`. Then read that enrollment for current status. Do not use a new key or start another enrollment to recover the first.

- `LeagueEnrollment.status`: `pending`, `confirmed`, `failed`, `cancelled`. Only confirmed means the player has a place and any payment is complete; `divisionId` can be null.
- `paymentState`: `not_required`, `requires_action`, `processing`, `succeeded`, `failed`, `canceled`, `refunded`. Follow returned `paymentAction` when required. For processing, say "Confirming your entry" and offer "Check status", not another payment. Use `retryable` with status, nullable `failureReason` and nullable `paymentAction` to distinguish resuming a pending attempt from starting a fresh one after terminal failure.
- `LEAGUE_ENROLLMENT_CONFLICT`: recover the existing attempt if known; do not create another. `LEAGUE_ENROLLMENT_UNAVAILABLE`: "League entry is unavailable." A full league returns this before any enrollment or payment; no waitlist or auto-promotion. `BOOKING_PROVIDER_UNAVAILABLE`: payment is unavailable; recover first if interrupted. Use the same unavailable view for `LEAGUE_NOT_FOUND`, `DIVISION_NOT_FOUND` or `LEAGUE_ENROLLMENT_NOT_FOUND` in the affected view.

| State | Behavior |
| --- | --- |
| Empty | "No leagues match these filters." Offer "Clear filters". For empty standings, "No results yet." |
| Loading | "Loading leagues…" / "Loading standings…" / "Joining". Prevent repeat submit. |
| Error | Show the error beside the failed action; keep filters and any existing payment state. |
| Success | Announce confirmed enrollment and show the assigned division when returned. The player's fixtures are in the match list. |
| Locked by tier | N/A. Closed or full entry is not a plan restriction. |

## 3. Match scheduling

`GET /api/v1/matches` returns `SinglesMatchPage`; `GET /api/v1/matches/{matchId}` returns `SinglesMatch`. Show only participant-visible league and Gauntlet fixtures. The screen title is **Schedule match**. Show the permitted opponent label and agreed start and end, if set. Do not show opponent contact details, private schedules or home locations.

"Send proposal" calls `POST /api/v1/matches/{matchId}/schedule` with `ProposeMatchScheduleInput`: `startsAt`, `endsAt` (strictly later), and optional `bookingId` of a confirmed court booking owned by the proposer and covering that time. The opponent never sees the booking ID or details. Label start/end and time zone. A proposal neither reserves a court nor replaces an agreed time; use [Book](book-and-profile.md#1-courts) separately. Only the other participant can "Accept time": `POST /api/v1/matches/{matchId}/schedule/accept` with `AcceptMatchScheduleInput.proposalId` for the current proposal. While scheduling remains open, "Propose another time" replaces a pending proposal; it does not accept it.

| State | Behavior |
| --- | --- |
| Empty | "No time proposed yet." Show the form when scheduling is open. |
| Loading | "Loading match…" / "Sending proposal" / "Accepting time". |
| Error | `MATCH_STATE_CONFLICT`: refresh and ask the player to review the latest time; don't replace an accepted time. `MATCH_NOT_FOUND`: "This match is unavailable." Other save errors retain the input. |
| Success | "Proposal sent. Waiting for your opponent." or show the returned agreed time. |
| Locked by tier | N/A. |

## 4. Scores and confirmation

Title **Match result**. After play, each participant submits one independent report using `POST /api/v1/matches/{matchId}/score-reports`. `ReportMatchScoreInput.sets` takes 1–5 ordered `MatchSetScore` entries, each with nonnegative integer `playerAGames` and `playerBGames` in that order. The server validates the configured format and winner. Label each input by set number and player; show a review summary before "Submit score". Do not prefill a second report from the first or let either participant overwrite a report.

| Match status | What to show |
| --- | --- |
| `unscheduled`, `scheduled` | No verified result. Offer score entry only when reporting is available after play. |
| `awaiting_confirmation` | "Waiting for the other score report." The other player enters their own score. |
| `disputed` | "The score reports differ. This result does not count while in review." No player dispute or review mutation. |
| `confirmed` | Show verified sets and use `MatchResult.resolution`: `dual_confirmation` → "Both score reports match"; `authorized_review` → "Verified after review". |
| `forfeited` | "Match forfeited." `resolution: forfeit` has no verified sets and does not count for Elo. |

No separate confirm/dispute button, deadline or expiry action. Only verified played results can affect Elo; the client does not predict the rating or standings.

| State | Behavior |
| --- | --- |
| Empty | "No score submitted." Show score entry only when reporting is open. |
| Loading | "Loading score…" / "Submitting score". Prevent duplicate actions. |
| Error | Keep the entered score on validation failure. On `MATCH_STATE_CONFLICT`, refresh and show current status before offering any action. Use the same unavailable copy for `MATCH_NOT_FOUND`. |
| Success | Announce the returned status once without moving focus. |
| Locked by tier | N/A. |

## 5. Gauntlet

Title **Gauntlet**. `GET /api/v1/gauntlet/runs` returns the owner-only `GauntletRunPage`; `POST /api/v1/gauntlet/runs` starts matching. `GET /api/v1/gauntlet/runs/{gauntletRunId}` returns `GauntletRun` with status, nullable `currentMatchId` and `completedMatches`. Show "Looking for a match" for `matching`, "Run in progress" for `in_progress`, "Run completed" for `completed`, and "Run canceled" for `cancelled`. Show "View match" only for a returned current match; use the same scheduling and reporting screens. Do not promise an opponent, show candidate details, accept or decline invitations, or build a bracket from the projection.

Only one run can be active. Offer "Cancel search" with `POST /api/v1/gauntlet/runs/{gauntletRunId}/cancel` only while unmatched and `matching`; it cannot cancel an assigned match. The server advances the run after verified outcomes, not from the fact that a score was sent.

| State | Behavior |
| --- | --- |
| Empty | "No Gauntlet runs yet." Offer "Start a run" to eligible players. |
| Loading | "Loading Gauntlet…" / "Starting run" / "Canceling search". |
| Error | `GAUNTLET_RUN_ACTIVE`: refresh and show the existing run. `GAUNTLET_RUN_STATE_CONFLICT`: refresh; do not cancel an assigned match. `GAUNTLET_RUN_NOT_FOUND`: "This run is unavailable." |
| Success | Show the run status and completed-match count. Announce new assignments once. |
| Locked by tier | N/A. |

## Safety and accessibility

From a visible opponent profile, a participant-visible match or an owned run with an assigned opponent, offer the [Block and report actions](feed-and-ratings.md#5-safety-blocks-and-reports) using `profile`, `match` or `gauntlet_run` context. If a block hides a match or assignment, an existing participant can use the separate report-only handoff, not a new block or a link back to the fixture. Never disclose a blocked opponent, location or hidden match ID. Don't turn a block into a forfeit.

Follow [WCAG 2.1 AA conventions](README.md#accessibility-wcag-21-aa). Pair status colors with text, use visible labels for dates, time zone and score inputs, and keep actions keyboard reachable with 44 × 44 targets. Announce schedule, score and run changes once. Keep focus on a stable control after refresh; if a dialog closes, return focus to its opener or the next available control.

## Acceptance checks

- [ ] Browse Play and published leagues as an ineligible player without exposing fixtures or participation controls. As an eligible player, test empty and invalid filters, private standings, full league, duplicate enrollment, lost join response and interrupted sandbox payment recovery without a second enrollment or charge.
- [ ] Propose a time with and without a court booking; confirm no booking details reach the opponent. Reject a stale proposal without replacing the accepted time.
- [ ] Submit matching and differing independent reports; verify conflict, authorized review and forfeit copy, and no Elo change for an open dispute or forfeit.
- [ ] Start one Gauntlet run, cancel an unmatched run, then verify a matched run can't be canceled and a blocked assignment isn't exposed.
- [ ] Verify block/report context, same unavailable view for hidden and missing objects, and no automatic forfeit.
- [ ] Verify light/dark, 320 px reflow, keyboard, 44 × 44 targets, reduced motion, VoiceOver and TalkBack.
