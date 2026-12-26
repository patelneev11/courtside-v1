# Book and Profile

Phase 2, player app on web and mobile: courts, coaches, classes, Stripe payments and fees, confirmations and the player profile. Read the [shared conventions](README.md) first; they cover tokens, layout widths, offline, session expiry, contrast and accessibility rules.

Not covered: tournaments, gear marketplace, chat, class homework and feedback, coach tools, and v2 features (SMS alerts, calendar sync, weather alerts).

## Navigation

Only built sections appear: **Book** and **Profile**, as a bottom tab bar on mobile (and narrow web) and a top bar on wide web. Each item has text, is at least 44 px, and marks the current one with `primary` indicator plus selected state (`aria-current="page"` / tab `selected`).

Book has three tabs, **Courts**, **Coaches**, **Classes**, and a "My bookings" button.

**Booking path:** list → detail → start booking → Review and pay if payment is required → Confirmation. Class codes start at the booking step. Back keeps the previous filters and selection; it does not cancel an existing booking.

## Tier rules on these screens

Qualis can book courts, lessons and classes and search. Nothing in basic booking is locked. Tiers change:

- **Fees:** Qualis pays the platform booking fee, Masters a smaller one, Grand Slam none; Stripe fees apply to all. Use only the server-calculated amounts for checkout; live pricing and fees require founder approval (ADR 0004).
- **Priority access:** Grand Slam gets priority for peak-hour courts and coach classes. PR #11 does not expose priority or unlock-window metadata in discovery. Do not pre-lock items until the API provides it; show the locked pattern on `ENTITLEMENT_REQUIRED` instead.

**Locked pattern:** `Badge accent` "Grand Slam" and "Grand Slam members can book this now." Show "Opens to everyone {date, time}." only if the API supplies the window. Offer "See plans" only once the catalog ships; otherwise offer "View current plan" and a way back to browse. Announce "Locked, Grand Slam priority" as status. Never offer payment for a locked item.

### Booking refusals

Apply these to court, lesson and listed-class booking creation and to class-code joins wherever the API returns them. Show an announced alert at the action that failed; do not open payment. Keep the user's selection or code.

| API code | Behavior and copy |
| --- | --- |
| `AGE_INELIGIBLE` | "We couldn't verify that your account meets the age requirements for this booking." Offer "Back to coaches" or "Back to classes". No recheck action or birth-date prompt until an approved recheck flow exists. |
| `MINOR_BOOKING_RESTRICTED` | Lesson: "One-to-one lessons are only available to adults." Class: "Your account doesn't meet the age requirements for this class." Offer "Browse classes" or "Back to classes", respectively. |
| `ENTITLEMENT_REQUIRED` | Show the Grand Slam locked pattern, with "Choose another time" or "Back to classes" as appropriate. |
| `FORBIDDEN` | "This booking is only available to player accounts." Offer "Back to Book"; no upgrade CTA. |
| `BOOKING_UNAVAILABLE` | "That time is no longer available." or "This class has no available spots." Refresh availability and offer another time or "Back to classes". |

## 1. Courts

Title **Book**. Filters in a `Card`: City, State, Date (today default), Time of day. Results are one `Card` per club: name, city and state, then:

- **Bookable club:** time-slot buttons "{time} · {price}", wrapping, 44 px high. Selecting one opens Court detail.
- **Link-only club:** `Badge` "Books on club site" and "Book on {club} site" (opens externally). Helper: "Courtside doesn't take payment or confirm this booking."

**Location fallback (Courts and Coaches):** City and State are editable, optionally prefilled from the player card. If location permission is denied, keep both fields and "Clear filters" available; send the entered city/state or browse unfiltered with both blank. No GPS required. ZIP/radius search, distance display/sorting, exact addresses and directions, court surface and map markers require Phase 2 API support; hide them until available.

| State | Behavior |
| --- | --- |
| Empty | "No courts match. Try another date or change the city or state." Button "Clear filters". |
| Loading | Filters stay; "Loading courts…"; three skeleton cards. |
| Error | All: "We couldn't load courts. Try again." One club: inside its card, "Live times unavailable for {club}." with "Retry"; others still show. |
| Success | "{count} clubs found" announced. |
| Locked by tier | No lock in discovery without API metadata; use the booking refusal. |

