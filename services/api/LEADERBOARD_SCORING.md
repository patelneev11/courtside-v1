# Challenge scoring

The Courtside Singles Elo board remains at `GET /api/v1/leaderboards`.
Challenge scores are separate and never affect Elo.

| Type | Calculation |
| --- | --- |
| `court_time_minutes` | Floor the total qualifying on-court duration divided by 60 seconds. |
| `sessions_count` | Count distinct qualifying tennis sessions of at least 900 seconds each. |
| `verified_wins` | One win per confirmed, non-forfeited match for each winning singles or doubles player. |
| `streak_days` | Longest run of consecutive UTC completion dates with at least one qualifying session. |
| `club_hours` | Club scope only: sum qualifying linked on-court duration, then round hours half up to two decimals. |

Only activity completed during the current enrollment and the half-open UTC
window `[startsAt, endsAt)` counts. Weekly and monthly windows start at Monday
midnight and the first of the month at midnight respectively; custom windows
use their explicit bounds. Sessions use their end time. Matches use the
scheduled end when present, otherwise confirmation (there is no separate
actual completion field). A result is eligible only once it has qualified.

Session inputs come from valid, unflagged tennis logs linked to a confirmed
booking, lesson or match, or provider workout records with current health
consent. A manual log linked to a booking can qualify but is not itself a
provider- or match-verified input. Fitness rows and unlinked manual logs do
not earn challenge credit. Explicitly linked records for the same player
are deduplicated by booking, lesson or match ID; provider source and
external ID are unique in the database. The API does not infer a link
from GPS, time proximity or biometrics.

Rank positive scores by score descending, achievedAt ascending,
verifiedActivityCount descending and canonical player ID ascending.
Replay inputs by the server timestamp at which they qualified (for matching,
confirmation; for sessions, creation or the later eligibility bound).
The timestamp when the final score is first reached is achievedAt.
verifiedActivityCount counts distinct qualifying provider- or match-verified
inputs, including eligible dates or sessions outside the longest streak.

Player discovery requires authentication. Rankings include only screened
adult players opted into leaderboard visibility; either-direction blocks,
leaving, and opt-out remove entries before pagination, including myEntry.
No source record, biometric or private location is returned.

- `GET /api/v1/challenges`: published definitions, filtered by scope, type, window or status.
- `GET /api/v1/challenges/{challengeId}`: definition, scoring rule and tie-break rule.
- `POST /api/v1/challenges/{challengeId}/enrollments`: requires an idempotency key; returns the current enrollment without changing its start on rejoin.
- `DELETE /api/v1/challenges/{challengeId}/enrollments/me`: repeatable; a later enrollment starts fresh.
- `GET /api/v1/challenges/{challengeId}/leaderboard`: ranked page and the viewer's eligible entry, even when it is outside the page.

The API does not publish challenges. PostgreSQL discovery supports the PR #67
canonical metric enum and the legacy aliases `sessions`, `matches_won` and
`court_hours` (club hours for club boards, otherwise court minutes). It
does not expose legacy composite points, skill score or rally-streak rows as
unrelated challenge types. The current schema has no court identifier on a
challenge row; existing persisted definitions therefore cover public, city
and club scopes. The optional migration-0006 points ledger is separate from
challenge ranking: a qualifying booked log earns 5 points, a confirmed match
earns 15 per player and 25 additional per winner. Unlinked logs earn none.
