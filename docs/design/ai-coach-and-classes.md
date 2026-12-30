# AI Coach and Classes

Web and mobile: **Schedule and classes** and **Earnings** for coaches in Phase 5; player **AI Coach** is in the Phase 3–5 API contract but ships in Phase 6 per [architecture](../architecture.md). Read the [shared conventions](README.md), [OpenAPI contract](../api/openapi.yaml), [ADR 0006](../adr/0006-ai-coach-jobs.md) and [ADR 0004](../adr/0004-payments.md). SMS/MMS, chat, live line calling and other analytics are out of scope.

## Navigation and access

Open AI Coach from player navigation, and Schedule and classes or Earnings from Coach home. The server owns role, age screening, consent and entitlements. Follow the [minor privacy rules](feed-and-ratings.md#privacy-for-ages-1317). Class codes do not bypass eligibility. A quota, spend cap, consent requirement or unavailable service is not a tier lock. Follow the [shared upgrade rules](README.md#open-decisions); no digital purchase action is part of this contract.

## 1. AI Coach consent

Before upload or admission, show the approved, versioned notice for video and health processing for clip analysis. Only a screened adult player can grant consent. `PUT /api/v1/ai-coach/consent` uses `GrantAiCoachConsentInput`: `policyVersion` and affirmative `video: true` and `health: true`. Use labelled, unchecked controls. Do not infer a grant from signup, a previous upload or a local flag.

"Withdraw consent" calls `DELETE /api/v1/ai-coach/consent` for the owner, even after eligibility or entitlement changes. Withdrawal immediately revokes playback and analysis access, fences upload grants and in-flight work, and queues a durable hard purge of covered source and playback media, derived HUD and pose data, and worker and provider copies. A new grant cannot restore revoked work; keep separate clip deletion available.

| State | Behavior |
| --- | --- |
| Empty | Show the notice and unchecked choices when a grant is needed. |
| Loading | "Saving consent…" / "Withdrawing consent…". Prevent repeat submit. |
| Error | `CONSENT_VERSION_MISMATCH`: reload the notice and ask again; never carry old choices forward. `CONSENT_REQUIRED`: explain which action needs consent. For `AGE_INELIGIBLE` or `MINOR_AI_COACH_RESTRICTED`, explain privately without offering grant or upload. |
| Success | After a grant, continue to upload if entitled. After withdrawal, clear playback and feedback from view and leave deletion available. |
| Locked by tier | N/A for withdrawal. For `ENTITLEMENT_REQUIRED`, use the shared lock on upload/admission, not on consent management. |

## 2. Clip upload and deletion

Title **Analyze a clip**. "Choose a clip" opens the system picker. Show the selected file and supported limits only from approved configuration; do not hard-code formats, size, duration or allowance. Once eligible and consented, request a grant with `POST /api/v1/ai-coach/clips/uploads`: `CreateClipUploadInput.contentType` and `sizeBytes` (at least 1). `ClipUpload` returns `id`, HTTPS `uploadUrl`, `contentType` and `expiresAt`. Direct PUT uses the returned Content-Type without Courtside credentials. Reuse a valid grant after failed transfer; an expired grant needs a new upload request and key. Keep the URL private and out of logs.

Show labelled determinate progress only for known bytes. Offer "Cancel upload" to stop the local transfer; do not imply that this deletes the clip. "Delete clip" calls `DELETE /api/v1/ai-coach/clips/{uploadId}`, owner-only even without active consent or entitlement. On success, the server has hidden the clip and related jobs/feedback, invalidated media access and queued durable purge. Queued or in-flight work cannot restore it.

| State | Behavior |
| --- | --- |
| Empty | No clip chosen; show "Choose a clip". |
| Loading | "Preparing upload…" / "Uploading clip…" / "Deleting clip…". Announce milestones, not each percentage change. |
| Error | `CLIP_UPLOAD_UNAVAILABLE`: retry safely when available; retain selection after a transfer error. `CLIP_UPLOAD_NOT_FOUND`: "This clip is unavailable." `AI_COACH_DELETION_UNAVAILABLE`: "We couldn't delete this clip." Don't claim deletion, and allow a safe retry. Use the consent and access messages above when applicable. |
| Success | Upload completion is not analysis admission and consumes no analysis quota. After deletion, dismiss clip and job views and announce "Clip deleted." |
| Locked by tier | `ENTITLEMENT_REQUIRED` locks upload, not deletion. |

## 3. Job admission, quota and progress

After transfer, `POST /api/v1/ai-coach/jobs` takes `CreateClipJobInput.uploadId`. The server verifies the actual clip and atomically admits one job with quota and spend reservation. `202` returns `ClipJobAccepted.jobId` and a private status resource in `Location`. If the response is lost, recover with the same submission key and upload; don't transfer again or double-charge quota. Limit rejections admit no job or reservation. Retry only after the server's delay, using the same key and upload if still valid; if expired, start with a new upload and key.

| Refusal | Screen behavior |
| --- | --- |
| `CLIP_UPLOAD_INCOMPLETE` | "The upload isn't complete." Finish transfer before submitting again. |
| `CLIP_UPLOAD_EXPIRED` | "The upload expired." Request a new grant and use a new key. |
| `CLIP_UPLOAD_CONSUMED` | "This upload was already used." Recover an existing job if returned or known; never admit another from this upload. |
| `CLIP_UPLOAD_NOT_FOUND` | "This clip is unavailable." Do not expose ownership. |
| `CLIP_INVALID` (422) | "This clip doesn't meet the analysis requirements." Show applicable approved limits and offer another clip. |
| `RATE_LIMITED` (429) | "Too many requests. Try again later." Honor `Retry-After`. |
| `AI_COACH_QUOTA_EXHAUSTED` (429) | "You've used this month's analyses." Honor `Retry-After` to the next UTC month. |
| `AI_COACH_USER_SPEND_CAP` (429) | "Analysis has reached your account's monthly limit." Honor `Retry-After`; don't describe it as a clip count. |
| `AI_COACH_CAPACITY_UNAVAILABLE` (503) | "Analysis is temporarily unavailable." Honor `Retry-After` if supplied; no automatic retry without it. |

Title **Clip analysis**. Poll `GET /api/v1/ai-coach/jobs/{jobId}` for owner-only `ClipJob` status; pause while offline or away and stop on a terminal response. Show `queued` as "Waiting to analyze", `running` as "Analyzing your clip" and `succeeded` as "Analysis ready". No percentage for queue or analysis time. The target is under 120 seconds from job admission (`admittedAt`), after the upload completes, including queue time. Use the server's `deadlineAt`; only the server decides when work expires. A worker attempt is limited to 90 seconds, with at most one safe backoff retry within deadline, spend and consent.

For a 403 `AGE_INELIGIBLE` or `MINOR_AI_COACH_RESTRICTED` on status or feedback, stop polling and playback immediately, clear protected feedback from view, and show private copy: "Clip analysis requires age screening." or "Clip analysis is available only to adults." respectively. These are not transient failures; do not offer "Check status" as a retry. For known owned jobs and clips, keep "Delete analysis" (`DELETE /api/v1/ai-coach/jobs/{jobId}`) and "Delete clip" (`DELETE /api/v1/ai-coach/clips/{uploadId}`) reachable without fetching protected data.

`DELETE /api/v1/ai-coach/jobs/{jobId}` hides the job and feedback, revokes playback and queues job-data purge, not source-clip deletion. Allow it for the owner after loss of consent or entitlement. It does not let the same upload start another job.

| State | Behavior |
| --- | --- |
| Empty | "Choose a clip to start." Link to Analyze a clip. |
| Loading | "Starting analysis…" / "Checking analysis status…" or the returned queued/running status. Announce changes once and retain focus. |
| Error | Transient poll failure: "We couldn't check your analysis. Don't upload again." Offer "Check status". For 403 age restrictions, stop polling and keep deletion available as above. On `failed` or `expired`, map `ANALYSIS_FAILED`, `DEADLINE_EXCEEDED` or `CONSENT_REVOKED` to "We couldn't analyze this clip.", "Analysis took too long." or "Consent was withdrawn." Use generic failure copy for null. `AI_COACH_JOB_NOT_FOUND`: "This analysis is unavailable." For `AI_COACH_DELETION_UNAVAILABLE`, don't claim the job was deleted. |
| Success | Offer "View feedback" on success. After confirmed deletion, return to an available view and announce "Analysis deleted." |
| Locked by tier | Apply `ENTITLEMENT_REQUIRED` to new admission, not status or deletion. |

## 4. Clip feedback

`GET /api/v1/ai-coach/jobs/{jobId}/feedback` requires a `succeeded` job and current consent covering that job. `ClipFeedback` returns `summary`, up to eight string `recommendations`, private short-lived `playbackUrl` and `playbackExpiresAt`, and a validated `ClipHud`. No autoplay. Keep the summary and recommendations readable without the video. Do not show partial results, raw provider text or medical advice. Use a safe referral to a qualified health professional when appropriate; never diagnose or advise playing through pain.

**Playback grant:** Renew an expiring or expired grant with `GET /api/v1/ai-coach/clips/{uploadId}/playback`, not by refreshing feedback. Renewal requires an eligible owner, an undeleted clip and succeeded job, and current video and health consent covering both. Use only a short-lived signed HTTPS URL on an approved media host for the verified clip. Never load demo media or a placeholder such as a `.invalid` URL. Send Courtside authentication only to the API; omit Courtside cookies, Authorization and CSRF headers from all media requests, including seeks. Don't cache or log grants. Use byte-range playback (`206` with `Content-Range`, `416` for unsatisfiable ranges); the host rechecks the grant on every request. On expiry stop using the old URL and renew before retrying playback. On deletion, consent revocation or loss of eligibility, stop playback, discard the grant and clear protected feedback and HUD; don't retry renewal when access has been denied.

### Jarvis HUD

Keep the prototype's video-first review, layer controls, phase timeline and analysis summary. Replace its sample serve, decorative charts and invented measurements with one video stage, a control strip and a short list of readings. On wide Web place summary/recommendations beside the video; on narrow Web, iOS and Android stack video, controls, readings, then feedback.

- **Frame-synced tracking:** use `ClipHud.poseFrames`, one record per decoded playback frame, indexed from zero with clip-relative presentation timestamps. Match the presented frame by timestamp after playback, pause, step or seek, not by average FPS. Each frame uses the 17-point COCO vocabulary with normalized top-left coordinates and confidence; occluded or insufficient-confidence landmarks are omitted. Align to the actual video bounds, accounting for letterboxing and rotation. Draw shoulder/hip/knee guides in `hud.trackingPrimary` and `hud.trackingAccent` on a filled athletic silhouette when validated landmarks support it. Never draw isolated line-art people. Hide gaps rather than extrapolating; clear stale overlays during seeks.
- **Swing arc:** show the toggle and render `hud.swingArc` only when a verified racket trajectory is supplied for the stroke, using contiguous points through the displayed frame. Do not infer a trajectory from COCO landmarks, speed alone or coaching text. Hide it when unsupported. Use distinct line styles and contrasting outlines for tracking guides and the arc; verify 3:1 non-text contrast against light and dark footage. Provide labelled Tracking, Swing arc and Angles toggles with selected states when supported.
- **Readings:** use only validated, finite measurements from `ClipHud.biomechanics`, with calibration for physical distances and speeds. Map API `value: null` with `measurementStatus: "unavailable"` to `HudCallout` props `value: undefined` and no unit, showing "Not measured", not zero or a value from coaching text. For measured values use the unit defined by the measurement field (e.g. ° or m/s), JetBrains Mono for the metric and an opaque AA-contrast callout surface. At narrow widths or large text sizes, move callouts below the video; keep equivalent readings in text and don't announce every frame.
- **Stroke-phase scrubber:** use `hud.scrubberTrack` and `hud.scrubberFill` with labelled Play/Pause and previous/next frame buttons. Place detected `strokePhases` by their playback timestamps. Snap a nearby scrub to the event and offer labelled shortcuts when present: Unit turn (`unit_turn`), Trophy (`trophy`), Contact (`contact`) and Follow-through (`follow_through`). Show time and phase in text. Support keyboard seeking on Web and adjustable scrubber semantics on iOS and Android; neither dragging nor gestures are required.
- **Comparison:** when an approved, compatible reference silhouette is available, show **Your swing** and **Reference form** side by side at the same labelled phase and scale. At narrow widths or large text settings, stack the panels without losing their phase alignment. If no reference is available, omit comparison; the current feedback contract does not supply reference assets. No demo silhouettes, bogus benchmarks or clinical claims.
- **Mobile:** on iOS respect safe areas, VoiceOver, Dynamic Type, system Back and Reduce Motion; on Android respect system insets, TalkBack, font scaling, system Back and reduced animations. Keep controls at least 44 × 44 pt/dp, with their labels outside the video if necessary. On all platforms reduced motion removes decorative glow and transitions; playback remains user-controlled.

| State | Behavior |
| --- | --- |
| Empty | Before upload, use `EmptyState`: "Analyze your swing" / "Upload a clip to see your motion and feedback." Offer "Choose a clip" through the existing consent/upload flow. No sample video, silhouettes, metrics, timeline or filler recommendations. For an analyzed clip with no movement data, keep the authorized clip and show "No movement details for this clip."; use "No recommendations for this clip." for an empty recommendations list. |
| Loading | "Loading feedback…". |
| Error | `AI_COACH_JOB_NOT_FOUND`: "This analysis is unavailable." `AI_COACH_FEEDBACK_UNAVAILABLE`: "Feedback isn't available." Check status; don't render partial output. For 403 age restrictions, use the [eligibility behavior above](#3-job-admission-quota-and-progress), not playback recovery. For `CONSENT_REQUIRED` or revocation, stop playback and clear protected results. For an expired grant or a recoverable playback failure, keep still-authorized text visible and renew through the playback endpoint. |
| Success | Show the returned summary, recommendations and available playback/HUD controls. |
| Locked by tier | N/A for feedback returned for the job. No separate drill-generation control. |

## 5. Create and manage classes

Title **Schedule and classes**. `GET /api/v1/coaches/me/classes` returns `CoachClassPage` of the screened adult coach's own classes. `CoachClassSummary` contains only `session` and `visibility`. Show name, time zone, time, public venue when returned and visibility; don't derive seat counts or expose codes. `GET /api/v1/classes/{classId}/roster` returns owner-only `ClassRosterPage` with confirmed enrollments only (`displayName`, `enrolledAt`); no pending payment entries, age evidence, contact or payment data.

"Create class" calls `POST /api/v1/classes` with `CreateCoachClassInput` for a single in-person occurrence: name (1–120 characters), start and end (end later), time zone, currency, nonnegative price in minor units, positive capacity and a verified public-facing tennis venue (name, published street address, city, state; never a private address). This doesn't reserve a court. Default `invite_only`; `discoverable` requires an eligible published coach profile. New classes default to screened-adult enrollment; paid classes require sandbox Connect payment and payout readiness.

`CreatedCoachClass` returns session, capacity, visibility and `joinCode` for invite-only creation (null when discoverable). Show "Copy code" only on that private creation result; no redisplay, rotation, recurrence, waitlist, edit or cancel controls. Don't log the code or expose it in discovery. A code lets a player request a seat; it does not reserve one.

Players use [Classes](book-and-profile.md#5-classes) and the same capacity/payment flow for listed booking or `POST /api/v1/classes/join-by-code` with `JoinClassInput`. A matching active booking is returned without another seat or charge. Map `CLASS_CODE_NOT_FOUND` to unavailable code, `AGE_INELIGIBLE` or `MINOR_BOOKING_RESTRICTED` to private eligibility copy, `ENTITLEMENT_REQUIRED` to the booking tier lock, `BOOKING_CONFLICT` and `BOOKING_UNAVAILABLE` to current booking/availability recovery, and `BOOKING_PROVIDER_UNAVAILABLE` to the [payment recovery flow](book-and-profile.md#payment-and-booking-recovery).

| State | Behavior |
| --- | --- |
| Empty | "No classes yet." Offer "Create class". Empty roster: "No confirmed players yet." |
| Loading | "Loading classes…" / "Loading roster…" / "Creating class". Prevent duplicate submission. |
| Error | `VALIDATION_ERROR`: keep input and tie errors to fields. `CLASS_NOT_FOUND`: "This class is unavailable." For `AGE_INELIGIBLE` or `MINOR_COACH_CLASS_RESTRICTED`, explain privately. `CONNECT_ONBOARDING_REQUIRED`: direct to payout setup; `BOOKING_PROVIDER_UNAVAILABLE`: keep the draft and explain that payment setup is unavailable. |
| Success | "Class created." Show the private code only if returned by creation. Show confirmed roster entries as authorized. |
| Locked by tier | N/A for coach class creation and roster; age and payment readiness aren't tier locks. |

## 6. Payment Hub

Title **Earnings**. `GET /api/v1/coaches/me/connect` returns `CoachConnectStatus`: mode `sandbox`, onboarding `not_started`, `pending` or `complete`, plus separate `chargesEnabled` and `payoutsEnabled`. Offer "Set up payouts" or "Continue setup" as appropriate. `POST /api/v1/coaches/me/connect/onboarding` creates or resumes one sandbox Stripe Express account and returns `CoachConnectOnboarding.url` and `expiresAt`. Keep the hosted link private; an expired link needs a new request and key. On return, refresh status; onboarding complete does not mean charges or payouts are enabled. Courtside never collects banking or verification information.

`GET /api/v1/coaches/me/payouts` returns `CoachPayoutPage`. Show the returned currency/amount, created time, nullable estimated arrival (explicitly an estimate), and `pending`, `in_transit`, `paid`, `failed` or `canceled` in plain text. Keep booking, player payment and payout states distinct; payouts are provider-managed and reconciled on the server. No aggregate earnings/balance/commission breakdown or manual payout actions.

| State | Behavior |
| --- | --- |
| Empty | "No payouts yet." Keep setup visible. |
| Loading | "Checking payout setup…" / "Loading payouts…". |
| Error | `BOOKING_PROVIDER_UNAVAILABLE`: "Stripe setup is unavailable." Retry safely. For `AGE_INELIGIBLE` or `MINOR_COACH_PAYOUT_RESTRICTED`, show a private eligibility message. For a failed payout, show returned status without raw provider text or a client retry payout action. |
| Success | Show the returned setup and payout states. Announce status changes without moving focus. |
| Locked by tier | N/A. Stripe readiness is not a tier restriction. |

## Accessibility

Follow [WCAG 2.1 AA conventions](README.md#accessibility-wcag-21-aa). Use 44 × 44 targets, visible field labels and focus, text plus status cues, and labelled payout amounts/dates in Inter. Announce meaningful progress, deletion and status changes once, not every poll. Return dialog focus to the opener or a stable control if the item is gone. Respect reduced motion in the HUD and keep playback controls usable without dragging.

## Acceptance checks

- [ ] Reject stale consent; withdraw while work is queued/running, verify playback and results stay unavailable after regrant, and verify separate owner clip/job deletion after entitlement loss.
- [ ] Exercise valid and expired grants, incomplete/invalid/consumed uploads, a lost admission response, each throttling/quota/spend/capacity refusal, safe retry and terminal job states without duplicate quota use.
- [ ] Test both 403 age restrictions during polling and while refreshing feedback. Verify no retry loop, immediate removal of protected feedback, private copy and reachable owner deletion.
- [ ] Verify playback renewal without refreshing feedback, no Courtside credentials on media requests, and immediate grant invalidation on clip deletion, job deletion or revocation. Check no autoplay, safe text without video, frame synchronization after seeking, phase shortcuts, no units on unavailable readings, and no arc without a verified track. Verify fresh accounts show no sample data.
- [ ] Create a single invite-only and a discoverable class in sandbox. Check private code handling, public venue validation, shared capacity and booking recovery, and a roster with only confirmed enrollments.
- [ ] Exercise sandbox Express setup/return, separate readiness flags, expired link and all payout states without inventing an arrival date.
- [ ] Verify light/dark, 320 px reflow, keyboard, reduced motion, VoiceOver and TalkBack.
