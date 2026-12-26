# AI Coach and Classes

Phases 5–6, player **AI Coach** and coach **Schedule and classes** and **Earnings** on web and mobile. Read the [shared conventions](README.md) first. [ADR 0006](../adr/0006-ai-coach-jobs.md) governs clip jobs; [ADR 0004](../adr/0004-payments.md) governs payment rails. Not covered: SMS/MMS, chat, the coach's one-to-one video studio, tutorials or other analytics.

## Navigation and access

Players open **AI Coach** from player navigation. Coaches open **Schedule and classes** or **Earnings** from Coach home. Coach screens require the authorized coach role; the API enforces ownership and age screening. Follow the [minor privacy defaults](feed-and-ratings.md#privacy-for-ages-1317) and the class booking age rules in [PR #11](https://github.com/patelneev11/courtside-v1/pull/11). Class codes do not bypass eligibility.

Use the shared tier lock only when the API denies access by plan. Qualis has a capped clip allowance; Masters and Grand Slam use the server's approved allowances and feature flags. Enable personalized drill generation only for entitled Masters or Grand Slam accounts. Do not promise unlimited analyses on any tier. A quota reset or temporary capacity limit is not itself a tier lock. Web digital upgrades use Stripe Billing; native upgrades follow the store billing founder gate in the [shared open decisions](README.md#open-decisions).

## 1. Clip upload

Title **Analyze a clip**. Primary "Choose a clip" opens the system picker. The helper shows accepted formats, "Up to {size}" and "Up to {duration}" from API configuration. After selection, show file name, duration and size, with "Choose another clip". Validate early when metadata is available; the API is authoritative. Do not offer upload before configured limits are known.

Show remaining analyses and reset date when returned. Primary "Upload clip" starts transfer. Show determinate progress only for known bytes, with a labelled progress indicator ("Uploading clip, {percent}%"); otherwise show "Uploading clip…". Cancel is available during transfer. An upload is not an admitted analysis; only the server admits a job after upload completes. If the response is lost, check existing admission using the same submission key before creating another job.

| State | Behavior |
| --- | --- |
| Empty | No clip selected. Show the limits and "Choose a clip". |
| Loading | "Loading clip limits…" or upload progress; then "Starting analysis…". Block double submit. |
| Error | "This clip is larger than {size}." / "This clip is longer than {duration}." / "Choose a supported video file." Transfer failure: "We couldn't upload your clip." with "Try again" and selection retained if readable. Quota reached: "You've used your analyses for this period." Show "Resets {date}." when provided. Capacity: "Analysis is unavailable right now. Try again later." |
| Success | Open **Clip analysis** only when the API returns the admitted job. |
| Locked by tier | If the API denies analysis by tier, show the shared lock instead of Upload. |

Announce upload milestones, cancellation and completion, not each percentage change. Size, duration, percentage and reset date use Inter.

## 2. Analysis progress

Title **Clip analysis**. Poll the authorized status for the admitted job. Show "Waiting to analyze" while queued and "Analyzing your clip" while running; do not turn queue time into a percentage. "Check status" refreshes that job. The player can leave and reopen it without submitting again. Pause polling when the view is not active or is offline, resume on return and stop on a terminal status. A connection loss is not a failed job.

ADR 0006's clip deadline is under 120 seconds from admission, including queue time (not upload). The worker has a 90-second attempt limit and may retry once only within the deadline and cost budget. Let the server report timeout or failure. A retry of the status check is not another analysis; show "Try analysis again" only if the API allows a new attempt and shows its quota effect.

| State | Behavior |
| --- | --- |
| Empty | No job selected: "Choose a clip to start." with "Analyze a clip". |
| Loading | "Checking analysis status…" initially; then show the queued or running status. |
| Error | Poll failure: "We couldn't check your analysis. Don't upload again." with "Check status". Terminal timeout: "Analysis took too long." Other terminal failure: "We couldn't analyze this clip." Show only actions the API allows. |
| Success | "Analysis ready." with "View feedback". Do not claim a result before the API returns it. |
| Locked by tier | N/A for status of an admitted job. Check entitlement before admission, not in place of status. |

Announce meaningful status changes once. Do not move focus on each poll.

## 3. Clip feedback

Title **Clip feedback**. In order: **Key takeaways** (plain-language list), **Clip and movement** (player and biomechanical HUD), **Drill recommendations** (name, what to practice, instructions and any reps or duration). Display analysis as coaching guidance. If a measurement is missing, show "Not measured", not zero or an invented value. Show an API-gated "Generate drills" action separately from existing recommendations.

The clip does not autoplay. A scrubber and labelled previous/next frame controls move through the clip; offer named phase markers such as "Unit turn", "Contact" and "Follow-through" when returned. Callouts can show shoulder rotation, hip turn, knee bend, contact height or racket speed with units. Use `metric` only for biomechanical readings; dates, timestamps, counts and drill durations use Inter. The HUD uses theme tokens; pair overlay colors with labels and a readable text list of callouts grouped by phase. Keep text on a contrast-checked `surface` rather than relying on video contrast.

Any side-by-side reference pose, drill diagram or human-form overlay uses filled athletic silhouettes, never stick figures. The visual comparison is supplemental to text. HUD toggles have selected states; frame and phase actions work without dragging, and reduced motion disables decorative animations.

| State | Behavior |
| --- | --- |
| Empty | No result: "No feedback yet." A missing section shows "No movement details for this clip." or "No drills for this clip." as applicable. |
| Loading | "Loading feedback…" with decorative skeletons. |
| Error | "We couldn't load your feedback." with "Try again". If video cannot play, keep the takeaways and callout list visible. |
| Success | Show the saved feedback and available playback controls. |
| Locked by tier | Show a shared lock on an API-gated feature such as personalized drill generation, not over ordinary feedback returned for the job. |

## 4. Create and manage classes

Title **Schedule and classes**. Show upcoming sessions grouped by date; each card lists title, time and zone, "Booked {count} of {cap}", waitlist count when enabled and status. "Create class" opens a labelled form: Name, Venue, Date, Start and end time, Time zone, Player cap, Price and currency, and Visibility (**Listed** or **Invite only**). For recurring clinics, show repeat options the API supports and preview the affected dates before saving. Do not invent defaults for recurrence or edit scope.

Session detail has **Roster** and **Waitlist**, visible only to authorized staff. Show permitted enrollment fields, booking status and seat counts; never show ages, minor flags or private player activity. Do not expose a minor's participation in these views while the roster policy is open. Waitlisted players are not booked or charged. Offer an available place or change a booking only when the API allows it; do not auto-charge. For edits and cancellation, show the affected session(s) and server policy before confirmation. Capacity, inventory and payment outcomes come from the API.

Invite-only sessions have a restricted **Class code** section with "Copy code" when issued. Never show codes or rosters in discovery. "A code lets players request a seat. It doesn't reserve one." The player enters the code in [Classes](book-and-profile.md#5-classes) and uses the existing capacity and payment flow. Existing active bookings open without reserving another seat or charging again, per PR #11.

| State | Behavior |
| --- | --- |
| Empty | "No upcoming classes." with "Create class". Detail: "No confirmed players yet." / "No one is on the waitlist." |
| Loading | "Loading classes…" / "Loading roster…" / "Saving class"; prevent double submit. |
| Error | "We couldn't save this class." Keep entries and link validation errors to fields. Capacity conflict: "The cap can't be below the number of confirmed players." Refresh counts before retry. |
| Success | "Class created." / "Class updated." / "Class cancelled." Only show confirmed roster or refund changes when the API reports them. |
| Locked by tier | N/A for core class management. A missing role, age approval or payment setup is not a tier lock. |

## 5. Payment Hub

Title **Earnings**. **Payout setup** `Card` uses the API's Stripe Connect Express status: "Set up payouts" starts onboarding; "Continue setup" resumes incomplete or action-required onboarding; "Verification pending" has "Check status"; "Payouts enabled" offers the authorized Stripe account link. Refresh after returning from Stripe. Returning from onboarding is not proof that payouts are enabled. Do not collect bank details or verification documents in Courtside.

**Earnings** shows payment totals, commission, processing fees, refunds or adjustments when provided, and net earnings by server period. `Badge` labels the coach plan: Starter Coach has 10% platform commission per booked lesson or class; Tour Pro Coach has 0%, with Stripe processing fees still applying. Never compute earnings or recompute historical commission from today's plan. Show available and pending balances separately when provided. **Payouts** lists amount, date, status and available references, with "Scheduled", "In transit", "Paid" or "Failed" only when returned. Receipts and payout records are separate from subscription invoices.

| State | Behavior |
| --- | --- |
| Empty | "No earnings yet." / "No payouts yet." Keep payout setup visible. |
| Loading | "Loading earnings…" / "Checking payout setup…". |
| Error | "We couldn't load earnings." with "Try again". Connect unavailable: "We couldn't open Stripe setup." Failed payout: "This payout failed." Show the next authorized action, not raw provider text. |
| Success | Show the returned earnings, payout history and setup status. Announce setup changes without moving focus. |
| Locked by tier | N/A. Starter Coach includes the Payment Hub; Tour Pro changes commission, not access to payouts. |

Use labelled amounts and row headers; all money and dates use Inter. Use Stripe test mode until founder approval. Player class payment remains in the [Book flow](book-and-profile.md#7-review-and-pay).

## Acceptance checks

- [ ] With sandbox fixtures, cover clip limits, cancellation, lost admission response, quota and tier denial, poll failure, deadline and ready feedback. An upload or status retry never creates a duplicate charge against quota.
- [ ] Read feedback without the video. Verify phase and frame controls by keyboard and screen reader, filled silhouettes, and no reliance on motion or color.
- [ ] Create a recurring clinic, enforce cap, test code booking and waitlist, and verify roster privacy. Complete sandbox class booking and payout, including pending and failed states and the Starter and Tour Pro fee breakdowns.
- [ ] Check all views in light and dark, at 320 px, with 44 px targets, VoiceOver and TalkBack.

## Open decisions

See [open decisions 13–15](README.md#open-decisions) for analysis limits, class rules and payout operations. Existing decisions 4 and 6 govern refund policy and native upgrades.
