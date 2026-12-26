# 0002 — API style

**Status:** Proposed

## Problem

Web, independently released mobile clients and provider callbacks need a shared backend. Booking, tier checks and asynchronous job admission must not depend on which client called them.

## Options

- **Versioned REST/JSON:** explicit HTTP contracts for mobile and integrations.
- **Typed RPC or Next.js Server Actions as the public API:** convenient for TypeScript or web, but ties independent clients to application internals.
- **GraphQL:** flexible reads, with added schema and runtime complexity not yet warranted.

## Decision

Use versioned REST/JSON route handlers under `/api/v1` in Next.js on Node.js. Validate requests and responses with shared schemas; use stable error codes and additive changes within v1 so released mobile builds keep working. Web Server Actions may call the same server-side services directly; they are not public contracts. Auth.js backs identity and web sessions; native callers use an approved, revocable user-session credential. Authorize ownership, roles and entitlements on the server.

Use idempotency keys for retried booking and job creation. Return `202 Accepted` with a job ID for asynchronous requests and expose an authenticated status resource. Keep provider webhooks as separate callback routes with provider signature checks and durable event deduplication.

**Consequences:** Start with one web/API deployable and one job worker. Neither client has direct database access or privileged provider credentials.
