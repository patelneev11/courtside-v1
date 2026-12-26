# Courtside v1 API: competition, activity and coaching

This extends [the Phase 1–2 contract](phase-1-2-design.md) without a new API version.
The ticket groups rating history with Phase 4 and clip APIs with Phase 5 for
contract review; [architecture](../architecture.md) still places rating in Phase 3
and AI Coach delivery in Phase 6. The product spec's Strava, SMS/MMS and live
line-calling features do not change the architecture's v1 boundaries.

## Shared rules

- Use Auth.js cookie or bearer sessions; cookie writes also require an allowlisted
  Origin and session CSRF token. Derive the actor from the session and enforce
  ownership, roles, age and entitlements before side effects. Return scoped 404s
  for invisible objects. Don’t expose age-screening evidence.
- Scope idempotency to actor, operation and target, with request fingerprints
  and completed outcomes replayable for at least 24 hours. Recheck authorization
  before replay. Expired upload and onboarding links need a new key; reissuing
  a link does not replace a valid job or create another Connect account.
- Apply privacy filters before ranking, counting and pagination. Bind cursors
  to the actor and filters. Private reads and capability URLs use no-store;
  do not log signed URLs, class join codes, payment secrets or clip contents.
- Rate-limit abuse-prone writes before side effects and return the shared
  `429 RATE_LIMITED` response with `Retry-After`. Enforce text and collection
  bounds at the API boundary; match formats may require fewer than five sets.

## Competition and activity

- Play links to `/api/v1/leagues`, `/api/v1/matches` and `/api/v1/gauntlet/runs`.
  Pilot league and Gauntlet participation is screened-adult-only pending
  approval of minor matching rules. League fees, when required, use Stripe test
  mode; enforce capacity and one enrollment per player without changing the
  existing booking kind union. A full league returns
  `409 LEAGUE_ENROLLMENT_UNAVAILABLE` without creating an enrollment or
  initiating payment. The pilot does not waitlist players or promote them
  automatically when a place opens.
- Pairings, playoffs, division placement, Gauntlet progression and dispute
  review are server-owned. Score reports and schedule acceptance are atomic
  per match; a stale proposal cannot replace an accepted schedule. An optional,
  verified court booking links the match to a configured venue without revealing
  booking details. Club/court rankings require verified venue attribution; city
  scope uses the venue city, not a player’s home.
- [ADR 0007](../adr/0007-courtside-rating.md) owns the versioned singles Elo formula
  and seed bands. Apply each confirmed played result once in confirmation order;
  replay authorized corrections. Do not rate forfeits or open disputes. Confidence
  is provisional until five rated matches. Standings are not Elo leaderboards.
- Session logs and rating history are owner-only. Social sharing is private by
  default, with screened-adult-only community posts, comments and kudos.
  Leaderboards require separate adult opt-in. Reapply eligibility when reading
  projections; neither a prior opt-in nor a historical result exposes a minor
  or unscreened account. No Strava or health-provider connection API is included.
- Resolve block and report targets server-side from an authorized profile, feed
  post, match or Gauntlet assignment; never infer an actor from client input.
  A block in either direction hides affected profiles, feed content, comments,
  standings, leaderboards and matches before counting, ranking or pagination.
  Recheck blocks before interaction and match assignment, including Gauntlet.
  Unresolved blocked matches go to authorized review rather than auto-forfeit.
  Moderation reports are confidential and do not alter Elo. Reporting otherwise
  visible posts and comments by a blocked author never restores read access.
  Honor Score is
  deferred; contributor identity must remain private if it is introduced.

## AI Coach and Coach Classes

- Under [ADR 0006](../adr/0006-ai-coach-jobs.md), use owner-bound, expiring upload
  grants and verify completed media before job admission. Clip admissions are
  screened-adult-only until a minor video consent policy is approved. Postgres
  reserves tier quota and worst-case spend with the job and outbox transaction.
  Enforce per-user caps and global daily/monthly ceilings. SQS messages contain
  job IDs only; workers lease jobs, honor the deadline including queue time,
  and persist one terminal result. Release or reconcile reservations against
  actual model and video spend. Exact media limits and quotas remain server-owned.
- Clip admission returns `429 AI_COACH_QUOTA_EXHAUSTED` for the player's monthly
  analysis quota, `429 AI_COACH_USER_SPEND_CAP` for the player's monthly spend
  cap, and `503 AI_COACH_CAPACITY_UNAVAILABLE` for either global spend ceiling.
  `429 RATE_LIMITED` is request throttling, not an allowance decision. No job or
  reservation is created on these rejections; do not persist them as completed
  idempotency outcomes. Honor `Retry-After` (the next UTC month for analysis
  quota); do not retry automatically after a capacity response without it.
- Record video and health consent server-side with purpose, scope, version,
  grant time and revocation time. Grant via `PUT /ai-coach/consent` after
  displaying the approved versioned notice; reject stale versions. Allow
  withdrawal via `DELETE /ai-coach/consent` even if eligibility changes.
  Require current consent for upload, admission
  and feedback; recheck it before dispatch, retry and result publication.
  Bind work and media access to the grant. Revocation stops new work and media
  access, suppresses queued and in-flight results, and does not allow old work
  to resume after a new grant. Owner-only status exposes no feedback.
- Deletion is owner-authorized even after consent or entitlement changes.
  Return success only after committing the tombstone and durable purge work.
  Fence dispatch, retries, writeback, storage callbacks and replay by deletion
  state; keep minimal tombstones until queued work and grants cannot replay.
  An approved schedule must cover source media, health inputs, derived results,
  caches, backups and provider copies. Purge expired or deleted data end to end,
  including late uploads and restored copies; retain only necessary
  non-identifying audit and accounting data after cleanup.
- Treat provider output as untrusted. Filter medical advice and use a safe
  injury referral as needed; reject output that cannot be made safe. Validate
  HUD counts, coordinate and angle ranges, frame order, in-clip offsets and
  physically plausible measurements before persistence or display. Require
  independent fixed-clip and question evals before live provider activation.
- Create a single class occurrence, invite-only by default. Existing listed
  booking and code join share one capacity and payment transaction; neither
  bypasses server-owned age or entitlement rules. New classes default to
  screened-adult enrollment pending approval of youth class policy.
- Under [ADR 0004](../adr/0004-payments.md), use sandbox Express onboarding and
  provider-managed payouts for paid physical classes. Booking, payment and payout
  have separate states. Verify raw-body signatures and require `livemode === false`
  in sandbox before deduplication or effects; validate the configured account and
  linked object and isolate credentials, endpoints and data. Derive payout-eligible
  settlements and currency from the booking/payment ledger and approved tier rules
  in integer minor units. Keep player fees, coach commission and Stripe fees
  separate. Fail closed on reconciliation mismatch or disabled, unknown or stale
  Connect payout readiness; reconcile refunds and disputes without duplicate transfers.
  No manual payout command, live activation or digital tier payment changes are included.
