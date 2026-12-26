# 0005 — Club adapter interface

**Status:** Proposed — founder gate

## Problem

The spec requires live court availability and bookings only for consenting clubs. Provider inventory, reservation and cancellation APIs will differ; an availability response alone is not a booking guarantee.

## Options

- **Embed provider calls in booking flows:** quick for one vendor, but leaks provider behavior into the product and payments.
- **Require identical vendor capabilities:** simple for callers, but would exclude clubs without holds or webhooks.
- **Normalize core operations and declare capabilities:** stable product contract without pretending providers behave alike.

## Decision

Define a server-only `ClubAdapter` in `packages/integrations`, scoped to a configured club: `getAvailability(window)`, `hold(slotRef, requestId)`, `book(slotOrHoldRef, requestId)`, and `cancel(bookingRef, requestId)`. Declare hold, cancellation and webhook support explicitly; unsupported operations return a typed outcome. A bookable adapter must support safe confirmation and reconciliation. Normalize opaque references, timestamps with club timezone, quoted currency and minor units, and booking outcomes. Apply timeouts and backoff to safely repeatable calls; reconcile ambiguous writes before retrying.

Build club by club as partners sign. Candidates are CourtReserve (confirm plan and club access), PlayByPoint, Club Automation and Rec; exclude PlayYourCourt. Without approved API access or safe booking support, deep-link to the club’s own booking page; Courtside collects no payment or confirmation on that path. For integrated bookings, `services/api` owns payments and booking state and reports success only after provider confirmation and required payment. Start with fake adapter fixtures.

**Founder gate:** Approve the first club/provider, signed agreements, data and booking permissions, commercial terms and live credentials. Listing a provider in the spec is not authorization.
