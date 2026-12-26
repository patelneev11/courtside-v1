# Book and Profile

Phase 2, player app on web and mobile: courts, coaches, classes, Stripe payments and fees, confirmations and the player profile. Read the [shared conventions](README.md) first; they cover tokens, layout widths, offline, session expiry, contrast and accessibility rules.

Not covered: tournaments, gear marketplace, chat, class homework and feedback, coach tools, and v2 features (SMS alerts, calendar sync, weather alerts).

## Navigation

Only built sections appear: **Book** and **Profile**, as a bottom tab bar on mobile (and narrow web) and a top bar on wide web. Each item has text, is at least 44 px, and marks the current one with `primary` indicator plus selected state (`aria-current="page"` / tab `selected`).

Book has three tabs, **Courts**, **Coaches**, **Classes**, and a "My bookings" button.

**Booking path:** list → detail → Review and pay → Confirmation. Back keeps the previous filters and selection.

## Tier rules on these screens

Qualis can book courts, lessons and classes and search. Nothing in basic booking is locked. Tiers change:

- **Fees:** the quote from the API lists them. Qualis pays the platform booking fee, Masters a smaller one, Grand Slam none; Stripe fees apply to all.
- **Priority access:** Grand Slam gets priority for peak-hour courts and coach classes. When the API marks a slot or class as priority-only, show it as locked.

**Locked pattern:** `Badge accent` "Grand Slam", text "Grand Slam members can book this now." plus "Opens to everyone {date, time}." when provided, and `Button secondary` "See plans". The accessible name includes "locked, Grand Slam priority". Never offer payment for a locked item.

## 1. Courts

Title **Book**. Filters in a `Card`: Location (prefilled from home city/ZIP), Radius, Date (today default), Time of day. Results are one `Card` per club: name, distance, surface `Badge`, then:

- **Bookable club:** time-slot buttons "{time} · {price}", wrapping, 44 px high. Selecting one opens Court detail.
- **Link-only club:** `Badge` "Books on club site" and "Book on {club} site" (opens externally). Helper: "Courtside doesn't take payment or confirm this booking."

Google Maps is optional; if shown, the list stays the primary, complete view and every map marker's content is available in it.

| State | Behavior |
| --- | --- |
| Empty | "No courts match. Try another date or a wider radius." Button "Clear filters". No location set: "Enter a city or ZIP to find courts." |
| Loading | Filters stay; "Loading courts…"; three skeleton cards. |
| Error | All: "We couldn't load courts. Try again." One club: inside its card, "Live times unavailable for {club}." with "Retry"; others still show. |
| Success | "{count} clubs found" announced; cards sorted by distance. |
| Locked by tier | Priority slots show the locked pattern. |

Screen reader: slot name "{time}, {court}, {club}, {price}". Filter changes announce the new count without moving focus.

## 2. Court detail

Club name (`display`), address with "Get directions", court and surface, date, chosen time and duration (only durations the club returns), price, cancellation policy `{policy}`. Sticky bottom bar on phones, side panel on wide web: price and "Continue to payment". Sticky content must not cover the focused element.

| State | Behavior |
| --- | --- |
| Empty | No time chosen: "Choose a time." and "Continue to payment" disabled. |
| Loading | "Checking availability…". If the club supports holds, Continue places one. |
| Error | "That time was just booked. Choose another." with refreshed slots. Other: "We couldn't reach {club}. Try again." |
| Success | Go to Review and pay. |
| Locked by tier | Locked pattern replaces Continue. |

## 3. Coaches

Filters: Location, Radius, price range. Coach `Card`: name, city, distance, "From {rate}/hr", certifications as neutral `Badge`s, rating "{average} ({count} reviews)" when present. Whole card opens the profile. Only public profiles appear.

| State | Behavior |
| --- | --- |
| Empty | "No coaches nearby yet. Try a wider radius." |
| Loading | "Loading coaches…" with skeletons. |
| Error | "We couldn't load coaches. Try again." |
| Success | "{count} coaches found". |
| Locked by tier | N/A. All tiers can search and view. |