Use a button for each slot, named "{time} · {price}, {court}, {club}". A date filter is named "Date" with its selected value exposed. Date buttons start with their visible text (for example, "Fri 14, May 2027" when the button shows "Fri 14"). Filter changes announce the new count without moving focus.

## 2. Court detail

Club name (`display`), city and state, court, date and chosen time range, listed price. Sticky bottom bar on phones, side panel on wide web: listed price and "Start booking". Explain: "This starts a reservation. You'll review the final total before paying." Sticky content must not cover the focused element.

| State | Behavior |
| --- | --- |
| Empty | No time chosen: "Choose a time." and "Start booking" disabled. |
| Loading | "Checking availability…" for reads and "Starting booking" for creation. Holds, when supported, are managed by the server during booking creation, not via a separate client call. |
| Error | Use Booking refusals for known rejections. Failed availability read: "We couldn't load live times for {club}. Try again." An uncertain hold or booking write uses Payment and booking recovery, not the read error. |
| Success | Route by the returned booking status and payment action. |
| Locked by tier | Show the locked pattern on entitlement refusal. |

## 3. Coaches

Filters: City and State, with the same manual fallback as Courts. Price-range search needs a Phase 2 API extension. Coach `Card`: name, city, "From {rate}/hr" when present, certifications as neutral `Badge`s. Only public profiles appear.

| State | Behavior |
| --- | --- |
| Empty | "No coaches found. Try another city or state." |
| Loading | "Loading coaches…" with skeletons. |
| Error | "We couldn't load coaches. Try again." |
| Success | "{count} coaches found". |
| Locked by tier | N/A. All tiers can search and view. |

Use a single keyboard-operable profile link for the whole card, named with its visible labels in order: "{name}, {city}, From {rate}/hr, {certifications}", omitting absent labels. Initials/avatar are decorative because the name is adjacent.

## 4. Coach profile

Name (`display`), city, rate, certifications, **Playing background**, **About**, then **Available lesson times** by date as slot buttons, and "Book lesson". Verified reviews and ratings are a Phase 2 API dependency; hide them until supported, then show them before payment. Wide web: availability in the side panel.

| State | Behavior |
| --- | --- |
| Empty | "No lesson times open. Check back later." Hide other blank sections. |
| Loading | "Loading profile…" |
| Error | "We couldn't load this coach. Try again." Removed: "This coach is no longer available." with "Back to coaches". When starting a lesson booking, use Booking refusals and Payment and booking recovery. |
| Success | Selected time shows "Selected". "Book lesson" starts the booking; show Review and pay only if payment is due. |
| Locked by tier | Show the locked pattern on entitlement refusal, not from discovery. |

Times are grouped under date headings. Each slot is a button: use its visible "{time} · {duration}" first in its name, followed by the date. Expose selection as state, not color alone.

## 5. Classes

`Input` "Class code" with "Join with code", then **Your classes** (from My bookings), then **Available classes** (discoverable sessions only). Class `Card`: title, next session time range and price. Coach names may be displayed if resolved through public coach profiles. Reminders, venue/court, level, series schedules and capacity counts require additional API support; don't infer them.

Helper: "This starts a class booking if there's a spot. If payment is required, you'll review the total before paying." Submit via `POST /classes/join-by-code` with an idempotency key. It creates a booking or returns the player's existing booking, not a read-only preview. The code does not guarantee a seat; a preview would need a separate read-only contract.

| State | Behavior |
| --- | --- |
| Empty | "You haven't joined a class. Enter the code from your coach." |
| Loading | "Joining class" on the button; "Loading classes…" for lists. |
| Error | Only `CLASS_CODE_NOT_FOUND`: "That code didn't match a class. Check it and try again." Use Booking refusals for age, role, tier and capacity. List load: "We couldn't load classes. Try again." |
| Success | Use the returned booking, whether new or existing: confirmed → Confirmation, payable pending → Review and pay on that booking, otherwise pending → Check status. Do not submit a second join. |
| Locked by tier | Show the locked pattern on entitlement refusal, not from discovery. |

