# Foundation: sign-up, sign-in and role onboarding

Phase 1, web (`apps/web`) and mobile (`apps/mobile`). Exit check: sign-up works on both in staging. Read the [shared conventions](README.md) first; they cover tokens, layout widths, offline, contrast and accessibility rules.

## Flow

```text
Welcome → Sign up → [Check your email] → Choose role → Player setup → Book
                                                     → Coach setup  → Coach home
Welcome → Sign in → (no role yet) Choose role
                  → (role, setup unfinished) that setup step
                  → Book (player) or Coach home (coach)
```

The API owns identity and roles. A person picks `player` or `coach` here; `admin` is never offered. Adding a second role later is not part of this spec.

Web routes and native screens use the same names, order and copy. Signed-out screens have no tab bar or navigation.

**Common layout:** `ScreenContainer` → wordmark (text "Courtside") → `display` title → one `body` line → form in a `Card` (on phones the form may sit directly on the background) → primary `Button size="lg"` → secondary links. Web pages are 480 px max, centered. On native, keyboard "Next" moves through fields and "Done" submits.

## 1. Welcome

Title **Courtside**. Body: "Book courts, lessons and classes near you." Primary "Create account"; secondary "Sign in". No artwork is required; if added, use filled silhouettes only, marked decorative.

| State | Behavior |
| --- | --- |
| Empty | N/A (static) |
| Loading | While checking an existing session, show "Loading…" and no buttons; then route per the flow. |
| Error | Session check fails: show the normal screen. |
| Success | Buttons open Sign up or Sign in. |
| Locked by tier | N/A |

Screen reader: title is the heading; the two buttons read "Create account" and "Sign in".

## 2. Sign up

Title **Create your account**.

| Field | `Input` | Autofill | Helper / error |
| --- | --- | --- | --- |
| Name | `text`, required | `name` | "Enter your name." |
| Email | `email`, required | `email` | "Enter an email address, like name@example.com." |
| Password | `password`, required | `new-password` | Helper: `{password rules}`. Error: the failed rule. |

Consent line above the button: `{approved terms and privacy wording}` (founder gate; do not ship placeholder text). Primary: "Create account". Below: "Already have an account? **Sign in**".

| State | Behavior |
| --- | --- |
| Empty | Blank fields; button enabled. Validate on submit, then re-validate a field when it changes. |
| Loading | Button `loading`, label "Creating account"; fields disabled. |
| Error | Field errors inline. Account cannot be created: "We couldn't create an account with that email. Try signing in or use another email." Too many tries: "Too many attempts. Wait a few minutes and try again." Other: "Something went wrong. Try again." |
| Success | Go to Check your email if verification is required, otherwise Choose role. |
| Locked by tier | N/A |

## 3. Check your email

Shown only if the API requires verification. Title **Check your email**. Body: "We sent a link to {email}. Open it to continue." Secondary "Send again"; ghost "Use a different email".

| State | Behavior |
| --- | --- |
| Empty | N/A |
| Loading | "Send again" shows "Sending". |
| Error | "We couldn't send the email. Try again." Expired link: "That link has expired." with "Send a new link". |
| Success | `Alert success`: "Email sent." When the link is opened: "Email confirmed." with "Continue". |
| Locked by tier | N/A |

The link must work when opened on a different device from the one used to sign up.

## 4. Sign in

Title **Sign in**. Fields: Email (`email`, autofill `email`/`username`), Password (`password`, `current-password`). Primary "Sign in". Links: "Forgot password?" (see open decision 2) and "New to Courtside? **Create account**".

| State | Behavior |
| --- | --- |
| Empty | Blank fields; errors only after submit: "Enter your email.", "Enter your password." |
| Loading | Label "Signing in"; fields disabled. |
| Error | `Alert error` above the form: "Email or password is incorrect." Never say which. Keep the email, clear the password, focus the password. Rate limit and generic copy as in Sign up. |
| Success | Route by the flow above, or back to the screen that required sign-in. |
| Locked by tier | N/A |

## 5. Forgot and reset password

