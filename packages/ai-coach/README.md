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
- Attempt start checks current consent and commits the attempt atomically. Missing, withdrawn or changed consent ends the job without another provider call.
- Providers return strict HUD data and allowlisted feedback codes, never player-facing prose or a safety block. The server renders its own templates, and with a stated injury serves only a fixed professional referral. It never echoes injury notes in the result.
- The worker checks the raw JSON byte limit before parsing; HUD strokes and swing points have independent schema limits.
- Providers receive fixed instructions and, separately, user text as delimited `untrustedData` (`src/boundary.ts`). Only `mock` and `sandbox` providers run.
- Events carry no message bodies or error messages: a hash and byte length, or an error name and code.
- `JobStore.deleteUserData` and `purgeFinishedBefore` erase personal data from jobs and keep the accounting. No retention period is set, and nothing calls them yet.
- `src/sandbox/` holds the in-memory store and queue fakes and the mock provider.

## Sandbox upload and polling contract

Wire `createClipApi` to the authenticated server session and server-owned `termsFor(userId)`; never take a user ID, quota or prices from the request body.

1. `presign(session, { contentType, sizeBytes })` returns 201 with an upload ID, scoped PUT URL, required headers and an expiry timestamp. The in-memory URL is not fetchable: tests simulate verified storage completion with `InMemoryClipUploads.complete`. Only completed uploads have admission records; their owner and measured size and duration come from storage, not the client.
2. `admit(session, { uploadId, idempotencyKey, statedInjuries })` returns 202 for a new job or 200 for an idempotent replay. Job creation, monthly quota debit, worst-case spend reservation for both attempts and the outbox write happen together. Publish the outbox separately.
3. `poll(session, jobId)` returns the public status and eventual HUD result or failure; jobs owned by someone else and erased jobs both return 404.

The in-memory reservation ledger reconciles model and video cost once per call, by the UTC date of the call. Unknown costs stay charged at worst case. Overruns are flagged and fail the job while retaining the incurred spend. Unused reservations are released on completion or expiry; quota and incurred spend survive job data erasure.

## Not built yet

SQS and Postgres adapters (with dead-letter redrive configuration), real storage signing and clip measurement, age and consent collection, the LangChain/Anthropic and pose-estimation providers, framework routes, text/chat jobs, and SMS/MMS (deferred to v2).
