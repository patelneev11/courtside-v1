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

1. `presign(session, { contentType, sizeBytes }, idempotencyKey)` returns `{ id, uploadUrl, contentType, expiresAt }` (ISO date-time). Pass it as the 201 payload. The account and key replay the same unexpired grant for the same input; use a new key after expiry. The sandbox replay cache allows up to 1,024 active or in-flight grants per adapter and returns `CLIP_UPLOAD_UNAVAILABLE` for new grants when full. It removes grants at expiry and keeps only the last 1,024 expired keys. The in-memory URL is not fetchable: tests simulate verified PUT completion with `InMemoryClipUploads.complete`, which checks its bound method, MIME and byte size.
2. `admit(session, { uploadId }, idempotencyKey)` returns `{ jobId }` and a separate location path. Use a 202 with `Location` for both new jobs and replays. The service passes the header separately. An upload can only be charged once, even under a different key. The store atomically creates the job, quota debit, worst-case spend reservation and outbox entry. Publish the outbox separately.
3. `poll(session, jobId)` returns the owner-only job status with ISO dates and a safe nullable failure code; it never returns feedback. `feedback(session, jobId)` returns domain feedback and the clip reference only after success; the service must shape the public feedback and issue the private playback grant. Neither call reveals jobs owned by someone else or erased jobs.

The adapter returns `{ ok, value }` or `{ ok, code }`, not HTTP responses. In `services/api`, map `VALIDATION_ERROR` to 400, `UNAUTHENTICATED` to 401, `FORBIDDEN`, `AGE_INELIGIBLE` and `MINOR_AI_COACH_RESTRICTED` to 403, `CLIP_UPLOAD_NOT_FOUND` and `AI_COACH_JOB_NOT_FOUND` to 404, `CLIP_UPLOAD_INCOMPLETE`, `IDEMPOTENCY_CONFLICT` and `AI_COACH_FEEDBACK_UNAVAILABLE` to 409, `CLIP_INVALID` to 422, `RATE_LIMITED` (per-account monthly quota or spend) to 429 with `Retry-After`, and `CLIP_UPLOAD_UNAVAILABLE` and `AI_COACH_CAPACITY_UNAVAILABLE` (global spend) to 503. Apply the contract's session, adult eligibility, entitlement, CSRF and cache-control rules in the service.

The in-memory reservation ledger reconciles model and video cost once per call, by the UTC date of the call. Unknown costs stay charged at worst case. Overruns are flagged and fail the job while retaining the incurred spend. Invalid server terms or a ledger total outside the safe integer range block new admissions with `AI_COACH_CAPACITY_UNAVAILABLE`. Unused reservations are released on completion or expiry; quota and incurred spend survive job data erasure.

## Not built yet

SQS and Postgres adapters (with dead-letter redrive configuration), real storage signing and clip measurement, age and consent collection, the LangChain/Anthropic and pose-estimation providers, framework routes, text/chat jobs, and SMS/MMS (deferred to v2).
