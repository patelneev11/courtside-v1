# 0010 — Leaderboards and challenges

**Status:** Proposed — founder and security gates

## Problem

Players need a Strava-like Challenge tab with understandable goals and standings. The activity leaderboard must not expose private activity or change the skill ladder.

## Options

- **Use Strava as the scoring backend:** delegates activity collection but adds a provider dependency and splits verification and privacy policy.
- **Score Courtside-owned records:** preserves one source of truth and lets the founder replay and inspect each result.

## Decision

Build on Courtside activity, without a Strava API dependency in v1. Use validated Courtside session logs and consented Apple Health or Health Connect tennis workouts, and authoritative verified Courtside matches for wins. Deduplicate linked records into one session; exclude invalid, deleted, unconsented, disputed or forfeited activity as applicable. Count completed sessions or played matches by their UTC completion time, within the challenge scope and window and while enrolled. Use verified venue linkage for scoped boards, not private GPS data. Recompute corrections from canonical records.

| Type | Score |
| --- | --- |
| `court_time_minutes` | Floor the sum of qualifying on-court session durations in seconds divided by 60. |
| `sessions_count` | Count distinct qualifying tennis sessions of at least 900 seconds each. |
| `verified_wins` | Count distinct played, verified singles or doubles wins for the player; one win per match per winning player. |
| `streak_days` | Longest run of consecutive UTC dates in the window with at least one qualifying tennis session per date. |
| `club_hours` | Club scope only: sum qualifying on-court seconds attributed to the challenge club, divide by 3600, and round half up to two decimals once. |

All windows are UTC and half-open: `weekly` is ISO Monday 00:00:00Z through Sunday 23:59:59Z inclusive (including fractional seconds before next Monday); `monthly` ends at the first instant of the next calendar month; `custom` uses explicit `[startsAt, endsAt)`. Rank positive scores by score descending, earliest `achievedAt` ascending, `verifiedActivityCount` descending, then canonical `playerId` lexicographically ascending. Replay eligible inputs by their server scoring timestamps (when each current record first qualified, not when the player was at the court); `achievedAt` is the first such timestamp reaching the published score. `verifiedActivityCount` counts distinct eligible provider-confirmed or Courtside-verified inputs for the challenge type, including those not in the longest streak; validated manual logs are not necessarily verified. Share aggregated standings, not the underlying records.

Reuse `/leaderboards/me/visibility`: default hidden; only screened adults who opt in can appear. Exclude under-18 and unknown-age accounts, and either-direction safety blocks, before ranking and pagination. Return no private session biometrics, raw location, or home court. Leaving removes the entry; changing visibility also removes it from others' results. Challenge ranks do not change [Courtside Elo](0007-courtside-rating.md); the existing `/leaderboards` remains the skill board. See the [OpenAPI contract](../api/openapi.yaml) for discovery, enrollment and ranks.

Enable and force PostgreSQL row-level security (RLS) on challenge tables. Use `courtside_app` with transaction-local `app.current_user_id` for user-scoped reads and writes. Grant `courtside_service` only the policy and table access required for server-side score computation and rebuilds; never use it for client-scoped reads.

**Founder gate:** Approve scoring, scope and tie-break rules before launch. **Security gate:** Approve enrollment visibility, consent and the aggregate fields shown; verify opt-out, age exclusion, blocking and removal on every page.