Code field: no auto-capitalization or autocorrect; allow paste, trim surrounding whitespace only, and preserve case. On `429 RATE_LIMITED`, keep the code and show "Too many attempts. Try again in {wait}." Disable submission until the server's `Retry-After` (seconds) has elapsed; announce when retry is available, not every tick. Never auto-resubmit.

If the outcome of a join is unknown, use Payment and booking recovery before allowing another join.

## 6. Class detail

For a listed class: title, session time range and listed price, coach profile link if available, and "Join class". The button starts a booking via `POST /bookings` with the listed class ID. A code join doesn't pass through this detail screen.

| State | Behavior |
| --- | --- |
| Empty | N/A |
| Loading | "Loading class…" |
| Error | "We couldn't load this class. Try again." When joining, use Booking refusals and Payment and booking recovery. |
| Success | Use the same returned-booking routing as code join. |
| Locked by tier | Show the locked pattern on entitlement refusal. |

Waitlists are a Phase 2 API dependency; no "Join waitlist" action without a contract.

## 7. Review and pay

Used by courts, lessons and classes for a pending booking with `requires_action` and a returned `paymentAction`. The booking write supplies the final price; PR #11 has no separate hold or preview quote endpoint. Title **Review and pay**. Order:

1. Summary `Card`: item, date and time, venue and people when known. Before a write, users can change their selection. Once a booking exists, don't offer "Change" as a new booking while its hold or payment is unresolved.
2. Price `Card`, a list from the returned `BookingPricing`:

| Row | Example label |
| --- | --- |
| `subtotalCents` | Court time / Lesson / Class |
| `feeCents` | "Fees" |
| `totalCents` | "Total" (`subheading`) |

3. Itemized platform/Stripe fees and cancellation policy text require Phase 2 contract support. Omit unavailable rows and policy text; never derive a breakdown.
4. Payment: new card in **Stripe Payment Element** (web) / **Stripe PaymentSheet** (mobile) using the returned intent, themed with the `packages/ui` colors. Card data never touches Courtside fields. Saved-card selection and "Save this card" need a supported Stripe/API integration; hide them until then.
5. `Button primary lg` "Pay {total}".

Optional for courts, once open decision 5 is settled: "Split with partners" adds partner email fields and shows each share and the total before paying; success lists "Paid" or "Waiting" per person as text.

Coach commission (Starter 10%, Tour Pro 0% platform commission; Stripe fees still apply) is taken from the coach's side and is not a line on the player's bill. Never calculate fees in the client. Store billing is not used for court time, lessons or classes.

| State | Behavior |
| --- | --- |
| Empty | No saved card: show the new-card form directly. |
| Loading | "Loading price…"; Pay disabled. After tapping Pay: "Processing payment"; block double submit. |
| Error | Use Payment and booking recovery below. If the booking total differs from the listed price: "The price changed to {total}. Review before paying." No charge until tapped. |
| Success | Route by the authoritative booking status, not the Stripe SDK result alone. |
| Locked by tier | The booking write can return the locked pattern instead of opening payment. |

Hold countdown requires API-supplied expiry; don't infer it from club capabilities. If supported later, show "Held for {m:ss}", announcing only at 2 minutes, 30 seconds and expiry.

Price rows are a real list or table so each label is read with its amount. The Pay button name includes the total. Stripe fields must show visible focus and errors in text; check them with screen readers in the UI PR.

### Payment and booking recovery

