# 0005 — Club adapter interface

**Status:** Proposed — founder gate

## Problem

The spec requires live court availability and bookings only for consenting clubs. Provider inventory, reservation and cancellation APIs will differ; an availability response alone is not a booking guarantee.

## Options

- **Embed provider calls in booking flows:** quick for one vendor, but leaks provider behavior into the product and payments.
- **Require identical vendor capabilities:** simple for callers, but would exclude clubs without holds or webhooks.
- **Normalize core operations and declare capabilities:** stable product contract without pretending providers behave alike.

## Decision

Use a server-only adapter per provider. The core contract, scoped to a configured club, is `listAvailability(window)`, `createBooking(slotRef, requestId)`, and `getBooking(providerRef)` for bookable providers. Declare optional `holdSlot`, `cancelBooking` and webhook support explicitly. Normalize opaque slot and reservation references, UTC timestamps with club timezone, amount in minor units plus currency if quoted, and outcomes (confirmed, unavailable, pending/unknown, failed). Use a stable internal booking ID and reconcile ambiguous provider writes before retrying; never blindly retry a non-idempotent booking call.

The booking service owns payment and state transitions, reconciles payment/provider mismatches, and reports success only after external confirmation and required payment. If safe reconciliation or booking is unsupported, expose only contracted read-only availability, not instant checkout. Start with a fake adapter and contract fixtures before implementing the first approved integration.

**Founder gate:** Approve the first club/provider, signed agreements, data and booking permissions, commercial terms and live credentials. Listing a provider in the spec is not authorization.