Card name: "{name}, {city}, from {rate} per hour, rated {average} out of 5, {count} reviews". Initials avatar when there is no photo; photos are decorative because the name is adjacent.

## 4. Coach profile

Name (`display`), city, rate, certifications, **Playing background**, **About**, **Reviews** (verified student reviews: score, text, first name, date), then **Available lesson times** by date as slot buttons, and "Book lesson". Reviews come before payment. Wide web: availability in the side panel.

| State | Behavior |
| --- | --- |
| Empty | "No reviews yet." / "No lesson times open. Check back later." Hide other blank sections. |
| Loading | "Loading profile…" |
| Error | "We couldn't load this coach. Try again." Removed: "This coach is no longer available." with "Back to coaches". Slot taken: "That time was just booked. Choose another." |
| Success | Selected time shows "Selected"; "Book lesson" opens Review and pay. |
| Locked by tier | Locked pattern on priority times, if the API returns any. |

Times are grouped under date headings; slot name "{weekday} {date}, {time}, {duration}". Scores read as "{n} out of 5".

## 5. Classes

`Input` "Class code" with "Find class", then **Your classes** (upcoming sessions and coach reminders text), then **Classes near you** if the API offers discovery. Class `Card`: title, coach, next session, price, "{n} spots left".

| State | Behavior |
| --- | --- |
| Empty | "You haven't joined a class. Enter the code from your coach." |
| Loading | "Finding class" on the button; "Loading classes…" for lists. |
| Error | "That code didn't match a class. Check it and try again." Other: "We couldn't load classes. Try again." |
| Success | Code found opens Class detail. |
| Locked by tier | Priority classes show the locked pattern. |

Code field: auto-capitalize characters, no autocorrect, paste allowed, trims spaces.

## 6. Class detail

Title, coach (link to profile), schedule (every session, club, court), level, price and what it covers (one session or series, as quoted), spots, cancellation policy, "Join class".

| State | Behavior |
| --- | --- |
| Empty | N/A |
| Loading | "Loading class…" |
| Error | "We couldn't load this class. Try again." Cancelled: "This class was cancelled." |
| Success | Paid: Review and pay. Free: join, then Confirmation. Already joined: "You're in this class." with "View booking". |
| Locked by tier | Locked pattern replaces "Join class". |

Full class: "This class is full." If the API provides a waitlist, "Join waitlist" (no charge shown or taken); success "You're on the waitlist."

## 7. Review and pay

Used by courts, lessons and classes. Title **Review and pay**. Order:

1. Summary `Card`: what, where, who, date, time, with "Change".
2. Price `Card`, a list from the API quote:

| Row | Example label |
| --- | --- |
| Item | Court time / Lesson / Class |
| Platform fee | "Booking fee ({tier})". Grand Slam: "Booking fee: {zero amount}". |
| Stripe fee | "Card processing fee" |
| **Total** | "Total" (`subheading`) |

3. Cancellation policy `{policy}`.
4. Payment: saved card or new card in **Stripe Payment Element** (web) / **Stripe PaymentSheet** (mobile), themed with the `packages/ui` colors. Card data never touches Courtside fields. "Save this card" unchecked by default.
5. `Button primary lg` "Pay {total}".

Optional for courts, once open decision 5 is settled: "Split with partners" adds partner email fields and shows each share and the total before paying; success lists "Paid" or "Waiting" per person as text.

Coach commission (Starter 10%) is taken from the coach's side and is not a line on the player's bill. Never calculate fees in the client. Store billing is not used for court time, lessons or classes.

| State | Behavior |
| --- | --- |
| Empty | No saved card: show the new-card form directly. |
| Loading | "Loading price…"; Pay disabled. After tapping Pay: "Processing payment"; block double submit; reuse one idempotency key for retries. |
| Error | Declined: "Your card was declined. Try another card." Authentication failed: "We couldn't verify your card. Try again." Price changed: "The price changed to {total}. Review and pay again." (no charge until tapped). Hold expired: "Your hold ended. Choose a time again." Slot lost after payment: "We couldn't book that time. {server refund status}." |
| Success | Confirmation, only after the API reports the booking. |
| Locked by tier | If the API rejects as priority-only, show the locked pattern and no payment form. |