**Forgot:** title **Reset your password**; Email field; primary "Send reset link"; ghost "Back to sign in". **Reset** (from the link): title **Choose a new password**; New password (`new-password`, helper `{password rules}`); primary "Save password".

| State | Behavior |
| --- | --- |
| Empty | Blank field. |
| Loading | "Sending" / "Saving". |
| Error | "Something went wrong. Try again." Invalid or expired link: "That link has expired." with "Send a new link". |
| Success | Forgot: "If an account exists for {email}, we sent a reset link." (same text either way). Reset: "Password saved. Sign in with your new password." |
| Locked by tier | N/A |

## 6. Choose role

Title **How will you use Courtside?** A `RadioGroup` of two cards, stacked on phones and side by side from 768 px:

| Option | Title | Description |
| --- | --- | --- |
| `player` | I'm a player | Book courts, lessons and classes. |
| `coach` | I'm a coach | Set up your profile to teach on Courtside. |

Selected card: 2 px `primary` border, radio mark and the word "Selected". Nothing is preselected. Primary "Continue".

| State | Behavior |
| --- | --- |
| Empty | No selection. Submitting shows "Choose player or coach." |
| Loading | "Continue" shows "Saving". |
| Error | "We couldn't save your choice. Try again." Selection is kept. |
| Success | Go to that role's setup. |
| Locked by tier | N/A. Both roles are free. |

Screen reader: a radio group named by the title; each option reads title, description, "1 of 2" and checked state. Arrow keys move between options on web.

## 7. Player setup

Three steps (the player card). Header: `caption` "Step {n} of 3", title, "Back" (ghost). Primary "Continue" / "Finish". "Skip for now" (ghost) on steps 2 and 3. Each step saves when continued, so returning resumes there.

| Step | Title | Fields (profile column) |
| --- | --- | --- |
| 1 | About you | Display name (`display_name`, required, prefilled from sign-up); City (`home_city`), State (`home_state`), ZIP (`home_zip`); "Search radius (miles)" number 1–100, default 15 (`home_radius_miles`) |
| 2 | How you play | Dominant hand: Right, Left, Ambidextrous. Backhand: One-handed, Two-handed. Preferred surface: Hard, Clay, Grass, Indoor, Any. |
| 3 | Your level | "Self-reported UTR (optional)" (`self_reported_utr`); "Self-reported NTRP (optional)" (`self_reported_ntrp`); "Your skill band": 3.0, 3.5, 4.0, 4.5 (ADR 0007). Helper: "A starting point only. Your Courtside rating stays provisional until five rated matches." |

No location permission is required; typing a city or ZIP is enough. The client never writes rating or tier fields; the band is sent to the API.

| State | Behavior |
| --- | --- |
| Empty | Only display name and radius prefilled. Steps 2 and 3 can be skipped. |
| Loading | Resuming: "Loading your profile…". Saving: "Saving". |
| Error | "Enter a display name." "Enter a radius from 1 to 100 miles." "Enter a 5-digit ZIP code." Out-of-range rating: the API's accepted range. Save failure: "We couldn't save your profile. Try again." |
| Success | `Alert success` "You're set up." on the Book screen. |
| Locked by tier | N/A. Qualis includes the whole player card. |

Accessibility: "Step 2 of 3, How you play" is announced on step change; each choice set is a radio group with a group label; rating fields use a decimal keypad and include "self-reported" in their names.

## 8. Coach setup

One step; the rest of the coach profile belongs to the Phase 5 coach app. Title **Set up your coach profile**. Fields: Display name (required), City (required), State (required). No ZIP (not writable for coaches in the core schema), rates, certifications or payout setup here. New profiles stay private (`is_public = false`). Primary "Finish".

| State | Behavior |
| --- | --- |
| Empty | Display name prefilled from sign-up. |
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

- [ ] A new player and a new coach can each sign up, pick a role and finish setup on web and mobile.
- [ ] Sign-in resumes unfinished onboarding at the right step.
- [ ] Every state above renders in light and dark mode (screenshots on the UI PR).
- [ ] Each flow is completed with keyboard only, VoiceOver and TalkBack.
- [ ] No target under 44 px; no sideways scroll at 320 px; password managers can fill and save.