- **Offline before submit:** use the shared offline state. Don't queue a booking or Pay. After reconnect, the player explicitly submits.
- **Lost write response or disconnect after Pay:** "We're checking your booking. Don't pay or book again." Don't resubmit Pay on reconnect or sign-in. Use "Check status": read `GET /bookings/{bookingId}` when the ID is known; otherwise replay the original booking or code-join request with the exact same body and `Idempotency-Key` to recover its outcome. Keep the attempt identity across reconnect/navigation. Never use an old key for changed input. On `IDEMPOTENCY_CONFLICT`, stop and recover the original attempt rather than sending a new key. On `IDEMPOTENCY_IN_PROGRESS`, wait and check again with backoff.
- **Payment or resource still processing:** check the booking's `status`, `paymentState`, `failureReason`, `retryable` and `paymentAction`. If payment is `processing`, or payment has succeeded but the resource is not confirmed, use the pending screen and poll. Don't offer Pay or a new booking.
- **Card expired, declined or authentication failed:** use local copy from the Stripe SDK's structured result or the authoritative booking state, never provider text. For `card_expired`: "Your card has expired. Use a different card." For a decline: "Your card was declined. Try another card." For failed authentication: "We couldn't verify your card." If the booking is pending, retryable and still `requires_action` with a live reservation and returned payment action, retry on the **same** intent via Stripe; "Use a different card" opens the new-card entry without a new booking or key.
- **Ambiguous club hold or write:** use the pending message and the same recovery reads/replay, not the availability-read retry. Wait for the server to reconcile the provider outcome. Don't create another hold, book again or send the player to the club website while unresolved. An approved external booking link is a separate user choice only when no integrated write is in doubt.
- **Terminal failure:** use local copy for the known reason, e.g. "Your hold ended." for `hold_expired`. A fresh booking and new key require a terminal retryable failure, authoritative resolution of the old hold and payment, and an explicit new selection/submit by the player. If payment or refund is still unresolved, show "Check status", not "Choose another time". Never reuse the original key to make a new booking.

## 8. Confirmation

The API may return a pending booking before the resource or payment confirms; creation alone is not confirmation.

- **Confirmed:** `Alert success` "You're booked." Card: summary and amount paid when applicable. Omit provider confirmation reference, policy and receipt delivery claims unless a contract supplies them. Primary "Done"; secondary "View my bookings".
- **Pending:** title **Confirming your booking**. "We're confirming your booking. Don't pay or book again." Poll the status; offer "Check status".
- **Failed:** "We couldn't confirm this booking." Add local copy for confirmed payment outcomes, e.g. "Your payment was refunded." only for `paymentState: refunded`. Use Payment and booking recovery to decide whether to show "Check status" or "Choose another time".

Free classes use the confirmed layout without payment rows.

| State | Behavior |
| --- | --- |
| Empty | N/A |
| Loading | "Loading your booking…" |
| Error | "We couldn't check your booking. Don't pay again. Check My bookings." with "Try again". |
| Success | Confirmed layout. |
| Locked by tier | N/A |

Focus the title; announce the change from pending to confirmed or failed. On the authoritative transition to confirmed, the server enqueues both OneSignal push and Resend email once per booking and channel. Skip push if unavailable (including no registered token) or opted out; still send email. Delivery failures and skips never undo confirmation. If offering an optional push prompt after success, explain that it enables future alerts; it is not a prerequisite for confirmation or email.

## 9. My bookings

Segments **Upcoming** and **Past**. `Card` per booking: type `Badge`, title, date, time, place if known, and status from the booking and payment states. Opening one shows the confirmation details. Show "Cancel booking" only for supported bookings; the idempotent cancel action opens a `Dialog`: "Cancel this booking?" with "Cancel booking" and "Keep booking". A specific refund estimate and policy require Phase 2 API support; don't calculate or promise a refund. If eligibility isn't known, don't infer it; for courts without cancellation support offer no integrated cancel action.

| State | Behavior |
| --- | --- |
| Empty | "No upcoming bookings." with "Find a court". Past: "No past bookings." |
| Loading | "Loading bookings…"; in dialog, "Cancelling". |
| Error | "We couldn't load your bookings. Try again." For `CANCELLATION_NOT_ALLOWED`: "This booking can't be cancelled here." When the outcome is unknown or `cancellation_pending`: "Cancellation is being confirmed." Check the booking before allowing another cancellation. |
| Success | "Booking cancelled." Add "Your payment was refunded." only when the API reports `paymentState: refunded`. |
| Locked by tier | N/A |

## 10. Player profile

Title **Profile**. Sections as `Card`s:

