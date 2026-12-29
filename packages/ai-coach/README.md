# @courtside/ai-coach

Clip analysis job path from [ADR 0006](../../docs/adr/0006-ai-coach-jobs.md). Sandbox only: no live cloud provider or API keys.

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

This package does not supply production storage signing, a product upload-to-file resolver, a cloud model adapter, text/chat jobs, or SMS/MMS.

## Local pose analysis and Jarvis HUD

Install Python 3.10+ and the local analyzer dependencies in the Python environment used by the worker:

```sh
python3 -m pip install -r packages/ai-coach/python/requirements.txt
python3 packages/ai-coach/python/pose_analyzer.py --video /path/to/clip.mp4 \
  --render-hud /path/to/overlay.mp4 --render-screenshots /path/to/keyframes
```

The only first-run network request is the pinned MediaPipe Lite model download from Google to
`~/.cache/courtside-ai-coach/`. For a network-isolated decoder, pre-provision the model and set
`COURTSIDE_POSE_MODEL_PATH` or the provider's `modelPath`. Video bytes and injury text are never sent
to the model host. The decoder accepts local regular files, with 50 MiB, 60-second, 4K-area and
3,600-sample limits; use a separate worker with OS-level memory and CPU isolation for untrusted uploads.
Set `--max-fps` (or `maxFps` in the provider) between 5 and 60; lower source frame rates lack the
temporal resolution needed to estimate stroke phases and return `insufficient_frame_rate`.

- Inject `LocalCvClipProvider` into the existing worker. The server-owned
  `resolveVideoPath(uploadId)` must return only a local file materialized from the verified upload,
  never a request-supplied path. Do not fall back to `MockClipProvider` for absent video.
- `analyzeClipVideo` is a lower-level analyzer for a clip whose access and processing consent the
  caller has already checked. It returns `no_video_uploaded` for an absent path; the worker adapter
  instead fails with `no_video_uploaded`. Missing pose or sufficient stroke evidence also fails closed.
- `JarvisHudPayload` contains sampled frame offsets in milliseconds, normalized landmarks, named
  angles, nullable racket-head speed, an extrapolated arc, phase markers, measurements, and safety.
  `toOpenApiClipHud` returns precisely the OpenAPI `durationMs`, `frames`, and `markers` fields.
  The current provider port persists stroke results only. Serving all frame telemetry requires an
  integration that stores and serves this projection rather than reconstructing HUD from swing paths.
- Angles are estimated from MediaPipe's world landmarks. Shoulder/hip yaw are unsigned relative to
  the camera plane; knee flexion is zero at full extension. Racket speed and contact height use a
  1.75 m body-scale approximation. The analyzer does not detect the racket or ball independently:
  contact is a speed-peak estimate, and stroke labels are heuristic. Occlusion, camera angle, cuts,
  multiple players, and slow-motion can all reduce reliability. Confidence measures retained landmark
  visibility/presence, not stroke accuracy. Rendered video is silent and uses the source nominal FPS.
