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

- The request carries only an idempotency key, upload ID and stated injuries. The user ID comes from the authenticated session; owner and clip metadata come from the server upload record (`src/records.ts`).
- Admission requires recorded health data and video consent and a known age, plus verifiable parental consent under 13 (COPPA). The job records the consent version.
- Fixed by the ADR (`src/limits.ts`): 120 s from admission including queue time, 90 s per attempt, one retry.
- Everything else (clip size and duration, tokens, worst-case cost, tier and global caps, retry backoff) is a required input with no default. Cap values need founder approval.
- Money is integer micro-USD. Failed or timed-out calls, and calls with invalid usage, are charged at worst case.
- A success needs complete HUD data inside the clip. Injury text is bounded by the input token limit, and a call reporting more tokens than its limits fails.
- With a stated injury, model feedback is replaced by a fixed referral. Otherwise the job fails on feedback that raises any medical topic, contains a link or an instruction override, or has characters outside accented Latin text and common punctuation, and the model's safety block is discarded. These patterns are a backstop, not a classifier.
- Providers receive fixed instructions and, separately, user text as delimited `untrustedData` (`src/boundary.ts`). Only `mock` and `sandbox` providers run.
- Events carry no message bodies or error messages: a hash and byte length, or an error name and code.
- `JobStore.deleteUserData` and `purgeFinishedBefore` erase personal data from jobs and keep the accounting. No retention period is set, and nothing calls them yet.
- `src/sandbox/` holds the in-memory store and queue fakes and the mock provider.

## Not built yet

SQS and Postgres adapters (with dead-letter redrive configuration), upload processing that measures clips, age and consent collection, re-checking consent withdrawn after admission, the LangChain/Anthropic and pose-estimation providers, API routes, text/chat jobs, and SMS/MMS (deferred to v2).
