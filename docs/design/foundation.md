# Foundation: sign-up, sign-in and role onboarding

Phase 1, web (`apps/web`) and mobile (`apps/mobile`). Exit check: sign-up works on both in staging. Read the [shared conventions](README.md) first; they cover tokens, layout widths, offline, contrast and accessibility rules.

Request fields, limits and error codes follow the API contract in [PR #11](https://github.com/patelneev11/courtside-v1/pull/11) (`docs/api/openapi.yaml`), not merged when this was written.

## Flow

```text
Welcome → Choose role → Sign up → Check your email → Sign in
                                → (under 13) Can't create an account
Sign in → (role, setup unfinished) same-device draft step if available, otherwise step 1
        → Book (player) or Coach home (coach)
```

The API owns identity, roles and age eligibility. A person picks `player` or `coach` before sign-up because both are sent in one request; `admin` is never offered. Sign-up does not start a session. Adding a second role later is not part of this spec.

Web routes and native screens use the same names, order and copy. Signed-out screens have no tab bar or navigation.

**Common layout:** `ScreenContainer` → wordmark (text "Courtside") → `display` title → one `body` line → form in a `Card` (on phones the form may sit directly on the background) → primary `Button size="lg"` → secondary links. Web pages are 480 px max, centered. On native, keyboard "Next" moves through fields and "Done" submits.

## 1. Welcome

Title **Courtside**. Body: "Book courts, lessons and classes near you." Primary "Create account"; secondary "Sign in". No artwork is required; if added, use filled silhouettes only, marked decorative.

| State | Behavior |
| --- | --- |
| Empty | N/A (static) |
| Loading | While checking an existing session, show "Loading…" and no buttons; then route per the flow. |
| Error | Session check fails: show the normal screen. |
| Success | Buttons open Choose role or Sign in. |
| Locked by tier | N/A |

Screen reader: title is the heading; the two buttons read "Create account" and "Sign in".

## 2. Choose role

Title **How will you use Courtside?** A `RadioGroup` of two cards, stacked on phones and side by side from 768 px:

| Option | Title | Description |
| --- | --- | --- |
| `player` | I'm a player | Book courts, lessons and classes. |
| `coach` | I'm a coach | Set up your profile to teach on Courtside. |

Selected card: 2 px `primary` border, radio mark and the word "Selected". Nothing is preselected. Primary "Continue"; ghost "Back". Nothing is saved until Sign up.

| State | Behavior |
| --- | --- |
| Empty | No selection. Submitting shows "Choose player or coach." |
| Loading | N/A (no request) |
| Error | Only the empty-selection message. |
| Success | Go to Sign up with the role. |
| Locked by tier | N/A. Both roles are free. |

Screen reader: a radio group named by the title; each option reads title, description, "1 of 2" and checked state. Arrow keys move between options on web.

## 3. Sign up

Title **Create your account**. Above the form: "Signing up as a {player or coach}." with ghost "Change".

| Field | Control | Autofill (web) | Helper / errors |
| --- | --- | --- | --- |
| Name (optional) | `Input text` | `name` | None. |
| Email | `Input email`, required | `email` | "Enter your email." "Enter an email address, like name@example.com." |
| Password | `Input password`, required | `new-password` | See Password. |
| Date of birth | Month, Day, Year, all required | `bday-month`, `bday-day`, `bday-year` | See Date of birth. |

Consent line above the button: `{approved terms and privacy wording}` (founder gate; do not ship placeholder text). Primary: "Create account". Below: "Already have an account? **Sign in**".

The request sends `email`, `password`, `role`, `dateOfBirth` (`YYYY-MM-DD`) and `name` if entered.

### Password

12 to 128 characters. Helper, always visible before typing: "Use 12 to 128 characters." Errors: "Enter a password." "Use at least 12 characters." "Use 128 characters or fewer."

- No composition rules, strength meter or "confirm password" field.
- Do not set `maxLength` on the field; it silently cuts pasted passwords. Show the error instead.
- Spaces are allowed; do not trim.
- "Show" / "Hide" button, at least 44 × 44 px, named "Show password" / "Hide password". Paste and password managers work.

### Date of birth

Three numeric text fields in one group labelled **Date of birth**, in the device locale's order. Helper: "We use this to check which account you can have. We don't save your birth date."

- Neutral age screen: start empty, with no prefill, default date or calendar picker. Do not mention 13 or 18 before submission.
- The client checks only that the date is complete, real and not in the future. The server decides age (calendar years, current UTC date); the client never calculates or caches it.
- Never put the value in storage, saved drafts, URLs, logs, error reports or analytics. It is never shown again.
- Errors, one message for the group: "Enter your date of birth." "Enter a real date, including a 4-digit year." "Your date of birth can't be in the future."

Accessibility: web uses `fieldset` and `legend` with visible "Month", "Day" and "Year" labels; on native use "Month, date of birth", "Day, date of birth" and "Year, date of birth". Use a numeric keypad (`inputMode="numeric"`, not a spinner). Do not auto-advance between fields. The helper and group error are read with each field; only the wrong field is marked invalid, and focus moves to the first one. Each field is at least 44 px high and wide, and the group wraps at 320 px.

### States

| State | Behavior |
| --- | --- |
| Empty | Blank fields; button enabled. Validate on submit, then re-validate a field (or the whole date group) when it changes. |
| Loading | Button `loading`, label "Creating account"; fields disabled. Submit once. |
| Error | Field errors inline; see the table below. Keep all entries, except after `AGE_INELIGIBLE`. |
| Success | Clear the password and birth date from memory; go to Check your email. |
| Locked by tier | N/A |

| API response | Behavior and copy |
| --- | --- |
| `400 VALIDATION_ERROR` | Map recognized field identifiers and validation details from `error.details` to the local field copy above. For unrecognized or non-field errors, show "Check your details and try again." Never render `error.message` or raw detail text. |
| `403 AGE_INELIGIBLE` | Clear the form and replace it with Can't create an account. |
| `403 ROLE_INELIGIBLE` | `Alert error`: "Coach accounts are for people 18 or older. You can sign up as a player." `Button secondary` "Sign up as a player" switches the role and keeps the other entries; the person still presses "Create account". |
| `409 EMAIL_IN_USE` | On the email field: "We couldn't create an account with that email. Try signing in or use another email." |
| `429 RATE_LIMITED` | With `Retry-After`, show "Too many attempts. Try again in {wait}." Disable the rate-limited action for the server's wait in seconds and announce when retry is available. No automatic retry. If the header is unavailable, show "Too many attempts. Try again later." without inventing a wait. |
| Anything else | "Something went wrong. Try again." |

### Can't create an account

Under 13. Title **We can't create an account for you**. Body: "You don't meet the requirements to create a Courtside account." One button, ghost "Back to start" (Welcome). No retry link, date field, parental-consent path or override. Nothing is created and no email is sent. Focus moves to the title.

| State | Behavior |
| --- | --- |
| Empty | N/A |
| Loading | N/A |
| Error | This screen is the result; no further errors. |
| Success | N/A |
| Locked by tier | N/A. A plan cannot change this. |

### Accounts for ages 13–17

Sign-up is the same and succeeds for players only. The server sets `isMinor`; the client cannot write it.

- Account and profile are private. Never show age, a "minor" badge or participation data to others.
- No coach sign-up and no public coach profile.
- The API may refuse a booking or class (`MINOR_BOOKING_RESTRICTED`). One-to-one lessons are refused.

## 4. Check your email

Shown after sign-up. Title **Check your email**. Body: "We sent a link to {email}. Open it to confirm your address." Primary "Continue to sign in" (email prefilled); secondary "Send again"; ghost "Use a different email" (Sign up).

| State | Behavior |
| --- | --- |
| Empty | N/A |
| Loading | "Send again" shows "Sending". Opening the link: "Confirming your email…". |
| Error | "We couldn't send the email. Try again." Rate limit as in Sign up. `VERIFICATION_TOKEN_INVALID`: "That link has expired or was already used." with an email field and "Send a new link". |
| Success | Resend: "If this address needs confirming, we sent a link." Link confirmed: "Email confirmed." with "Continue to sign in" (confirming does not sign in). |
| Locked by tier | N/A |

The link must work when opened on a different device from the one used to sign up.

## 5. Sign in

Title **Sign in**. Use the official Courtside logo unchanged and the Courtside gradients on decorative surfaces, with a solid AA-contrast form surface. Fields: Email (`email`, autofill `email`/`username`), Password (`password`, `current-password`). Keep the accessible **Show password** / **Hide password** toggle, paste and password-manager support. Primary **Ace it** submits the form. Links: "Forgot password?" (see open decision 2) and "New to Courtside? **Create account**".

- **Tennis player:** use a filled athletic silhouette, never a stick figure. By default the player serves or rallies a ball. If the scene offers an optional serve action, use a labelled button operable by touch, keyboard and assistive technology that never submits the form. Otherwise treat the scene as decoration; it is never required form input. Password focus or input stops play and seats the player on a courtside bench; password blur resumes play. Explicit **Hide password** seats the player and **Show password** resumes play. A toggle takes precedence over blur from moving focus to it; the next password focus or input seats the player again. React only to these events, never to password content, length or validity.
- **Motion:** keep the scene from shifting the form. If automatically started motion lasts longer than five seconds, provide a labelled, keyboard- and screen-reader-operable pause control; password or toggle events do not override an explicit pause. Give **Ace it** a snappy press using shared motion tokens; keep loading and success tied to the actual sign-in result, not the animation. With reduced motion (Web `prefers-reduced-motion`, iOS Reduce Motion and Android reduced animations), swap static seated/ready poses and use an immediate press state; no ball travel or looping animation.
- **Google sign-in:** place **Continue with Google** below the email/password action as a separate OAuth option. The standalone prototype demonstrates the entry only and must not collect credentials or claim to authenticate. Production shows the button only after Google OAuth and an approved callback are supported on that platform; cancellation or failure returns to the usable email/password form.

Do not apply the 12-character minimum here; the API accepts 1–128 and decides. Web gets a CSRF token before signing in and uses the session cookie; native keeps its bearer credential in OS secure storage.

| State | Behavior |
| --- | --- |
| Empty | Blank fields (email prefilled after sign-up); errors only after submit: "Enter your email.", "Enter your password." |
| Loading | Label "Signing in"; fields disabled. |
| Error | `INVALID_CREDENTIALS`: `Alert error` above the form, "Email or password is incorrect." Never say which. Keep the email, clear the password, focus the password. `RATE_LIMITED` and other errors (including `CSRF_INVALID`, after fetching a new token): copy as in Sign up. Offline or connection failure: follow the [shared offline rules](README.md#states), keep the email, re-enable the form and wait for an explicit retry; do not queue credentials or show success. |
| Success | Route by the flow above, or resume an allowlisted relative in-app `next` after [validation](marketing.md#routing). Reject external and protocol-relative URLs; if a requested destination is invalid or unavailable, use `/home`. |
| Locked by tier | N/A |

## 6. Forgot and reset password

The API contract has no reset endpoint yet (open decision 2).

**Forgot:** title **Reset your password**; Email field; primary "Send reset link"; ghost "Back to sign in". **Reset** (from the link): title **Choose a new password**; New password (`new-password`, same 12–128 rules, copy and show/hide control as [Password](#password)); primary "Save password".

| State | Behavior |
| --- | --- |
| Empty | Blank field. |
| Loading | "Sending" / "Saving". |
| Error | Password errors as in Sign up. "Something went wrong. Try again." Invalid or expired link: "That link has expired." with "Send a new link". |
| Success | Forgot: "If an account exists for {email}, we sent a reset link." (same text either way). Reset: "Password saved. Sign in with your new password." |
| Locked by tier | N/A |

## 7. Player setup

Three steps (the player card). Header: `caption` "Step {n} of 3", title, "Back" (ghost). Primary "Continue" / "Finish". "Skip for now" (ghost) on steps 2 and 3. Continue, Back and Skip update only an account-scoped, same-device draft and step; there are no intermediate profile writes. The draft contains only setup answers and progress, never sign-up credentials or date of birth. Resume this draft after sign-in if available and the profile is still missing; without it, start at step 1. Cross-device resume needs a draft/progress API.

| Step | Title | Fields (profile column) |
| --- | --- | --- |
| 1 | About you | Display name (`display_name`, required, prefilled from the sign-up name if given); City (`home_city`), State (`home_state`), ZIP (`home_zip`); "Search radius (miles)" number 1–100, default 15 (`home_radius_miles`) |
| 2 | How you play | Dominant hand: Right, Left, Ambidextrous. Backhand: One-handed, Two-handed. Preferred surface: Hard, Clay, Grass, Indoor, Any. |
| 3 | Your level | "Self-reported UTR (optional)" (`self_reported_utr`); "Self-reported NTRP (optional)" (`self_reported_ntrp`); "Your skill band": 3.0, 3.5, 4.0, 4.5 (ADR 0007). Helper: "A starting point only. Your Courtside rating stays provisional until five rated matches." |

No location permission is required. Home ZIP and radius are player-card values, not inputs to the current discovery APIs.

On Finish (or Skip on the final step), send one initial `PUT /profiles/player/me` with the complete writable profile assembled from the draft. Send skipped nullable fields as unset (`null`) and the chosen or default radius. Send `provisionalSkillBand` only if the player confirmed a band on initial setup; if skipped, omit it so the server seeds the default 1500. Never send server-owned rating, confidence or tier values. Clear the draft after successful setup. If the write outcome is unknown, read the profile before retrying initial setup; an existing profile must not be reseeded.

| State | Behavior |
| --- | --- |
| Empty | Only display name and radius prefilled. Steps 2 and 3 can be skipped. |
| Loading | Resuming: "Loading your profile…". Saving: "Saving". |
| Error | "Enter a display name." "Enter a radius from 1 to 100 miles." "Enter a 5-digit ZIP code." "Enter a UTR from 1 to 16.5." "Enter an NTRP from 1 to 7." Save failure: "We couldn't save your profile. Try again." Keep the draft. |
| Success | `Alert success` "You're set up." on the Book screen. |
| Locked by tier | N/A. Qualis includes the whole player card. |

Accessibility: "Step 2 of 3, How you play" is announced on step change; each choice set is a radio group with a group label; rating fields use a decimal keypad and include "self-reported" in their names.

## 8. Coach setup

One step; the rest of the coach profile belongs to the Phase 5 coach app. Title **Set up your coach profile**. Only adults reach this step. Fields: Display name (required), City (required), State (required). No ZIP (not writable for coaches in the core schema), rates, certifications or payout setup here. Primary "Finish" sends one complete initial `PUT /profiles/coach/me`, with unset/default values for uncollected fields and `isPublic: false`. Do not run initial setup over an existing profile.

| State | Behavior |
| --- | --- |
| Empty | Display name prefilled from the sign-up name if given. |
| Loading | "Saving". |
| Error | "Enter a display name." "Enter your city." "Enter your state." "We couldn't save your profile. Try again." |
| Success | Go to Coach home. |
| Locked by tier | N/A. Starter Coach includes a profile. |

## 9. Coach home (placeholder)

Title **You're set up, {display name}**. Body: "Your profile is private. Coaching tools are not available yet." Button "Sign out".

| State | Behavior |
| --- | --- |
| Empty | This is the whole screen. |
| Loading | "Loading…" |
| Error | "We couldn't load your account. Try again." |
| Success | As described. |
| Locked by tier | N/A |

## Acceptance checks

- [ ] A new player and a new coach can each pick a role, sign up, sign in and finish setup on web and mobile.
- [ ] Under 13 is refused with nothing created; ages 13–17 can sign up as a player and not as a coach (boundary dates tested against the API).
- [ ] Passwords of 11 and 129 characters are refused; 12 and 128 are accepted, including pasted ones.
- [ ] The birth date appears in no storage, log or analytics event.
- [ ] Sign-in resumes the same-device draft at the right step; without a draft, unfinished setup starts at step 1. No profile write before Finish or final Skip.
- [ ] Sign-in player serves or rallies by default, sits on password focus/input or Hide, and resumes on blur or Show unless explicitly paused. Check keyboard and touch, pause control where required, static poses with reduced motion, and truthful Ace it loading/error feedback. Submit offline and drop the connection in flight; verify that the form recovers without an automatic submit or false success. Check the Google prototype entry and the production availability gate.
- [ ] Finish preserves all earlier answers in the replacement payload; Skip seeds the default rating once, a confirmed band seeds once, and later profile edits preserve other values without reseeding.
- [ ] Every state above renders in light and dark mode (screenshots on the UI PR).
- [ ] Each flow is completed with keyboard only, VoiceOver and TalkBack.
- [ ] No target under 44 px; no sideways scroll at 320 px; password managers can fill and save.
