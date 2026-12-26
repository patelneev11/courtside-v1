# 0006 — AI Coach jobs

**Status:** Proposed — founder gate

## Problem

Text, photo and MMS/video coaching have different runtimes and costs. Request timeouts and duplicate delivery must not double-charge quotas, leak media or create unbounded provider spend.

## Options

- **Run inline:** minimal infrastructure, but long jobs block requests and fail with client disconnects.
- **Postgres-backed queue:** fewer services initially, but requires queue leasing, retry and dead-letter operations.
- **AWS SQS plus a Node.js worker:** managed delivery and isolation, with an explicit at-least-once contract.

## Decision

Use SQS with a dead-letter queue and a Node.js worker calling LangChain/Anthropic. Postgres owns job status and results. Admission atomically records the idempotency key, tier/quota and spend reservation, job and enqueue outbox; the publisher can replay safely. Clients poll authorized status; SMS/MMS acknowledges intake and later delivers the result. Queue messages carry job IDs, not prompts or media. The worker claims jobs using a lease and persists one terminal result per job; duplicates do not independently call the provider.

Start with **60 s per text attempt**, **5 min per media attempt** and **15 min maximum age from admission**; pass abort deadlines through downstream calls and extend visibility/leases only within the deadline. Allow one backoff retry for a transient, known-safe failure within that age and budget; if completion or spend is ambiguous, do not retry blindly. Surface expired/failed jobs and alert on queue age, failures and dead-letter arrivals.

Limit tokens, bytes/duration and provider calls per job. Reserve worst-case spend before dispatch against per-account and global daily/monthly caps, reconcile actual usage conservatively and stop new paid work when capacity is exhausted. Keep tier usage quotas separate from operating limits; do not market operational limits as unlimited throughput.

**Founder gate:** Approve production spend ceilings, customer-facing quotas/fair-use terms and live Anthropic/Twilio credentials before enabling paid production traffic. Run with fakes/sandbox in Foundation.
