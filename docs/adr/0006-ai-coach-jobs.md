# 0006 — AI Coach jobs

**Status:** Proposed — founder gate

## Problem

In-app chat, photos and uploaded clips have different runtimes and costs. V1 needs clip analysis with the biomechanics HUD in under two minutes without duplicate quota charges or unbounded provider spend. SMS and MMS coaching are v2.

## Options

- **Run inline:** minimal infrastructure, but long jobs block requests and fail with client disconnects.
- **Postgres-backed queue:** fewer services initially, but requires queue leasing, retry and dead-letter operations.
- **AWS SQS plus a Node.js worker:** managed delivery and isolation, with an explicit at-least-once contract.

## Decision

Use SQS with a dead-letter queue and a Node.js worker entry point in `packages/ai-coach` calling LangChain/Anthropic. Postgres owns job status and results. Admission atomically records the idempotency key, tier/quota and spend reservation, job and enqueue outbox; the publisher can replay safely. Clients poll authorized status. Queue messages carry job IDs, not prompts or media. Workers claim jobs using leases and persist one terminal result per job.

Start with **30 s per text attempt** and **90 s per clip attempt**. A clip job must return HUD data in **under 120 s from admission after upload completes**, including queue time; expire jobs at the applicable deadline (60 s for text). Pass the remaining deadline downstream. Allow one backoff retry only if the failure is safe to retry and time and budget remain. Track end-to-end clip latency, failures and dead-letter arrivals.

Limit tokens, clip size/duration and provider calls per job. Reserve worst-case spend against per-user tier caps and global daily/monthly ceilings. Log cost per model call, include video costs in reconciliation and stop admission when capacity runs out. Use QA's fixed-clip and question evals to verify latency, quality and spend. Do not promise unlimited throughput without cost evidence.

See [ADR 0009](0009-ai-coach-cv-hud-pipeline.md) for the CV/HUD media and telemetry contract.

**Founder gate:** Approve production cloud/provider spend, customer-facing quotas/fair-use terms and live provider activation. Use fakes/sandbox in Foundation. Before enabling SMS/MMS in v2, obtain A2P 10DLC registration and Security & Privacy approval for recorded opt-in and STOP handling.
