# Wave E2E and Jarvis HUD verification plan

This is a runbook, not a record of a completed wave. Run the three tracks against
the same candidate commit. Report the offline PR gate separately from live
sandbox, visual, and native evidence.

## Before the run

- Record the commit, deployment and native build IDs, applied migrations,
  platform/OS/browser, viewport, theme, time zone, and run window. Use a disposable,
  isolated sandbox with the real API and PostgreSQL, a QA-only venue and league,
  and fresh adult player accounts A/B/C plus a non-enrolled observer. Use approved
  test identities for any age-gate checks, Stripe test mode, and a notification
  sink. Never charge real cards or contact real users or clubs.
- In live happy paths, create workouts, bookings, scores, posts and settings
  through product flows, not canned responses or inserted result rows. Provision
  only prerequisites (venue, season, test accounts and entitlements). A controlled
  SQL fixture or injected failure may supplement a deterministic edge case, but
  mark that evidence separately. “Real data” here means actual sandbox activity
  and verified results, not production accounts or production data.
- Use the [marketing HTML](https://app.devin.ai/attachments/32d5307e-6c37-47cf-ac67-4b26ccbb710d/courtisde_final_marketing.html)
  and [player app HTML](https://app.devin.ai/attachments/5c54accf-2309-4a8b-ae3f-a917e08e7a82/Courtside%20player%20app%20-%20Player%20app.html)
  as visual references. Open both with JavaScript enabled; the player file is a
  bundled prototype. Compare against the layout and controls, never the prototype's
  names, scores, prices, telemetry, dates or generated content as live data.

## 1. AI Coach: real clip to Jarvis HUD

**Entry gate.** Bring up approved sandbox storage/playback, the job worker and
a real CV/pose provider that reads uploaded bytes. Record the provider/model
version, worker trace and redacted upload/job correlation IDs. The checked-in
[PostgreSQL bootstrap](../../services/api/src/postgres-server.ts) wires its
AI Coach runner in loopback mode and defaults to the sandbox provider; the
[feedback route](../../services/api/src/postgres-coach-routes.ts) returns a
sandbox playback URL. The [current HUD mapper](../../services/api/src/ai-coach-hud.ts)
projects racket-head points and contact-only angles/speed, not the full reference
overlay. The [offline evals](../ai-coach-evals/README.md) also use a mock.
If the candidate lacks real playback/inference or a required overlay field,
mark the affected case **NEEDS WORK (blocked)**. A real file uploaded to a
mock analyzer does not clear this gate.

| Case | Run and expected result |
| --- | --- |
| HUD-01 Empty and pending | Open AI Coach and the Analytics entry, if exposed, in a fresh account and fresh app/browser state. Capture before file selection, after local selection and while the first job is pending. Show onboarding/consent/empty or progress states only: no demo athlete, sample clip, placeholder analytics, prerecorded coach findings, numeric telemetry or overlays. Repeat after signing out of a populated account and signing into a different fresh one to rule out stale data. |
| HUD-02 Real upload | Use [Blaž Rola NCAAs 2013](https://commons.wikimedia.org/wiki/File:Bla%C5%BE_Rola_NCAAs_2013.webm) (ZooTennis.com, CC BY 3.0) as the candidate source. Download from the file page; inspect and trim an uninterrupted stroke with visible joints, racket and contact. If none is usable, select another credited, approved real tennis video before the run. Verify the source licence and sandbox processing approval; record attribution, trim offsets, any transcode, file digest, dimensions and timestamps/FPS. Export a format accepted by the deployed clip policy; preserve frame timing and orientation. Accept the current consent notice, select and upload, then observe storage completion → admission → queue/worker → authorized job and feedback polling. Verify actual source frames play and that results correspond to that upload after reload/relaunch. |
| HUD-03 Accuracy | Before seeing output, have QA and a tennis reviewer annotate stroke type, unit turn, contact, follow-through and visible joints/racket head at selected frames. Record definitions (including angle convention), confidence/occlusion, normalized frame coordinates and timestamps; resolve reviewer disagreement before scoring. Compare raw provider output and rendered HUD separately. Report per-phase timing error, normalized point error, angle absolute error, missed/extra labels and coverage. Set signed-off thresholds and a required frame/metric set before execution; the current harness tolerances are placeholders. Validate physical-unit speed, spin and height only with an independent calibrated reference; an uncalibrated broadcast clip is not ground truth for those metrics. If evidence is unavailable, mark accuracy for that metric unverified, and require the UI to withhold unsupported readouts rather than invent them. |
| HUD-04 Visual and interaction | Compare the uploaded video HUD with the player HTML's dark motion-analysis stage, tracking/phase labels, callouts, scrubber, kinetics and diagnostics. Inspect Skeleton, Swing path, Angles and Ideal toss controls against the reference and distinguish measured overlays from an ideal-form guide. Play/pause, scrub forward/back, snap to unit turn/contact/follow-through and resize/rotate: labels, markers, racket trail and shoulder/hip/knee tracks must follow the correct frame and athlete, including through letterboxing and orientation changes. Check contact-point height, racket speed, joint callouts and side-by-side ideal form against the product spec wherever required; log missing controls/data as gaps, not passes. Capture empty, contact and follow-through screenshots and a short scrub recording for web, Android and iOS. |
| HUD-05 Failure and privacy | Decline consent, use an age-restricted account per the current route policy, select an unsupported or oversized file, and interrupt the transfer. Expect actionable refusals, no unauthorized analysis and no HUD. Retry an interrupted transfer or admission and prove there is one job and one quota debit, not two. Compare an unusable/occluded clip and a provider failure/timeout: no plausible-looking fallback output, and a clear unavailable or terminal state. Exhaust the tier quota, then attempt another job; verify the server refusal and no provider call. Under a second account verify no playback or feedback; delete the clip or revoke consent and check that authorized reads no longer expose it. In the existing offline safety eval, check the stated-injury referral and no unsafe advice; do not treat that as live chat evidence. |

Time successful jobs from admission through authorized readiness, including
queue time; the [worker deadline](../../packages/ai-coach/src/limits.ts) is
120 seconds, so readiness must be under 120 seconds. Capture actual usage and
spend against the approved cap, not sandbox estimates; verify expiry at the
boundary and protect tokens, signed URLs and clip bytes in all evidence.

## 2. Strava-like Challenge, activity and leaderboards

Check [the product spec](../../docs/spec/courtside.md) and the two HTML
references against the candidate. The prototype's court board shows **wins**,
while today's API orders by **Courtside Elo**. The prototype's weekly hours,
streak, Season Wrapped and possible 48-hour score confirmation are not evidence of
implemented scoring, imports or confirmation policy. Do not change the oracle
to match the mock. Record any unresolved product decisions (board metric,
season/window rules, auto-confirm and actual Strava integration vs. native
Courtside logging) as gaps; the core flow below requires no Strava account.

| Oracle | What to assert |
| --- | --- |
| Singles Elo | Independently calculate expected score as `1 / (1 + 10^((opponent - player)/400))`, then apply `32 × (actual - expected)` to one rating and its inverse to the other. Example: two 1500 players produce 1516/1484 after one eligible match. Use the [Elo implementation](../../packages/competition/src/elo.ts) for seed bands, default and provisional-to-established threshold; check equal and unequal ratings, an upset, display rounding and no duplicate history on replay. |
| Venue ranking | In [the PostgreSQL query](../../services/api/src/db/postgres-activity-store.ts), use the latest qualifying history per player **within the requested scope** (applied time, then history ID), tied to a confirmed singles match and confirmed booking. In [the route](../../services/api/src/activity-routes.ts), filter to visible, unblocked, eligible identities first, then sort Elo descending, player ID ascending for ties, and assign contiguous ranks before pagination. Compare court vs club vs city/state, repeated results at different venues, ties across page boundaries, no qualifying results at a valid venue, and missing/inactive/nonpublic scope. Confirm private or ineligible players leave no rank gaps, and cursors cannot carry across viewers or scopes. |
| League standings | Use [standingDelta](../../packages/competition/src/singles.ts) for one point for a win and zero for a loss, with set/game totals. The [competition domain](../../services/api/src/compete/domain.ts) sorts by points, wins, set differential, game differential and player ID, then assigns visible ranks after adult/block filters. For a 6–4, 6–3 win expect +1 win/+1 point, +2 set differential and +5 game differential for the winner. Build a tied division matrix; test tie-breakers, pagination, pending/disputed scores, no-shows/forfeits and finished seasons against their approved rules. |
| Challenge progress | If a live weekly/monthly challenge is available, first record the approved metric, time zone/cutoff, eligible session types, units, duplicate/failure rules and privacy projection. Calculate expected totals independently from the run's start/end times and consented metrics; exercise zero activity, exact goal, repeat submission and a session across the window boundary. Lack of a live progress contract or control is a gap, not an excuse to infer totals from the marketing sample. |

1. Sign in as A/B in separate clients, enroll both in an available division,
   get a weekly pairing, and schedule/accept using a valid sandbox court booking.
   Play and record a completed QA singles match using the supported competition
   path that associates the booking. A reports the score; without B's agreement
   verify no ranking/standings update. B confirms; refresh both platforms and
   compare the standings, venue board and Elo history with the oracle. Repeat
   confirmation/replay and check one update only. For a second match submit
   conflicting reports; verify dispute and no update. Try a malformed score,
   non-participant submit, after-deadline response and an expired/cancelled
   booking. If the UI cannot link a booking, report that live flow as blocked.
2. In Activity, log minutes from a real QA practice/match. Verify the owner's
   session list after reload, then publish a separate privacy-approved community
   feed post. B finds it, gives/removes kudos and refreshes; retries must not
   double-count kudos or logs. Verify session logs do not become public by
   themselves and practice does not change Elo. Check bad dates, health metrics
   without consent, empty feed/board and network interruption. Where enabled,
   exercise Open play posting/responding and Partners visibility; capture
   explicit unavailable results where the candidate has no live flow.
3. Check default leaderboard opt-out, explicit opt-in, opt-out after appearing,
   and mutual exclusion on block in either direction (including after refresh
   and on a second client). C tests unenrolled access, another player's private
   post/session and restricted identities; verify no leaked names, health data,
   identifiers or hidden rows in bodies, counts or cursors. Pair API/UI evidence
   with defensive DB policy checks on a disposable database: use the
   `courtside_app` role and bound actor identity via
   [phaseAsUser](../../services/api/src/db/postgres-phase-transaction.ts), not
   a table owner, and verify the
   [RLS migration](../../packages/db/migrations/0003_compete_social_ai.up.sql)
   for own sessions, private feed, blocks and leaderboard settings. The venue
   query uses a service read, so DB policy checks alone cannot prove the API's
   final filtered response is safe.

## 3. Marketing, product web and Android/iOS parity

| Surface | Reference checks and evidence |
| --- | --- |
| Public marketing | Keep the hero (“Tennis lives here”), section order, photos/credits, copy, pricing, interaction and appearance as-is: Book, Play & Courtside Elo, Challenge (feed, weekly challenge, King of the Court, Season Wrapped), AI Coach (illustrative swing lab), Coach Portal and Pricing, followed by the closing CTA/footer. Verify header/footer anchors, hero links, Day/Night and the interactive section controls; preserve the prototype/demo disclosures. The HTML has **Get on court** and **Explore Courtside** linking to Book, not a product Sign in link. Verify the added **Sign in** reaches the approved product origin's `/sign-in` on desktop and narrow/mobile navigation without repointing existing CTAs. Capture same-viewport reference/candidate images and a short signed-out click-through to a successful test sign-in. Do not replace marketing demos with production data or carry them into signed-in screens. The marketing origin must be supplied for execution; there is no marketing landing page in the checked-in Next route tree. |
| Product Home and Book | Compare the player reference's collapsible sidebar, selected state, Search Courtside and Log session affordance. Check dashboard cards for next match, upcoming booking, Elo, challenge progress, AI drill and feed entry; populate from test activity or show an honest empty state. Walk Courts, Coaches, Classes, Tournaments and Gear: switch tabs, get a real sandbox slot or approved external link, confirm a booking, open a coach, enter a class code, check destinations for tournament/gear where supported. Validate checkout totals, split-pay affordance when supported and post-payment confirmation. |
| Product Challenge | In the prototype compare League, Open play, Partners and Activity navigation; verify standings/report-score affordances, feed/kudos, session log and court leaderboard against track 2. Current web shell has separate `/play` and `/feed` routes and native has Play and Feed tabs, not the reference's single Challenge tab. Map the actual entry points, capture the difference and require an approved deviation or a fix rather than treating it as a matching layout. |
| Product AI Coach, Analytics and Profile | Use track 1 for the motion stage; compare diagnostics, coach chat, drills and 3/5/7-day workout log to the player reference without importing its sample answers. Compare Analytics playstyle, shot distribution, performance and heart-rate sections, and Profile player card (Elo distinct from self-reported UTR), bag, connected apps and membership. Check save/reload of supported profile edits. Unsupported tabs/actions or differences in the proposed web tweaks belong in the parity report; do not assume an approval from the mock. |

Use desktop (including the player reference's 1440px canvas) and narrow web
(360–390 CSS px) in Day and Night. For native, use installed Android and iOS
development builds per [mobile instructions](../../apps/mobile/README.md);
Expo web and Expo Go do not replace these builds. Repeat sign-in, tab navigation,
booking, log/rank and clip playback/scrubbing with the same sandbox data. Check
safe areas, rotation, keyboard focus, VoiceOver/TalkBack labels, text scaling,
contrast, touch target size and overflow; compare hierarchy and actions rather
than expecting the desktop sidebar on a phone. Log missing native runners as
blocked and record results per platform.

### Required visual gate for every web and mobile PR

Review the affected screens on their target platforms before marking a PR
ready. Capture before/after at matching viewport, theme and data state, plus a
short interaction recording when the change involves motion, overlay or
navigation. Include populated, empty, loading and error states for affected
flows, not just a polished first frame. For shared changes include desktop and
narrow web, Android and iOS; test Day and Night, using keyboard and touch as
appropriate. A build, DOM assertion or screenshot of a page that merely loads
does not prove visual quality.

- **Clean layout:** Consistent spacing, alignment, typography, icon weight,
  corner radii and action hierarchy. Text stays legible with scaling, and
  controls and focused elements stay visible at narrow widths and near safe
  areas. Reject clipped or overlapping elements, awkward wrapping, jitter
  between states, inconsistent controls, and demo content presented as live.
- **Refined Night glass:** Where the design uses glass, apply restrained
  translucency, blur and subtle edges consistently so important surfaces read
  as separate layers without muddy stacked panels or gratuitous glow. Check
  text, focus rings and controls over the brightest and darkest backgrounds
  (including map/video behind a sheet), not only on a flat swatch. Require
  WCAG AA contrast, sensible opaque fallback where blur or transparency is
  unavailable/reduced, and no flashes, flicker or scroll/scrub jank. Reject
  illegible controls, excessive blur, foggy text, or a compromised dark-mode
  hierarchy. This gate does not redesign the unchanged marketing reference.

### Chicago Public Courts (Public Parks) tab

Verify the Lobsy-inspired public-court discovery and check-in journey on web,
Android and iOS. This is an additional product check, not a change to either
HTML reference. The current code has club/court discovery but no dedicated
Public Parks tab or player check-in flow; report the cases below as blocked
until a deployed candidate and its directory source, check-in eligibility,
visibility and expiry rules are available. Do not use club bookings as proof
of check-ins.

| Case | Run and expected result |
| --- | --- |
| Public directory | Open Public Parks and browse Chicago without granting location. Compare displayed names, addresses and detail links/map placements where provided against the [Chicago Park District tennis court directory](https://www.chicagoparkdistrict.com/parks-facilities/tennis-courts), e.g. Abbott (49 E. 95th St.) and Ada (11250 S. Ada St.). Record source and retrieval date and reconcile sampled entries and duplicates. If search or filters are offered, test a matching park, no matches, and back navigation retaining context. No private club, invented facility or unrelated city should appear as a Chicago public park. |
| Chicago-first rollout | Verify Chicago is the only enabled launch market. From a Chicago and an out-of-market client, inspect directory, detail, check-in and matchmaking requests: no unauthorized cross-city data or writes, including on deep links. Review that market identifiers, source mappings and rollout settings are city-scoped rather than hard-coded into views or queries. In a disposable configuration, prove NYC and SF can be enabled independently without a code change and without mixing same-named parks or city-level caches, activity or matches. Exercise disabling them again. This checks readiness for broader US rollout, not live availability outside Chicago. |
| Empty to live check-in | Start with an empty QA activity scope; verify no sample names, avatars, counts or “active now” pins on fresh sessions, reload or launch. A consenting adult QA player physically at an approved listed park signs in and checks in via the UI. Confirm a real accepted API write and persisted sandbox record; verify the permitted status on a second client after refresh and no change at a different park. Repeat separately from web, Android and iOS. Do not simulate presence or seed activity for the live pass. If an onsite tester or a compatible sandbox is unavailable, mark the live case blocked. |
| Atomic player capacity | Record the candidate's configured capacity and scope. Check players in up to one place remaining; have two separately authenticated, eligible clients submit at the same time against that final place, including when both loaded the old availability. Exactly one succeeds and the other receives an explicit full outcome. Verify the database and refreshed web/Android/iOS agree on the active count, never exceeding capacity, and full stays full on retry. Confirm an eligible player can take the released place once a check-in ends or expires under the approved rules. Repeat with clients swapped; a disabled UI button is not proof of server-side atomicity. |
| Playstyle and UTR/Elo matchmaking | Enter matchmaking from a public court. Use consenting QA players with real check-ins, intentionally different playstyles and distinct self-reported UTR and verified Courtside Elo. Calculate expected eligible candidates and order from the approved matching rules before seeing results. Vary each input independently and check it affects the outcome where specified; preserve the distinction between UTR and Elo rather than converting or fabricating either. Cover missing/provisional ratings, ties, no eligible matches, blocked players and check-ins at a different park/market or past expiry. UI, API and the recipient's experience must agree and expose only approved match information. |
| Court details and real conditions | Compare court detail values against verified venue sources for clay, hard and grass surfaces, indoor vs. outdoor setting, and lights; do not label unverified fields as known or claim every type exists in Chicago. Check relevant filters if offered. With no reports, show no reported conditions, not invented reports or activity. Have a consenting QA player at the court record an actual observed condition, then verify the real accepted report is persisted and visible to the permitted audience with the correct venue and report time on web/Android/iOS. Verify offline submission, stale reporting and unauthorized edits do not produce fresh or fabricated conditions; keep static venue details distinct from player reports. |
| Location and connectivity | Deny or revoke location permission, and test an unavailable/stale device location. Public browsing remains usable; check-in respects the approved eligibility rule, with no assumed location or fake confirmation. Go offline before submit and during the response; verify clear offline/unknown status and reconciliation on reconnect without a phantom active player or a second write. A cached directory, if offered, must not masquerade as live activity. |
| Duplicate, stale and private data | Double tap and retry the same check-in, including after relaunch; verify no duplicate active record or count. Exercise expiration according to approved server rules in a disposable sandbox: refreshed clients no longer show stale activity as current. Test signed-out check-in and a second player's visibility against the approved public projection and DB policies; do not expose exact device coordinates, private identity fields or activity beyond the allowed audience. |
| Visual evidence | Capture the tab entry, directory/details and report state, empty/active/full states, matchmaking, denied location and offline state on all three platforms in Day/Night. Record the check-in transition across two clients. Apply the visual gate to list rows and map markers/sheets where shipped; scrolling, status labels and controls must remain clear over dense content. Redact precise player location and player identifiers from shared evidence. |

## Standard unhappy-path gate

| Case | Pass evidence (sandbox only) |
| --- | --- |
| No network | Go offline while fetching or submitting a score, booking or clip. Online recovery preserves legitimate progress; no false confirmation, duplicate mutation or sample fallback. |
| Expired card | Use a Stripe test-mode expired-card case. Visible decline and retry; no success booking, captured charge or duplicate payment. |
| Double tap on Pay | Repeat Pay while pending and refresh/relaunch before confirmation. One payment attempt/booking outcome, with server-side idempotency verified via sandbox records. |
| Club API down | Use a controlled provider outage. Explain unavailability, expose retry or supported alternative, and do not show stale availability as bookable. |
| Tier limit reached | Attempt the first action over the configured limit. Verify server denial, sensible limit messaging and no charge/worker execution for the rejected action. |
| Location permission denied | Deny on web and in each installed app when requested. Explain the state, allow supported manual venue/location entry, and never show fabricated nearby results. |

## Run commands and verdict

Use Node 24/npm 10. Run the root PR gate with no live E2E base URLs,
provider credentials or staging services in the environment:

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

Run the [existing E2E commands](README.md) in separate shells for the
applicable regressions: `test:web` / `test:mobile` for browser sign-up,
`test:phase2` for Book/Profile API, and `test:fullstack` for the local
PostgreSQL integration. With a running web build,
`npm run test:play -w courtside-foundation-e2e` checks Play UI with intercepted
API responses, not live scoring. Run the AI Coach eval workspace with the root
suite and use the new manual/live scenarios above for acceptance until
automated cases are added to the separate opt-in E2E path.

Record one row per case and platform with commit/build, reference, redacted
test/run ID, steps, expected/actual result, evidence link, and owner/next action
for gaps. Keep the annotated clip and evidence in approved QA storage, not in
Git. Remove test activity and clips per sandbox retention rules.

- **PASS (PR):** the four root commands pass and the exact PR head against
  `main` has green `ci`, `secret-scan`, `migration-dry-run`, `release-readiness`
  and `Devin Review`, with zero Devin Review findings. Leave the PR unmerged.
- **PASS (wave):** all required live, native, privacy, negative and visual cases
  have evidence, HUD accuracy and latency/cost meet the approved baseline and
  caps, and parity differences are resolved or explicitly approved.
- **NEEDS WORK:** any failure, missing proof, blocked prerequisite, unapproved
  parity gap, or mock standing in for a required live case. Give reproduction
  steps and the next owner/action. A green PR is not a wave pass.
