# 0002 — API style

**Status:** Proposed

## Problem

Web, independently released mobile clients and provider callbacks need a shared backend. Booking, tier checks and asynchronous job admission must not depend on which client called them.

## Options

- **Versioned REST/JSON:** explicit HTTP contracts for mobile and integrations.
- **Typed RPC or Next.js Server Actions as the public API:** convenient for TypeScript or web, but ties independent clients to application internals.
- **GraphQL:** flexible reads, with added schema and runtime complexity not yet warranted.

## Decision

Use versioned REST/JSON under `/api/v1` in the standalone Node.js service at `services/api`. Maintain validated schemas and an OpenAPI contract there, and generate a TypeScript client that both Next.js and Expo consume without importing server code. Use stable error codes and additive changes within v1 for released mobile builds. Auth.js backs account and session management in the API; authorize ownership, roles and entitlements there.

Use idempotency keys for retried booking and job creation. Return `202 Accepted` with a job ID for asynchronous requests and expose an authenticated status resource. Keep provider webhooks as separate callback routes with provider signature checks and durable event deduplication.

**Consequences:** Web, API and the job worker are independently deployable. Neither client has direct database access or privileged provider credentials.