Hold countdown (when a hold exists): "Held for {m:ss}". Do not announce every second; announce once at 2 minutes and 30 seconds remaining, and on expiry. The limit is set by the club's live inventory.

Price rows are a real list or table so each label is read with its amount. The Pay button name includes the total. Stripe fields must show visible focus and errors in text; check them with screen readers in the UI PR.

## 8. Confirmation

The API may answer "accepted" before the club confirms, so this screen has a pending form.

- **Confirmed:** `Alert success` "You're booked." Card: summary, court, amount paid, confirmation number `{reference}`, policy. "We emailed your receipt to {email}." only if the API says it was sent. Primary "Done"; secondary "View my bookings".
- **Pending:** title **Confirming your booking**. "{club} hasn't confirmed yet. Don't book again. We'll update this page and notify you." Poll the status; "Check status" button.
- **Failed:** "We couldn't confirm this booking. {server payment status}." with "Choose another time".

Waitlist and free class use the confirmed layout without payment rows.

| State | Behavior |
| --- | --- |
| Empty | N/A |
| Loading | "Loading your booking…" |
| Error | "We couldn't check your booking. Don't pay again. Check My bookings." with "Try again". |
| Success | Confirmed layout. |
| Locked by tier | N/A |

Focus the title; announce the change from pending to confirmed or failed. Push permission is asked here, after a success, never before, and declining blocks nothing.

## 9. My bookings

Segments **Upcoming** and **Past**. `Card` per booking: type `Badge`, title, date, time, place, status text ("Confirmed", "Pending", "Cancelled", "Refunded"). Opening one shows the confirmation details. "Cancel booking" appears only when the API allows it, and opens a `Dialog`: "Cancel this booking?" with `{refund amount and policy}`, "Cancel booking" and "Keep booking".

| State | Behavior |
| --- | --- |
| Empty | "No upcoming bookings." with "Find a court". Past: "No past bookings." |
| Loading | "Loading bookings…"; in dialog, "Cancelling". |
| Error | "We couldn't load your bookings. Try again." "We couldn't cancel. Your booking is unchanged." When the outcome is unknown: "Cancellation is being confirmed." |
| Success | "Booking cancelled. {server refund status}." |
| Locked by tier | N/A |

## 10. Player profile

Title **Profile**. Sections as `Card`s:

1. **Player card:** display name, self-reported UTR and NTRP, Courtside rating with "Provisional" or "Established" `Badge`, dominant hand, backhand, surface, home city and radius. "Edit". Ratings use `metric`; Courtside rating is read-only and rounded.
2. **Virtual tennis bag:** rackets, string setup, tension (with unit). "Add racket", edit, remove (with confirm).
3. **Membership and billing:** plan name `Badge` (Qualis, Masters, Grand Slam), trial status and end date if any, saved cards ("{brand} ending {last4}", "Remove"), "Add card", "See plans".
4. **Account:** email, "Sign out".

Connected apps (Apple Health, Health Connect) are added with the phase that builds them. Strava is in the product spec but not a v1 dependency per architecture, so it is not shown.

**Edit player card:** same fields, choices and validation as [Player setup](foundation.md#7-player-setup), except skill band. Primary "Save"; ghost "Cancel". Leaving with changes asks "Discard changes?".

**Racket form:** Racket (required), String, Tension (number), Unit (lb or kg). "Save racket". The core schema has no bag table yet; this needs Database and Backend work.

**Plans:** three `Card`s, stacked on phones: Qualis, Masters, Grand Slam with prices, feature list and trial terms from the API catalog; current one says "Current plan". No v2 features are advertised. Purchase controls follow open decision 6 (Stripe on web, store billing on native).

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
- [ ] Declined card, lost slot, pending confirmation and link-only club behave as specified.
- [ ] Totals match the server quote for each tier; Security & Privacy approves payments.
- [ ] Every state is screenshotted in light and dark mode on the UI PR.
- [ ] The journeys are completed with keyboard only, VoiceOver and TalkBack, with no target under 44 px and no sideways scroll at 320 px.
