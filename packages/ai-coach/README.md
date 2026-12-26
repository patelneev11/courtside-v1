# @courtside/ai-coach

Scaffold of the clip analysis job path in [ADR 0006](../../docs/adr/0006-ai-coach-jobs.md). Sandbox only: there is no live provider, SDK or key handling.

```bash
npm install
npm test
npm run typecheck
npm run worker:sandbox   # one mock job end to end
```

## Flow

`JobStore.admit` (atomic: idempotency key, quota and spend reservation, job, outbox) → `publishOutbox` → `JobQueue` (message is `{ jobId }` only) → `runWorker` → `ClipProvider` → one terminal result → client polls `getForUser`.

- Fixed by the ADR (`src/limits.ts`): 120 s from admission including queue time, 90 s per attempt, one retry.
- Everything else (clip size and duration, tokens, worst-case cost, tier and global caps, retry backoff) is a required input with no default. Cap values need founder approval.
- Money is integer micro-USD. Failed or timed-out calls, and calls with invalid usage, are charged at worst case.
- A success needs complete HUD data inside the clip. Injury text is bounded by the input token limit, and a call reporting more tokens than its limits fails.
- With a stated injury, model feedback is replaced by a fixed referral. Otherwise the job fails on feedback that raises any medical topic, contains a link or an instruction override, or is not plain English text, and the model's safety block is discarded. These patterns are a backstop, not a classifier.
- `src/sandbox/` holds the in-memory store and queue fakes and the mock provider.

## Not built yet

SQS and Postgres adapters (with dead-letter redrive configuration), the LangChain/Anthropic and pose-estimation providers, API routes, text/chat jobs, and SMS/MMS (deferred to v2).
