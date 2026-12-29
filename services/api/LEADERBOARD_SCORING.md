# Leaderboard and challenge scoring (v1)

Only logged, unflagged sessions and confirmed matches contribute. There are no
sample rows, starting points or placeholder standings. An opted-in player with
no qualifying events is not ranked, even after joining a challenge.

| Metric | Calculation |
| --- | --- |
| `courtHours` | Sum of logged session durations, in hours, rounded to 2 decimal places |
| `sessionsCount` | Number of qualifying session logs |
| `confirmedMatches` | One per confirmed match for every participant, including doubles partners |
| `confirmedWins` | One per confirmed match for each member of the winning side |
| `activityScore` | `round2(10 × courtHours + 5 × sessionsCount + 15 × confirmedMatches + 25 × confirmedWins)` |

For example, a 90-minute session and one confirmed win yield 60 points
(15 + 5 + 15 + 25). The session and match are independent contributions.
Forfeits, disputed or pending matches, flagged sessions and health metrics do
not count. Challenges map `court_hours` to hours, `sessions` to session count,
and `skill_score` to the activity score (not an AI rating or Elo).
`matches_won` maps to confirmed wins and `points` uses the awards below.
`rally_streak` is accepted for schema compatibility, but no current source
records verified rally lengths. It returns zero private progress and an empty
leaderboard rather than substituting match or session streaks.

## PostgreSQL points ledger (migration 0006)

| Ledger source | v1 treatment |
| --- | --- |
| `session_logged` | 5 points per qualifying session; the source ID is the session ID. |
| `match_played` | 15 points per participant in a confirmed match; the source ID is the match ID. |
| `match_win` | 25 additional points per winner in a confirmed match. |
| `challenge_completed`, `gauntlet_win` | Existing awards contribute to `points`; this API does not issue automatic bonus awards. A confirmed Gauntlet match still qualifies for ordinary match points. |

New PostgreSQL session logs and competition confirmations write their base
ledger entries when the table exists. Each award is unique per player, source
type and source ID. The `points` metric uses existing base awards attached to
qualifying source records, falls back to the base weights for unledgered
events, and counts standalone awards by their `occurred_at`. For venue-scoped
challenges, a standalone award must carry a matching `club_id`; the ledger
does not identify specific courts. The 10 points per court hour are part of
`activityScore` only: the ledger stores integer event points, not hours.
The API computes activity scores and ranks from source records rather than
the SQL views in migration 0006, whose rolling windows and tie-breakers differ.
On schema 0005, legacy challenges still work; creating challenges with the
new metrics or metadata returns `CHALLENGE_SCHEMA_UNAVAILABLE` until 0006 is
applied.

## When and where activity counts

- **Week:** Monday at 00:00 UTC through now. **Month:** the first day of the UTC
  month at 00:00 through now. **All time:** the Unix epoch through now.
- **Challenge:** from `startsAt` through the earlier of now or `endsAt`. The
  configured dates, not the cadence label, determine the window. Activity
  within that window can count even if it predates joining.
- Endpoints of scoring windows are inclusive. A session must start and end
  inside the window; straddling sessions are not prorated. Matches are credited
  at `confirmed_at`, not when they were scheduled or initially reported.
- Club, city and court boards require a verified venue. PostgreSQL uses the
  venue of a confirmed court booking linked to a session or match (or a
  confirmed lesson linked to a session); only active public clubs qualify.
  A city board combines such clubs in the supplied city and state. Unlinked
  sessions and matches can count toward unscoped challenges, not local boards.
  `POST /api/v1/sessions` accepts an optional `bookingId`: it must identify
  the player's confirmed court booking and enclose the logged interval.

## Ranking and privacy

Rows are sorted by primary score, confirmed wins, court hours and session
count, all descending; then by earliest challenge completion (null last),
then by ascending player UUID. Ranks are sequential, not shared. Completion
is the first qualifying event at which the running (rounded) metric meets
the target. Progress is not capped at the target.

Only screened adult players who have opted in via leaderboard visibility
are ranked. Blocks in either direction between a viewer and a player remove
the row before ranks and pages are assigned. Entries disclose display names
and aggregates, not player IDs, event details or health metrics. Visibility
does not stop someone from tracking their own progress: it remains private
to the joined player. Participant counts are totals, not lists of identities.
Creating or joining requires an adult screening; leaving remains possible
if eligibility changes.

## API

All paths below are relative to `/api/v1` and use the existing authenticated
player routes. Lists accept `limit` and an opaque `cursor`; ranking pages
are live, so intervening activity or privacy changes can move rows.

| Method and path | Behavior |
| --- | --- |
| `GET /leaderboards/scoring` | Machine-readable formula, windows, weights, tie-breakers and privacy rules |
| `GET /leaderboards` | Existing Elo by default. Use `metric=activity_score\|court_hours\|sessions\|confirmed_wins` and `window=week\|month\|all_time` (default `all_time`) for activity. Supply `city` + `state`, or `clubId` with optional `courtName`. The window does not change legacy Elo. |
| `GET /leaderboards/me/visibility`, `PUT /leaderboards/me/visibility` | Read or set the viewer's opt-in (`{ "visible": true }`) |
| `GET /challenges` | Page published challenges, newest start first. Optional filters: `clubId`, `city` + `state`, `cadence`, `metric`, `status=active\|upcoming\|ended\|all` (default `all`), `joined=true\|false`. |
| `POST /challenges` | Create with `title`, `metric`, `target`, `cadence` (`weekly` or `monthly`), `startsAt`, `endsAt`, and optional club or city/state, `description`, `badgeLabel`, and `isPublished` (default true). Returns 201. Unpublished challenges are not visible or joinable. |
| `GET /challenges/:id` | Published challenge, participant count, and viewer membership, progress and completion; unjoined viewers see zero progress and no completion time. |
| `POST /challenges/:id/join` | Join a published upcoming or active challenge (204). Duplicate and ended joins return 409. A challenge is ended at `endsAt`. |
| `DELETE /challenges/:id/join` | Leave (204), even after the challenge ends. An unmatched leave returns 409. |
| `GET /challenges/:id/leaderboard` | Live participant rankings for the challenge metric; includes `progress` and `completedAt`. |

Mutations require an `Idempotency-Key`. Related errors include
`CHALLENGE_NOT_FOUND`, `CHALLENGE_ENDED`, `CHALLENGE_ALREADY_JOINED`,
`CHALLENGE_NOT_JOINED`, and `MINOR_CHALLENGE_RESTRICTED`.
