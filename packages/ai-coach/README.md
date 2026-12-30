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

Run as a non-root user on x86-64 or arm64 Linux with Landlock ABI 3 or later and
`libseccomp.so.2`. Install Python 3.10+ and the analyzer dependencies:

```sh
python3 -m pip install -r packages/ai-coach/python/requirements.txt
COURTSIDE_POSE_MODEL_PATH=/path/to/pose_landmarker_lite.task \
  python3 packages/ai-coach/python/pose_analyzer.py --video /path/to/clip.mp4 \
  --render-hud /path/to/overlay.mp4 --render-screenshots /path/to/keyframes
```

The decoder does not fetch models. Pre-provision MediaPipe Pose Landmarker Lite at
`~/.cache/courtside-ai-coach/pose_landmarker_lite.task` (checked against the pinned digest), or pass
a trusted local model with `COURTSIDE_POSE_MODEL_PATH` or the provider's `modelPath`.
The decoder accepts local regular files, with 50 MiB, 60-second, 4K-area and 3,600-frame limits;
it applies seccomp network restrictions, Landlock file restrictions and OS resource limits before decoding.
It analyzes every decoded frame. Optional `--max-fps` / `maxFps` (5–120) rejects sources over the
specified rate rather than resampling. Sources below 5 FPS return `insufficient_frame_rate`.
Decoded dimensions are checked on every frame before resizing or pose inference. The CLI
supervises its decoder with a 90-second wall-clock limit (`--timeout-ms` to shorten it), kills
and reaps it on timeout, and removes private export staging directories before returning.
Supervise the CLI process with your service manager in production; killing the supervisor itself
with SIGKILL prevents it from running cleanup.

- Inject `LocalCvClipProvider` into the existing worker. The server-owned
  `resolveVideoPath(uploadId)` must return only a local file materialized from the verified upload,
  never a request-supplied path. Supply an absolute, server-owned `allowedRoot` and return
  `{ path, contentType }` to check the verified MIME type against the file signature. The provider
  copies the clip into its own private temporary directory and removes it after the child exits.
  Do not fall back to `MockClipProvider` for absent video.
- `analyzeClipVideo` is a lower-level analyzer for a clip whose access and processing consent the
  caller has already checked. For present clips, it also requires an absolute `allowedRoot` and
  verified `contentType`. It returns `no_video_uploaded` for an absent path; the worker adapter
  instead fails with `no_video_uploaded`. Missing pose or sufficient stroke evidence also fails closed.
- `toOpenApiClipHud` projects the exact `cv_v1` fields: video metadata, indexed COCO pose frames,
  timestamped stroke phases and biomechanics, plus legacy `durationMs`, `frames` and `markers`.
  The local provider saves this projection as `result.hud` in the package worker and exposes it
  through `createClipApi().feedback()`. The separate HTTP service still needs storage and serving
  integration. Local results omit legacy strokes because those require numerical physical metrics.
- Angles are estimated from MediaPipe's world landmarks. CV hip/shoulder rotation is relative
  to the detected stance reference; knee flexion is zero at full extension. The renderer traces
  the observed wrist, not a synthetic racket. Contact is a wrist motion peak, not verified ball
  impact; stroke labels are heuristic. Physical measurements and kinetic-chain timing remain
  unavailable without sufficient tracking/calibration evidence. Occlusion, camera angle, cuts,
  multiple players, and slow-motion can all reduce reliability. Confidence measures retained landmark
  visibility/presence, not stroke accuracy. Exports are re-encoded from pixels without copying
  source metadata or audio; files are published by atomic rename. Video uses the source nominal FPS.