1. **Player card:** display name, self-reported UTR and NTRP, Courtside rating with "Provisional" or "Established" `Badge`, dominant hand, backhand, surface, home city and radius. "Edit". Ratings use `metric`; Courtside rating is read-only and rounded.
2. **Virtual tennis bag:** rackets, string setup, tension (with unit). "Add racket", edit, remove (with confirm).
3. **Membership and billing:** from `GET /me/entitlements`, current plan `Badge` (Qualis, Masters, Grand Slam), billing provider and trial expiry when present, and granted access. Use "View current plan" until a plan catalog ships.
4. **Account:** email, "Sign out".

Connected apps (Apple Health, Health Connect) are added with the phase that builds them. Strava is in the product spec but not a v1 dependency per architecture, so it is not shown.

**Edit player card:** same fields, choices and validation as [Player setup](foundation.md#7-player-setup), except skill band. Load the current profile and send all writable values on replacement `PUT`, preserving unedited values. Never send `provisionalSkillBand` on edits. Primary "Save"; ghost "Cancel". Leaving with changes asks "Discard changes?".

**Virtual tennis bag ship gate:** hide the section until Phase 2 storage and read/write APIs ship. Racket form: Racket (required), String, Tension (number), Unit (lb or kg). "Save racket".

**Plans and saved cards ship gate:** PR #11 has no plan catalog or saved-card listing/add/remove operations. Hide the plan comparison, purchase, and saved-card management until the corresponding Phase 2 APIs ship. Once approved, plans show server-provided prices, features and trial terms for Qualis, Masters and Grand Slam, without advertising deferred features. Digital tier purchases follow open decision 6 (Stripe Billing on web, store billing on native).

| State | Behavior |
| --- | --- |
| Empty | Missing player card value: "Not set". Bag: "No rackets yet. Add one to track your strings." Cards: "No saved cards." |
| Loading | Per section: "Loading…"; one failing section does not block others. Saving: "Saving". |
| Error | "We couldn't load this section. Try again." / "We couldn't save. Try again." / "We couldn't remove this card. Try again." Field errors as in setup. |
| Success | "Profile saved." / "Racket saved." / "Card removed." |
| Locked by tier | Nothing on this screen is locked for Qualis. Features from higher tiers appear only on Plans. |

Accessibility: each section has a heading. Action names include their object: "Edit player card", "Remove Visa ending 4242". "UTR" is labelled "Self-reported UTR", and values read with their label.

## Acceptance checks

- [ ] QA booking journey: court, lesson and class each go from search to confirmation in Stripe test mode on web and mobile.
- [ ] Exercise offline before Pay and disconnect after Pay; verify no automatic payment, and recover with a booking read or same-key replay as appropriate.
- [ ] Exercise duplicate taps and server in-flight replay, expired and declined cards (same intent for recoverable attempts), and a reconciled terminal failure (explicit new booking/key only). Verify no second charge or seat.
- [ ] Exercise a lost slot, pending confirmation, an unavailable club read, an ambiguous hold/club write, and link-only booking. Verify no new write or link-out while the previous outcome is unresolved.
- [ ] Deny location permission and find courts and coaches by manual city/state or unfiltered browse.
- [ ] Verify an unscreened player joining by code and by listing, a screened minor refused a lesson or ineligible class, and a Grand Slam priority refusal. Check distinct copy/navigation, no payment or reservation on refusal, and no upgrade for age, role or capacity errors.
- [ ] Verify a mixed-case class code, existing booking replay, and `Retry-After` gating with no automatic resubmit.
- [ ] Verify one push and one email per confirmed booking, including webhook replay, and email still sent when push is unavailable or declined.
- [ ] Totals match server pricing for each tier; Security & Privacy approves payments. When the catalog ships, validate prices, billing periods, trial terms and fees against the [product spec](../spec/courtside.md) and founder-approved launch pricing; verify Starter Coach 10% and Tour Pro 0% platform commission separately from the player bill.
- [ ] Every state is screenshotted in light and dark mode on the UI PR.
- [ ] Complete the journeys with keyboard only, VoiceOver and TalkBack. Verify visible labels in names, error focus, result and confirmation/receipt announcements (where receipt status is available), and that sticky content doesn't obscure focused controls. No target under 44 px and no sideways scroll at 320 px.
